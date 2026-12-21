import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    MSG,
    type GitBranchEntry,
    type GitRepoRefsResult,
    type GitWorktreeEntry,
    type Project,
    type Task,
} from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Separator } from "@/components/ui/separator";
import { TruncatedText } from "@/components/ui/truncated-text";
import type { Scoped } from "@/lib/backend-scope";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";

interface ProjectGitRefsSectionProps {
    project: Scoped<Project>;
}

interface MatchedTask {
    task: Scoped<Task>;
    archived: boolean;
}

function normalizePath(path: string): string {
    return path.replace(/[\\/]+$/, "");
}

function formatWorktreeDisplayPath(worktreePath: string, repoRoot: string | null): string {
    const normalizedPath = normalizePath(worktreePath);
    if (!repoRoot) return normalizedPath;
    const normalizedRoot = normalizePath(repoRoot);
    if (normalizedPath === normalizedRoot) return ".";
    if (
        normalizedPath.startsWith(`${normalizedRoot}/`) ||
        normalizedPath.startsWith(`${normalizedRoot}\\`)
    ) {
        return normalizedPath.slice(normalizedRoot.length + 1);
    }
    return normalizedPath;
}

function taskDisplayTitle(task: Task): string {
    const title = task.title.trim();
    if (title) return title;
    const firstLine = task.description.trim().split("\n")[0]?.trim();
    return firstLine || task.id;
}

function matchTaskForWorktree(
    worktree: GitWorktreeEntry,
    byPath: ReadonlyMap<string, MatchedTask>,
    byBranch: ReadonlyMap<string, MatchedTask>,
): MatchedTask | null {
    const pathMatch = byPath.get(normalizePath(worktree.path));
    if (pathMatch) return pathMatch;
    if (!worktree.isMain && worktree.branch) {
        return byBranch.get(worktree.branch) ?? null;
    }
    return null;
}

function matchTaskForBranch(
    branch: GitBranchEntry,
    byPath: ReadonlyMap<string, MatchedTask>,
    byBranch: ReadonlyMap<string, MatchedTask>,
): MatchedTask | null {
    if (branch.worktreePath) {
        const pathMatch = byPath.get(normalizePath(branch.worktreePath));
        if (pathMatch) return pathMatch;
    }
    return byBranch.get(branch.name) ?? null;
}

function ProjectGitRefsSection({ project }: ProjectGitRefsSectionProps) {
    const tasks = useTaskStore((s) => s.tasks);
    const archivedTasks = useTaskStore((s) => s.archivedTasks);
    const fetchArchivedTasks = useTaskStore((s) => s.fetchArchivedTasks);
    const setActiveTask = useTaskStore((s) => s.setActiveTask);
    const setActiveProject = useUIStore((s) => s.setActiveProject);

    const [refs, setRefs] = useState<GitRepoRefsResult | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [worktreesOpen, setWorktreesOpen] = useState(true);
    const [branchesOpen, setBranchesOpen] = useState(true);

    const requestSeqRef = useRef(0);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const { taskByPath, taskByBranch, worktreeTasksKey } = useMemo(() => {
        const byPath = new Map<string, MatchedTask>();
        const byBranch = new Map<string, MatchedTask>();
        const keyParts: string[] = [];

        const register = (task: Scoped<Task>, archived: boolean, matchBranch: boolean) => {
            if (task.backendId !== project.backendId) return;
            const path = task.worktree.path ? normalizePath(task.worktree.path) : null;
            const branch = task.worktree.branch?.trim() || null;
            if (!path && !branch) return;
            if (!archived && task.projectId === project.id) {
                keyParts.push(`${task.id}:${path ?? ""}:${branch ?? ""}`);
            }
            if (path && !byPath.has(path)) {
                byPath.set(path, { task, archived });
            }
            if (matchBranch && branch && !byBranch.has(branch)) {
                byBranch.set(branch, { task, archived });
            }
        };

        const registerTier = (
            list: readonly Scoped<Task>[],
            archived: boolean,
            ownProject: boolean,
        ) => {
            const scoped = list.filter((t) =>
                ownProject ? t.projectId === project.id : t.projectId !== project.id,
            );
            // Top-level owning tasks win over subtasks that inherit the same worktree.
            for (const task of scoped) {
                if (!task.parentId) register(task, archived, ownProject);
            }
            for (const task of scoped) {
                if (task.parentId) register(task, archived, ownProject);
            }
        };

        // Priority: active own-project -> archived own-project -> other projects on same backend (exact path).
        registerTier(tasks, false, true);
        registerTier(archivedTasks, true, true);
        registerTier(tasks, false, false);
        registerTier(archivedTasks, true, false);

        return {
            taskByPath: byPath,
            taskByBranch: byBranch,
            worktreeTasksKey: keyParts.join("|"),
        };
    }, [tasks, archivedTasks, project.backendId, project.id]);

    const fetchRefs = useCallback(async () => {
        const seq = ++requestSeqRef.current;
        setLoading(true);
        setError(null);
        try {
            const result = await sendRequest<GitRepoRefsResult>(
                project.backendId,
                MSG.GIT_REPO_REFS,
                { path: project.path },
            );
            if (!mountedRef.current || requestSeqRef.current !== seq) return;
            setRefs(result);
        } catch (err) {
            if (!mountedRef.current || requestSeqRef.current !== seq) return;
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            if (mountedRef.current && requestSeqRef.current === seq) {
                setLoading(false);
            }
        }
    }, [project.backendId, project.path]);

    // Reset shown data when switching projects, and refresh when the project's worktree tasks change.
    useEffect(() => {
        setRefs(null);
        setError(null);
    }, [project.backendId, project.id, project.path]);

    // Ensure archived tasks are loaded for this backend so retained archived worktrees aren't mislabeled "No task".
    useEffect(() => {
        void fetchArchivedTasks(project.backendId).catch(() => {});
    }, [project.backendId, fetchArchivedTasks]);

    useEffect(() => {
        void fetchRefs();
    }, [fetchRefs, worktreeTasksKey]);

    // Refresh after backend worktree cleanup/creation completes (even for archived or sibling-project tasks).
    useEffect(
        () =>
            onEvent(MSG.GIT_REPO_REFS_CHANGED, (_payload, backendId) => {
                if (backendId === project.backendId) {
                    void fetchRefs();
                }
            }),
        [project.backendId, fetchRefs],
    );

    const handleRefresh = useCallback(() => {
        void fetchArchivedTasks(project.backendId).catch(() => {});
        void fetchRefs();
    }, [project.backendId, fetchArchivedTasks, fetchRefs]);

    const handleOpenTask = useCallback(
        (task: Scoped<Task>) => {
            setActiveProject(task.projectId);
            setActiveTask(task.id);
        },
        [setActiveProject, setActiveTask],
    );

    if (refs && !refs.isGitRepo) {
        return null;
    }

    const worktrees = refs?.worktrees ?? [];
    const branches = refs?.branches ?? [];
    const repoRoot = refs?.repoRoot ?? null;

    return (
        <div data-testid="project-git-refs-section">
            <Separator className="my-4" />
            <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs font-medium">
                    Branches &amp; Worktrees
                </span>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={loading}
                    onClick={handleRefresh}
                    aria-label="Refresh branches and worktrees"
                    tooltip="Refresh branches and worktrees"
                    tooltipSide="left">
                    <PenIcon name="reset" className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
                </Button>
            </div>

            {error ? (
                <div className="mt-2 space-y-1.5">
                    <p className="text-destructive text-xs break-words">{error}</p>
                    <Button variant="outline" size="xs" disabled={loading} onClick={handleRefresh}>
                        Retry
                    </Button>
                </div>
            ) : !refs ? (
                <div className="text-muted-foreground mt-2 text-xs">Loading…</div>
            ) : (
                <div className="mt-2 space-y-3">
                    {/* Worktrees */}
                    <div>
                        <button
                            type="button"
                            onClick={() => setWorktreesOpen((prev) => !prev)}
                            aria-expanded={worktreesOpen}
                            className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1 text-left text-[11px] font-medium transition-colors">
                            <PenIcon
                                name="chevron"
                                turn={worktreesOpen ? "down" : undefined}
                                className="h-3 w-3 shrink-0"
                            />
                            <span>Worktrees</span>
                            <span className="text-muted-foreground/70 font-mono">
                                ({worktrees.length})
                            </span>
                        </button>
                        {worktreesOpen && (
                            <div className="mt-1.5 max-h-56 space-y-1.5 overflow-y-auto">
                                {worktrees.length === 0 ? (
                                    <div className="text-muted-foreground text-xs">
                                        No worktrees found.
                                    </div>
                                ) : (
                                    worktrees.map((wt) => {
                                        const matched = matchTaskForWorktree(
                                            wt,
                                            taskByPath,
                                            taskByBranch,
                                        );
                                        const displayPath = formatWorktreeDisplayPath(
                                            wt.path,
                                            repoRoot,
                                        );
                                        const label = wt.branch
                                            ? wt.branch
                                            : wt.bare
                                              ? "bare"
                                              : wt.head
                                                ? `detached @ ${wt.head.slice(0, 7)}`
                                                : "detached";
                                        return (
                                            <div
                                                key={wt.path}
                                                data-testid="project-worktree-row"
                                                className="border-border/50 bg-muted/30 rounded-md border px-2 py-1.5">
                                                <div className="flex items-center gap-1.5">
                                                    <PenIcon
                                                        name="folder-tree"
                                                        className="text-muted-foreground h-3 w-3 shrink-0"
                                                    />
                                                    <TruncatedText
                                                        tooltip
                                                        tooltipContent={label}
                                                        className="text-secondary-foreground min-w-0 flex-1 font-mono text-xs font-medium">
                                                        {label}
                                                    </TruncatedText>
                                                    <CopyButton
                                                        value={wt.path}
                                                        tooltip="Copy worktree path"
                                                        className="h-5 w-5 shrink-0"
                                                    />
                                                </div>
                                                <TruncatedText
                                                    tooltip
                                                    tooltipContent={wt.path}
                                                    className="text-muted-foreground mt-0.5 block font-mono text-[11px]">
                                                    {displayPath}
                                                </TruncatedText>
                                                <div className="mt-1 flex flex-wrap items-center gap-1">
                                                    {wt.isMain && (
                                                        <Badge
                                                            variant="secondary"
                                                            className="px-1.5 py-0 text-[10px]">
                                                            main
                                                        </Badge>
                                                    )}
                                                    {wt.locked && (
                                                        <Badge
                                                            variant="outline"
                                                            className="border-warning/40 text-warning px-1.5 py-0 text-[10px]">
                                                            locked
                                                        </Badge>
                                                    )}
                                                    {wt.prunable && (
                                                        <Badge
                                                            variant="outline"
                                                            className="border-destructive/40 text-destructive px-1.5 py-0 text-[10px]">
                                                            missing
                                                        </Badge>
                                                    )}
                                                    {matched ? (
                                                        matched.archived ? (
                                                            <Badge
                                                                variant="outline"
                                                                className="text-muted-foreground max-w-full truncate px-1.5 py-0 text-[10px]"
                                                                title={`Archived task: ${taskDisplayTitle(matched.task)}`}>
                                                                Archived:{" "}
                                                                {taskDisplayTitle(matched.task)}
                                                            </Badge>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    handleOpenTask(matched.task)
                                                                }
                                                                title={`Open task: ${taskDisplayTitle(matched.task)}`}
                                                                className="bg-accent/15 text-accent hover:bg-accent/25 max-w-full truncate rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors">
                                                                {taskDisplayTitle(matched.task)}
                                                            </button>
                                                        )
                                                    ) : !wt.isMain ? (
                                                        <Badge
                                                            variant="outline"
                                                            className="text-muted-foreground px-1.5 py-0 text-[10px]">
                                                            No task
                                                        </Badge>
                                                    ) : null}
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        )}
                    </div>

                    {/* Branches */}
                    <div>
                        <button
                            type="button"
                            onClick={() => setBranchesOpen((prev) => !prev)}
                            aria-expanded={branchesOpen}
                            className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1 text-left text-[11px] font-medium transition-colors">
                            <PenIcon
                                name="chevron"
                                turn={branchesOpen ? "down" : undefined}
                                className="h-3 w-3 shrink-0"
                            />
                            <span>Branches</span>
                            <span className="text-muted-foreground/70 font-mono">
                                ({branches.length})
                            </span>
                        </button>
                        {branchesOpen && (
                            <div className="mt-1.5 max-h-60 space-y-1 overflow-y-auto">
                                {branches.length === 0 ? (
                                    <div className="text-muted-foreground text-xs">
                                        No local branches yet.
                                    </div>
                                ) : (
                                    branches.map((branch) => {
                                        const matched = matchTaskForBranch(
                                            branch,
                                            taskByPath,
                                            taskByBranch,
                                        );
                                        const hasTrackingInfo =
                                            branch.ahead > 0 ||
                                            branch.behind > 0 ||
                                            branch.upstreamGone;
                                        return (
                                            <div
                                                key={branch.name}
                                                data-testid="project-branch-row"
                                                className="border-border/40 bg-muted/20 rounded-md border px-2 py-1.5">
                                                <div className="flex items-center gap-1.5">
                                                    <PenIcon
                                                        name="git-branch"
                                                        className={`h-3 w-3 shrink-0 ${
                                                            branch.isCurrent
                                                                ? "text-accent"
                                                                : "text-muted-foreground"
                                                        }`}
                                                    />
                                                    <TruncatedText
                                                        tooltip
                                                        tooltipContent={
                                                            branch.upstream
                                                                ? `${branch.name} → ${branch.upstream} (${branch.commit})`
                                                                : `${branch.name} (${branch.commit})`
                                                        }
                                                        className={`min-w-0 flex-1 font-mono text-xs ${
                                                            branch.isCurrent
                                                                ? "text-foreground font-semibold"
                                                                : "text-secondary-foreground"
                                                        }`}>
                                                        {branch.name}
                                                    </TruncatedText>
                                                    {hasTrackingInfo && (
                                                        <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
                                                            {branch.ahead > 0
                                                                ? `↑${branch.ahead}`
                                                                : ""}
                                                            {branch.ahead > 0 && branch.behind > 0
                                                                ? " "
                                                                : ""}
                                                            {branch.behind > 0
                                                                ? `↓${branch.behind}`
                                                                : ""}
                                                            {branch.upstreamGone
                                                                ? `${branch.ahead > 0 || branch.behind > 0 ? " " : ""}gone`
                                                                : ""}
                                                        </span>
                                                    )}
                                                </div>
                                                {(branch.isCurrent ||
                                                    branch.worktreePath !== null ||
                                                    matched !== null) && (
                                                    <div className="mt-1 flex flex-wrap items-center gap-1">
                                                        {branch.isCurrent && (
                                                            <Badge
                                                                variant="secondary"
                                                                className="px-1.5 py-0 text-[10px]">
                                                                current
                                                            </Badge>
                                                        )}
                                                        {branch.worktreePath &&
                                                            !branch.isCurrent && (
                                                                <Badge
                                                                    variant="outline"
                                                                    className="text-muted-foreground px-1.5 py-0 text-[10px]">
                                                                    worktree
                                                                </Badge>
                                                            )}
                                                        {matched ? (
                                                            matched.archived ? (
                                                                <Badge
                                                                    variant="outline"
                                                                    className="text-muted-foreground max-w-full truncate px-1.5 py-0 text-[10px]"
                                                                    title={`Archived task: ${taskDisplayTitle(matched.task)}`}>
                                                                    Archived:{" "}
                                                                    {taskDisplayTitle(matched.task)}
                                                                </Badge>
                                                            ) : (
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        handleOpenTask(matched.task)
                                                                    }
                                                                    title={`Open task: ${taskDisplayTitle(matched.task)}`}
                                                                    className="bg-accent/15 text-accent hover:bg-accent/25 max-w-full truncate rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors">
                                                                    {taskDisplayTitle(matched.task)}
                                                                </button>
                                                            )
                                                        ) : null}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export { ProjectGitRefsSection };
