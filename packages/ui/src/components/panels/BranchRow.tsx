import type { GitBranch, GitBranchHold, GitBranchState } from "@taskflow/shared";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { TruncatedText } from "@/components/ui/truncated-text";
import { formatRelativeTimeInWords } from "@/lib/relative-time";

const ROW = "border-border/60 border-b px-1.5 py-2 last:border-b-0";
const DETAIL = "text-muted-foreground text-xs leading-5";

/** Relative to the project, when it is in there. */
function shortPath(path: string, projectPath: string): string {
    const root = projectPath.replace(/[\\/]+$/, "");
    const isInside = path.startsWith(root) && /^[\\/]./.test(path.slice(root.length));
    return isInside ? path.slice(root.length + 1) : path;
}

/** Some text about a worktree, with a button that copies its path. */
function WorktreeLine({ path, children }: { path: string; children: string }) {
    return (
        <div className="flex min-w-0 items-center gap-1">
            <TruncatedText tooltip tooltipContent={path} className={DETAIL}>
                {children}
            </TruncatedText>
            <CopyButton
                value={path}
                tooltip="Copy worktree path"
                variant="transparent"
                size="icon-2xs"
                className="text-ansi-comment hover:text-foreground shrink-0 px-0"
            />
        </div>
    );
}

/** What keeps the branch from getting a task. The base is named above the list. */
function HoldLine({ hold, projectPath }: { hold: GitBranchHold; projectPath: string }) {
    switch (hold.kind) {
        case "task": {
            const label = `${hold.archived ? "Archived" : "Task"}: ${hold.title}`;
            return (
                <TruncatedText tooltip className={DETAIL}>
                    {label}
                </TruncatedText>
            );
        }
        case "worktree":
            return <WorktreeLine path={hold.path}>worktree, no task</WorktreeLine>;
        case "elsewhere":
            return hold.isMain ? (
                <div className={DETAIL}>main checkout</div>
            ) : (
                <WorktreeLine path={hold.path}>{shortPath(hold.path, projectPath)}</WorktreeLine>
            );
        case "base":
            return null;
    }
}

/** "3 ahead, 2 behind, 1 not pushed"; zeros are left out. */
function countsOf(branch: GitBranch, state: GitBranchState | undefined): string {
    const open = state && !state.merged ? state : null;
    const counts: [number, string][] = [
        [open?.ahead ?? 0, "ahead"],
        [open?.behind ?? 0, "behind"],
        [branch.toPush, "not pushed"],
        [branch.toPull, "to pull"],
    ];
    return counts
        .filter(([count]) => count > 0)
        .map(([count, what]) => `${count} ${what}`)
        .join(", ");
}

interface BranchRowProps {
    branch: GitBranch;
    /** Undefined while it isn't known. */
    state: GitBranchState | undefined;
    projectPath: string;
    onCreateTask: () => void;
    onOpenTask: (taskId: string) => void;
    onDelete: () => void;
}

export function BranchRow({
    branch,
    state,
    projectPath,
    onCreateTask,
    onOpenTask,
    onDelete,
}: BranchRowProps) {
    const { name, local, origin, hold } = branch;
    const where = [local && "local", origin && "origin"].filter(Boolean).join(" + ");
    const counts = countsOf(branch, state);
    const canDelete = hold === null || hold.kind === "worktree";
    return (
        <li data-branch={name} className={ROW}>
            <TruncatedText tooltip className="text-[13px] leading-5">
                {name}
            </TruncatedText>
            <div className={DETAIL}>
                {where}, {formatRelativeTimeInWords(branch.committedAt)}
            </div>
            {(state?.merged || counts) && (
                <div className="text-secondary-foreground text-xs leading-5">
                    {state?.merged && <span className="text-success">Merged</span>}
                    {state?.merged && counts && ", "}
                    {counts}
                </div>
            )}
            {hold && <HoldLine hold={hold} projectPath={projectPath} />}
            {(canDelete || hold?.kind === "task") && (
                <div className="mt-1 flex flex-wrap gap-1">
                    {hold === null && (
                        <Button variant="secondary" size="xs" onClick={onCreateTask}>
                            Create task
                        </Button>
                    )}
                    {hold?.kind === "task" && (
                        <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => onOpenTask(hold.taskId)}>
                            Open task
                        </Button>
                    )}
                    {canDelete && (
                        <Button variant="destructive" size="xs" onClick={onDelete}>
                            Delete
                        </Button>
                    )}
                </div>
            )}
        </li>
    );
}

interface DetachedWorktreeRowProps {
    path: string;
    head: string | null;
    projectPath: string;
}

/** A worktree that has no branch: only for information. */
export function DetachedWorktreeRow({ path, head, projectPath }: DetachedWorktreeRowProps) {
    return (
        <li className={ROW}>
            <WorktreeLine path={path}>{shortPath(path, projectPath)}</WorktreeLine>
            <div className={DETAIL}>no branch{head && `, at ${head.slice(0, 7)}`}</div>
        </li>
    );
}
