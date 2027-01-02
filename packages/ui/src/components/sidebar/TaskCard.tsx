import { useMemo, useState, useCallback, type MouseEvent } from "react";
import type { VariantProps } from "class-variance-authority";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import type { Task, SessionRef } from "@taskflow/shared";
import { useShallow } from "zustand/react/shallow";
import { pullRequestLabels } from "@/lib/pull-request-labels";
import { pullRequestKey, usePullRequestStore } from "@/stores/pull-request-store";
import { useDiffStore } from "@/stores/diff-store";
import { useFlowStore } from "@/stores/flow-store";
import { useTaskStore } from "@/stores/task-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { useUIStore } from "@/stores/ui-store";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TruncatedText } from "@/components/ui/truncated-text";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { Scoped } from "@/lib/backend-scope";
import { cn } from "@/lib/utils";
import { KeyBadge } from "@/components/ui/key-badge";
import { useRunMenu, type FlowInputState } from "@/hooks/useRunMenu";
import { RunMenuItems } from "@/components/shared/RunMenuItems";
import type { MenuComponents } from "@/components/shared/RunMenuItems";
import { FlowInputDialog } from "@/components/flows/FlowInputDialog";
import { sidebarRowVariants } from "./row-variants";
import { SessionBadge, SessionDot } from "./SessionBadge";

const contextMenuComponents: MenuComponents = {
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Item: ContextMenuItem,
    Separator: ContextMenuSeparator,
};

const emptySessions: SessionRef[] = [];

interface SubtaskIndex {
    counts: Map<string, number>;
    sessions: Map<string, SessionRef[]>;
}

const subtaskIndexCache = new WeakMap<Scoped<Task>[], SubtaskIndex>();

function getSubtaskIndex(tasks: Scoped<Task>[]): SubtaskIndex {
    let index = subtaskIndexCache.get(tasks);
    if (!index) {
        const counts = new Map<string, number>();
        const sessions = new Map<string, SessionRef[]>();
        for (const t of tasks) {
            if (!t.parentId) continue;
            counts.set(t.parentId, (counts.get(t.parentId) ?? 0) + 1);
            if (t.sessions.length > 0) {
                const list = sessions.get(t.parentId);
                if (list) list.push(...t.sessions);
                else sessions.set(t.parentId, [...t.sessions]);
            }
        }
        index = { counts, sessions };
        subtaskIndexCache.set(tasks, index);
    }
    return index;
}

interface TaskRunSubmenuProps {
    backendId: string;
    projectId: string;
    projectPath: string;
    taskId: string;
    openEpoch: number;
    onRequestFlowInput: (state: FlowInputState) => void;
}

function TaskRunSubmenu({
    backendId,
    projectId,
    projectPath,
    taskId,
    openEpoch,
    onRequestFlowInput,
}: TaskRunSubmenuProps) {
    const runMenu = useRunMenu({
        backendId,
        projectId,
        projectPath,
        taskId,
        enabled: true,
        openEpoch,
        onRequestFlowInput,
    });
    // Keep Run mounted for the duration of an open menu once it appeared on open
    // (for example, while loading scripts that resolve empty) so keyboard focus
    // inside the menu never drops to document.body.
    const showRunSubmenu = runMenu.hasItems || runMenu.data.loading || !!projectPath;
    if (!showRunSubmenu) return null;

    return (
        <>
            <ContextMenuSub>
                <ContextMenuSubTrigger>
                    <PenIcon name="play" className="h-3.5 w-3.5" />
                    Run
                </ContextMenuSubTrigger>
                <ContextMenuSubContent>
                    <RunMenuItems
                        data={runMenu.data}
                        callbacks={runMenu.callbacks}
                        components={contextMenuComponents}
                    />
                </ContextMenuSubContent>
            </ContextMenuSub>
            <ContextMenuSeparator />
        </>
    );
}

/** What happens to a deleted task's worktree and branch. */
const WORKTREE_CHOICES = {
    keep: "Keep worktree and branch",
    worktree: "Delete worktree only",
    "worktree-and-branch": "Delete worktree and branch",
};
type WorktreeChoice = keyof typeof WORKTREE_CHOICES;

function isWorktreeChoice(value: string): value is WorktreeChoice {
    return value in WORKTREE_CHOICES;
}

interface TaskCardProps extends VariantProps<typeof sidebarRowVariants> {
    task: Scoped<Task>;
    projectId: string;
    projectPath: string;
    isActive: boolean;
    onClick: () => void;
    className?: string;
    archived?: boolean;
    compact?: boolean;
    /** Shown as one line: the title and a status dot per agent. */
    collapsed?: boolean;
    keyBadgeNumber?: number;
    isSubtask?: boolean;
    isExpanded?: boolean;
}

export function TaskCard({
    task,
    projectId,
    projectPath,
    isActive,
    onClick,
    className,
    archived,
    compact,
    collapsed = false,
    keyBadgeNumber,
    isSubtask,
    isExpanded,
}: TaskCardProps) {
    const requestKey =
        task.worktree.path && task.worktree.branch
            ? pullRequestKey(task.backendId, task.worktree.path, task.worktree.branch)
            : null;
    const requestStatus = usePullRequestStore((state) =>
        requestKey ? state.byKey[requestKey] : undefined,
    );
    const tracksDiff = !isSubtask && task.worktree.enabled;
    const diffStats = useDiffStore((s) => (tracksDiff ? s.statsByProject[task.id] : undefined));
    const behind = useDiffStore((s) => (tracksDiff ? (s.behindByProject[task.id] ?? 0) : 0));
    const currentPr = requestStatus?.status === "found" ? requestStatus.pr : task.worktree.pr;
    const labels = pullRequestLabels(
        requestStatus?.provider ?? (currentPr ? (currentPr.provider ?? "github") : null),
    );
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [worktreeChoice, setWorktreeChoice] = useState<WorktreeChoice>("keep");
    const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [menuOpenEpoch, setMenuOpenEpoch] = useState(0);
    const [flowInputState, setFlowInputState] = useState<FlowInputState | null>(null);
    const archiveTask = useTaskStore((s) => s.archiveTask);
    const unarchiveTask = useTaskStore((s) => s.unarchiveTask);
    const deleteTask = useTaskStore((s) => s.deleteTask);
    const updateTask = useTaskStore((s) => s.updateTask);
    const requestNewSubtask = useTaskCreationStore((s) => s.requestNewSubtask);
    const subtaskCount = useTaskStore((s) =>
        isSubtask ? 0 : (getSubtaskIndex(s.tasks).counts.get(task.id) ?? 0),
    );
    const subtaskSessions = useTaskStore(
        useShallow((s) => {
            if (isSubtask || isExpanded) return emptySessions;
            return getSubtaskIndex(s.tasks).sessions.get(task.id) ?? emptySessions;
        }),
    );
    const displaySessions = useMemo(
        () => (isExpanded || isSubtask ? task.sessions : [...task.sessions, ...subtaskSessions]),
        [task.sessions, subtaskSessions, isExpanded, isSubtask],
    );
    const canDeleteWorktree =
        task.worktree.enabled &&
        !isSubtask &&
        (Boolean(task.worktree.path) || Boolean(task.worktree.setupError && task.worktree.branch));
    // A failed setup never deletes a branch that was there before the task.
    const keepsBranch = Boolean(task.worktree.existingBranch) && !task.worktree.path;
    const worktreeChoices: WorktreeChoice[] = keepsBranch
        ? ["keep", "worktree"]
        : ["keep", "worktree", "worktree-and-branch"];
    const handleContextMenuOpenChange = useCallback((next: boolean) => {
        setContextMenuOpen(next);
        if (next) setMenuOpenEpoch((n) => n + 1);
    }, []);

    const handleFlowInputSubmit = useCallback(
        (values: Record<string, string>) => {
            if (!flowInputState) return;
            useTaskStore.getState().setActiveTask(task.id);
            useUIStore.getState().setActiveProject(projectId);
            useUIStore.getState().setFocusedPanel("workspace");
            void useFlowStore.getState().startFlow(task.backendId, {
                ...flowInputState.owner,
                inputValues: values,
            });
            setFlowInputState(null);
        },
        [flowInputState, task.id, task.backendId, projectId],
    );

    const handleFlowInputCancel = useCallback(() => {
        setFlowInputState(null);
    }, []);

    const cardClasses = useMemo(
        () =>
            cn(
                sidebarRowVariants({ active: isActive }),
                contextMenuOpen &&
                    !isActive &&
                    "bg-[var(--row-hover,color-mix(in_oklab,var(--accent)_8%,transparent))] text-foreground",
                className,
            ),
        [isActive, contextMenuOpen, className],
    );

    const usingDescriptionAsTitle = !task.title && !!task.description;
    const rawTitle = task.title || task.description || "Untitled";
    const title =
        usingDescriptionAsTitle && rawTitle.length > 50
            ? rawTitle.slice(0, 50) + "\u2026"
            : rawTitle;
    const description = !usingDescriptionAsTitle ? (task.description ?? null) : null;

    const openAddSubtask = useCallback(() => {
        requestNewSubtask(task);
    }, [requestNewSubtask, task]);

    const handleArchiveConfirm = useCallback(() => {
        void archiveTask(task);
    }, [archiveTask, task]);

    const openArchive = useCallback(() => {
        if (subtaskCount > 0) {
            setArchiveConfirmOpen(true);
        } else {
            void archiveTask(task);
        }
    }, [archiveTask, subtaskCount, task]);

    const openUnarchive = useCallback(() => {
        void unarchiveTask(task);
    }, [unarchiveTask, task]);

    const togglePin = useCallback(() => {
        void updateTask(task, { pinned: !task.pinned });
    }, [task, updateTask]);

    const setCollapsed = useCallback(
        (next: boolean) => {
            void updateTask(task, { collapsed: next });
        },
        [task, updateTask],
    );

    const handleClick = () => {
        if (collapsed) setCollapsed(false);
        onClick();
    };

    const openDelete = useCallback(() => {
        setWorktreeChoice("keep");
        setDeleteOpen(true);
    }, []);

    const handleDeleteConfirm = useCallback(() => {
        const deletes = canDeleteWorktree && worktreeChoice !== "keep";
        void deleteTask(task, deletes ? { worktree: worktreeChoice } : undefined);
    }, [deleteTask, task, canDeleteWorktree, worktreeChoice]);

    const isSessionDropTarget = useUIStore((s) => s.sessionDropTarget?.key === `task:${task.id}`);

    const showBadges =
        !collapsed && (displaySessions.length > 0 || (!isSubtask && task.worktree.enabled));

    const cardBody = (
        <div
            role="button"
            tabIndex={0}
            data-session-drop={`task:${task.id}`}
            data-session-drop-backend={task.backendId}
            onClick={(e) => {
                e.stopPropagation();
                handleClick();
            }}
            onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleClick();
                }
            }}
            className={cn(
                cardClasses,
                "ml-3 flex flex-col",
                "group relative min-w-0 overflow-hidden [-webkit-app-region:no-drag]",
                compact && "py-1.5",
                collapsed && "flex-row items-center gap-2 py-1",
                isSubtask && "ml-0.5 py-1.5",
                isSessionDropTarget && "ring-accent ring-2",
            )}>
            <div className="min-w-0 flex-1">
                <TruncatedText
                    truncate={compact || collapsed}
                    tooltip={compact || collapsed}
                    tooltipSide="right"
                    className={cn(
                        isSubtask ? "text-xs" : "text-sm",
                        isActive && "text-foreground",
                        "leading-normal font-medium",
                        collapsed && "font-normal",
                        collapsed && !isActive && "text-foreground/68",
                    )}>
                    {title}
                </TruncatedText>
            </div>
            {collapsed && keyBadgeNumber == null && displaySessions.length > 0 && (
                <div className="flex shrink-0 items-center gap-1">
                    {displaySessions.map((session) => (
                        <SessionDot key={session.id} session={session} />
                    ))}
                </div>
            )}
            {keyBadgeNumber != null && (
                <div className={collapsed ? "shrink-0" : "absolute top-2 right-2"}>
                    <KeyBadge number={keyBadgeNumber} />
                </div>
            )}
            {!compact && !collapsed && description && (
                <div className="min-w-0 flex-1">
                    <TruncatedText
                        tooltip
                        tooltipSide="right"
                        tooltipDelay={1000}
                        tooltipClassName="max-w-[300px]"
                        className="text-foreground/50 text-xs leading-normal">
                        {description}
                    </TruncatedText>
                </div>
            )}

            {showBadges && (
                <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
                    {!isSubtask && task.worktree.enabled && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Badge
                                    variant="outline"
                                    className="border-border/60 bg-muted/50 min-h-4.5 gap-0.5 px-1 py-0 text-[10px] font-medium">
                                    <PenIcon name="git-branch" className="text-muted-foreground" />
                                    {currentPr && (
                                        <span className="text-accent">
                                            {labels.short} {labels.short === "MR" ? "!" : "#"}
                                            {currentPr.number} {currentPr.state ?? "open"}
                                        </span>
                                    )}
                                    {behind > 0 && <span className="text-info">↓{behind}</span>}
                                    {diffStats && (
                                        <>
                                            <span className="text-success">
                                                +{diffStats.additions}
                                            </span>
                                            <span className="text-destructive">
                                                -{diffStats.deletions}
                                            </span>
                                        </>
                                    )}
                                </Badge>
                            </TooltipTrigger>
                            <TooltipContent side="right">
                                {task.worktree.branch ?? "pending"}
                                {requestStatus?.status === "unavailable" && (
                                    <div className="text-muted-foreground">
                                        {requestStatus.message}
                                    </div>
                                )}
                            </TooltipContent>
                        </Tooltip>
                    )}
                    {displaySessions.map((session) => (
                        <SessionBadge key={session.id} session={session} mode={session.mode} />
                    ))}
                </div>
            )}
        </div>
    );

    return (
        <>
            <ContextMenu onOpenChange={handleContextMenuOpenChange}>
                <ContextMenuTrigger asChild>{cardBody}</ContextMenuTrigger>
                <ContextMenuContent>
                    {!archived && !isSubtask && (
                        <>
                            <ContextMenuItem onSelect={openAddSubtask}>
                                <PenIcon name="plus" className="h-3.5 w-3.5" />
                                Add subtask
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={togglePin}>
                                <PenIcon
                                    name={task.pinned ? "pin-on" : "pin-off"}
                                    className="h-3.5 w-3.5"
                                />
                                {task.pinned ? "Unpin task" : "Pin task"}
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={() => setCollapsed(!collapsed)}>
                                <PenIcon
                                    name={collapsed ? "chevron" : "minus"}
                                    turn={collapsed ? "down" : undefined}
                                    className="h-3.5 w-3.5"
                                />
                                {collapsed ? "Expand task" : "Collapse task"}
                            </ContextMenuItem>
                            <ContextMenuSeparator />
                        </>
                    )}
                    {contextMenuOpen && (
                        <TaskRunSubmenu
                            backendId={task.backendId}
                            projectId={projectId}
                            projectPath={projectPath}
                            taskId={task.id}
                            openEpoch={menuOpenEpoch}
                            onRequestFlowInput={setFlowInputState}
                        />
                    )}
                    {archived ? (
                        <ContextMenuItem onSelect={openUnarchive}>
                            <PenIcon name="unarchive" className="h-3.5 w-3.5" />
                            Unarchive task
                        </ContextMenuItem>
                    ) : (
                        <ContextMenuItem onSelect={openArchive}>
                            <PenIcon name="archive" className="h-3.5 w-3.5" />
                            Archive task
                        </ContextMenuItem>
                    )}
                    <ContextMenuItem variant="destructive" onSelect={openDelete}>
                        <PenIcon name="delete" className="h-3.5 w-3.5" />
                        Delete task
                    </ContextMenuItem>
                </ContextMenuContent>
            </ContextMenu>
            <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                <AlertDialogContent onClick={(e: MouseEvent) => e.stopPropagation()}>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Delete task</AlertDialogTitle>
                        <AlertDialogDescription>
                            {subtaskCount > 0
                                ? `This will permanently delete this task and its ${subtaskCount} subtask${subtaskCount > 1 ? "s" : ""}, their sessions, and all logs. This action cannot be undone.`
                                : "This will permanently delete this task, its sessions, and all logs. This action cannot be undone."}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {canDeleteWorktree && (
                        <div className="flex flex-col gap-1.5">
                            <div className="flex min-w-0 items-baseline gap-2">
                                <Label htmlFor={`delete-worktree-${task.id}`}>Worktree</Label>
                                <span className="text-ansi-comment min-w-0 truncate font-mono text-[11px]">
                                    {task.worktree.branch}
                                </span>
                            </div>
                            <Select
                                value={worktreeChoice}
                                onValueChange={(value) => {
                                    if (isWorktreeChoice(value)) setWorktreeChoice(value);
                                }}>
                                <SelectTrigger id={`delete-worktree-${task.id}`} className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {worktreeChoices.map((choice) => (
                                        <SelectItem key={choice} value={choice}>
                                            {WORKTREE_CHOICES[choice]}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={handleDeleteConfirm} variant="destructive">
                            Delete
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
                <AlertDialogContent onClick={(e: MouseEvent) => e.stopPropagation()}>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Archive task</AlertDialogTitle>
                        <AlertDialogDescription>
                            This task has {subtaskCount} subtask{subtaskCount > 1 ? "s" : ""} that
                            will also be archived. Archive all?
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={handleArchiveConfirm}>
                            Archive
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            {flowInputState && (
                <FlowInputDialog
                    open
                    backendId={task.backendId}
                    flowName={flowInputState.flowName}
                    inputs={flowInputState.inputs}
                    onSubmit={handleFlowInputSubmit}
                    onCancel={handleFlowInputCancel}
                />
            )}
        </>
    );
}
