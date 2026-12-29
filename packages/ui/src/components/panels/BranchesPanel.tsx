import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toolbar } from "@/components/ui/toolbar";
import { TruncatedText } from "@/components/ui/truncated-text";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useBranches, useBranchStates } from "@/hooks/useBranches";
import useIsElectron from "@/hooks/useIsElectron";
import { useMinuteClock } from "@/hooks/useMinuteClock";
import { usePanelActivation } from "@/hooks/usePanelActivation";
import type { Scoped } from "@/lib/backend-scope";
import { openTask } from "@/lib/open-session";
import { cn } from "@/lib/utils";
import { useBackendStore } from "@/stores/backend-store";
import { alert } from "@/stores/dialog-store";
import { useDiffStore } from "@/stores/diff-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { BranchRow, DetachedWorktreeRow } from "./BranchRow";
import { DeleteBranchDialog } from "./DeleteBranchDialog";
import { PanelNote } from "./PanelNote";

const RELOAD_INTERVAL_MS = 1000;

function PanelHeader({ children }: { children?: React.ReactNode }) {
    const toggleBranchesPanel = useUIStore((s) => s.toggleBranchesPanel);
    const isElectron = useIsElectron();
    return (
        <Toolbar className={cn("gap-1", isElectron && "[-webkit-app-region:drag]")}>
            <span className="text-muted-foreground mr-1 ml-2 text-xs font-medium">Branches</span>
            {children ?? <div className="flex-1" />}
            <Button
                variant="ghost"
                size="icon-xs"
                onClick={toggleBranchesPanel}
                aria-label="Hide branches"
                tooltip="Hide branches"
                tooltipSide="bottom"
                className="[-webkit-app-region:no-drag]">
                <PenIcon name="close" className="h-3 w-3" />
            </Button>
        </Toolbar>
    );
}

/** Changes, at most once a second, when a commit or a switched branch shows in the change stats. */
function useCommitCount(targetIds: string[]): number {
    const refs = useDiffStore((s) =>
        JSON.stringify(
            targetIds
                .filter((id) => id in s.branchByProject)
                .map((id) => [
                    id,
                    s.branchByProject[id],
                    s.aheadByProject[id],
                    s.behindByProject[id],
                ]),
        ),
    );
    const [count, setCount] = useState(0);
    const lastRefs = useRef(refs);
    const lastTime = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        if (lastRefs.current === refs) return;
        lastRefs.current = refs;
        // A change that is undone before the timer fires still counts: a commit and its push.
        if (timer.current) return;
        const wait = Math.max(0, lastTime.current + RELOAD_INTERVAL_MS - Date.now());
        timer.current = setTimeout(() => {
            timer.current = null;
            lastTime.current = Date.now();
            setCount((current) => current + 1);
        }, wait);
    }, [refs]);
    useEffect(
        () => () => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
        },
        [],
    );
    return count;
}

/**
 * Changes when the list may be out of date: with commits, and with the worktrees of the machine's
 * tasks. A task of another project in the same repository can have a branch, too.
 */
function useReloadKey({ backendId, id: projectId }: Scoped<Project>): string {
    const tasks = useTaskStore((s) => s.tasks);
    const archivedTasks = useTaskStore((s) => s.archivedTasks);
    const fetchArchivedTasks = useTaskStore((s) => s.fetchArchivedTasks);
    const liveTaskIds = useMemo(
        () => tasks.filter((task) => task.backendId === backendId).map((task) => task.id),
        [tasks, backendId],
    );
    const worktrees = useMemo(
        () =>
            JSON.stringify(
                [...tasks, ...archivedTasks]
                    .filter((task) => task.backendId === backendId && task.worktree.enabled)
                    .map(({ id, status, title, worktree }) => [
                        id,
                        status,
                        title,
                        worktree.path,
                        worktree.branch,
                    ])
                    .sort(([a], [b]) => String(a).localeCompare(String(b))),
            ),
        [tasks, archivedTasks, backendId],
    );

    // The archive is only kept up to date while it is shown.
    const liveTasksKey = liveTaskIds.toSorted().join();
    useEffect(() => {
        void fetchArchivedTasks(backendId).catch(() => {});
    }, [backendId, fetchArchivedTasks, liveTasksKey]);

    const commits = useCommitCount([projectId, ...liveTaskIds]);
    return `${commits} ${worktrees}`;
}

function BranchList({ project }: { project: Scoped<Project> }) {
    const view = useBranches(project, useReloadKey(project));
    const { result, states } = useBranchStates(project, view);
    const { status, error, refresh, refreshing } = view;
    const [search, setSearch] = useState("");
    const [deleting, setDeleting] = useState<string | null>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    // Keeps the ages right.
    useMinuteClock();

    usePanelActivation(
        "taskinfo",
        useCallback(() => searchRef.current?.focus(), []),
    );

    const query = search.trim().toLowerCase();
    const branches = (result?.branches ?? []).filter(
        ({ name, hold }) =>
            name.toLowerCase().includes(query) ||
            (hold?.kind === "task" && hold.title.toLowerCase().includes(query)),
    );
    const detachedWorktrees = query ? [] : (result?.detachedWorktrees ?? []);
    const isEmpty = branches.length === 0 && detachedWorktrees.length === 0;

    const handleOpenTask = (taskId: string) => {
        openTask(project.backendId, taskId).catch((reason: unknown) => {
            void alert({
                title: "Could not open the task",
                description: reason instanceof Error ? reason.message : String(reason),
            });
        });
    };

    return (
        <>
            <PanelHeader>
                <TruncatedText tooltip className="text-muted-foreground flex-1 text-right text-xs">
                    {result?.base && `compared with ${result.base}`}
                </TruncatedText>
                {status !== "unsupported" && (
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={refreshing}
                        onClick={refresh}
                        aria-label="Refresh branches"
                        tooltip="Refresh branches"
                        tooltipSide="bottom"
                        className="[-webkit-app-region:no-drag]">
                        <PenIcon
                            name={refreshing ? "spinner" : "reset"}
                            className={cn("h-3 w-3", refreshing && "animate-spin")}
                        />
                    </Button>
                )}
            </PanelHeader>
            {status === "loading" && <PanelNote>Loading…</PanelNote>}
            {status === "unsupported" && (
                <PanelNote>Update Taskflow on this machine to see its branches.</PanelNote>
            )}
            {status === "error" && (
                <div className="flex flex-col items-start gap-2 p-3">
                    <p role="alert" className="text-destructive text-[13px] break-words">
                        Branches could not be loaded: {error}
                    </p>
                    <Button size="xs" variant="outline" onClick={refresh}>
                        Try again
                    </Button>
                </div>
            )}
            {result && !result.isGitRepo && <PanelNote>Not a git repository.</PanelNote>}
            {result?.isGitRepo && (
                <>
                    <div className="space-y-1 p-2 pb-0">
                        <Input
                            ref={searchRef}
                            size="xs"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            placeholder="Search..."
                            aria-label="Search branches"
                        />
                        {result.originReached === false && (
                            <p className="text-muted-foreground px-1.5 text-xs">
                                Could not reach origin
                            </p>
                        )}
                        {error && (
                            <p role="alert" className="text-destructive px-1.5 text-xs break-words">
                                {error}
                            </p>
                        )}
                    </div>
                    <ul className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-2">
                        {branches.map((branch) => (
                            <BranchRow
                                key={branch.name}
                                branch={branch}
                                state={states[branch.name]}
                                projectPath={project.path}
                                onCreateTask={() =>
                                    useTaskCreationStore
                                        .getState()
                                        .requestNewTaskOnBranch(project.id, branch.name)
                                }
                                onOpenTask={handleOpenTask}
                                onDelete={() => setDeleting(branch.name)}
                            />
                        ))}
                        {detachedWorktrees.map(({ path, head }) => (
                            <DetachedWorktreeRow
                                key={path}
                                path={path}
                                head={head}
                                projectPath={project.path}
                            />
                        ))}
                        {isEmpty && (
                            <li>
                                <PanelNote>
                                    {query ? "No matching branches." : "No branches yet."}
                                </PanelNote>
                            </li>
                        )}
                    </ul>
                </>
            )}
            {deleting !== null && (
                <DeleteBranchDialog
                    key={deleting}
                    project={project}
                    branch={deleting}
                    onClose={() => setDeleting(null)}
                />
            )}
        </>
    );
}

function BranchesPanel() {
    const { project } = useActiveWorkspace();
    const machineState = useBackendStore(
        (s) => s.machines.find((m) => m.id === project?.backendId)?.state,
    );
    const offline = machineState !== undefined && machineState !== "attached";

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {project && !offline ? (
                <BranchList key={`${project.backendId}:${project.id}`} project={project} />
            ) : (
                <>
                    <PanelHeader />
                    <PanelNote>
                        {project
                            ? "This machine is offline."
                            : "Select a task or project to see its branches."}
                    </PanelNote>
                </>
            )}
        </div>
    );
}

export { BranchesPanel };
