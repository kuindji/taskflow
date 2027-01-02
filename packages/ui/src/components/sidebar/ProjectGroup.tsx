import { Fragment, useCallback, useMemo, useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
    aggregateDisplayStatus,
    displaySessionStatus,
    type Project,
    type SessionMode,
    type Task,
} from "@taskflow/shared";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { IdleDot, StatusDot } from "@/components/ui/status-dot";
import { SessionBadge } from "./SessionBadge";
import { TaskCard } from "./TaskCard";
import { NoDragSpacer } from "./NoDragSpacer";
import { MissingLocationDialog } from "./MissingLocationDialog";
import { groupTasksByParent } from "./task-groups";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { KeyBadge } from "@/components/ui/key-badge";
import type { Scoped } from "@/lib/backend-scope";
import { cn } from "@/lib/utils";
import { useSessionStore } from "@/stores/session-store";
import { useUIStore } from "@/stores/ui-store";
import { useDiffStore } from "@/stores/diff-store";
import { useFlowStore } from "@/stores/flow-store";
import { useTaskStore } from "@/stores/task-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { useProjectStore } from "@/stores/project-store";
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
import { ForkProjectDialog } from "@/components/workspace/ForkProjectDialog";
import { RemoveProjectDialog } from "@/components/workspace/RemoveProjectDialog";
import { FlowInputDialog } from "@/components/flows/FlowInputDialog";
import { RunMenuItems } from "@/components/shared/RunMenuItems";
import type { MenuComponents } from "@/components/shared/RunMenuItems";
import { useRunMenu, type FlowInputState } from "@/hooks/useRunMenu";

const contextMenuComponents: MenuComponents = {
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Item: ContextMenuItem,
    Separator: ContextMenuSeparator,
};

interface ProjectRunSubmenuProps {
    backendId: string;
    projectId: string;
    projectPath: string;
    openEpoch: number;
    onRequestFlowInput: (state: FlowInputState) => void;
}

function ProjectRunSubmenu({
    backendId,
    projectId,
    projectPath,
    openEpoch,
    onRequestFlowInput,
}: ProjectRunSubmenuProps) {
    const runMenu = useRunMenu({
        backendId,
        projectId,
        projectPath,
        enabled: true,
        openEpoch,
        onRequestFlowInput,
    });
    // Keep Run mounted for the duration of an open menu once it appeared on open
    // so keyboard focus never drops to document.body if async sources return empty.
    const showRunSubmenu = runMenu.hasItems || runMenu.data.loading || !!projectPath;
    if (!showRunSubmenu) return null;

    return (
        <>
            <ContextMenuSeparator />
            <ContextMenuSub>
                <ContextMenuSubTrigger>
                    <PenIcon name="play" className="h-4 w-4" />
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
        </>
    );
}

interface ProjectGroupProps {
    project: Scoped<Project>;
    tasks: Scoped<Task>[];
    activeTaskId: string | null;
    isActive: boolean;
    keyBadgeNumber?: number;
    taskKeyBadges?: Record<string, number>;
    onProjectClick: (projectId: string) => void;
    onTaskClick: (taskId: string) => void;
    archived?: boolean;
    compact?: boolean;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

export function ProjectGroup({
    project,
    tasks,
    activeTaskId,
    isActive,
    keyBadgeNumber,
    taskKeyBadges,
    onProjectClick,
    onTaskClick,
    archived,
    compact,
    open,
    onOpenChange,
}: ProjectGroupProps) {
    const [missingDialogOpen, setMissingDialogOpen] = useState(false);
    const [forkOpen, setForkOpen] = useState(false);
    const [removeOpen, setRemoveOpen] = useState(false);
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [menuOpenEpoch, setMenuOpenEpoch] = useState(0);
    const [flowInputState, setFlowInputState] = useState<FlowInputState | null>(null);
    const requestNewTask = useTaskCreationStore((s) => s.requestNewTask);
    const archiveProject = useProjectStore((s) => s.archiveProject);
    const unarchiveProject = useProjectStore((s) => s.unarchiveProject);
    const removeProject = useProjectStore((s) => s.removeProject);
    const handleContextMenuOpenChange = useCallback((next: boolean) => {
        setContextMenuOpen(next);
        if (next) setMenuOpenEpoch((n) => n + 1);
    }, []);

    const handleFlowInputSubmit = useCallback(
        (values: Record<string, string>) => {
            if (!flowInputState) return;
            useTaskStore.getState().setActiveTask(null);
            useUIStore.getState().setActiveProject(project.id);
            useUIStore.getState().setFocusedPanel("workspace");
            void useFlowStore.getState().startFlow(project.backendId, {
                ...flowInputState.owner,
                inputValues: values,
            });
            setFlowInputState(null);
        },
        [flowInputState, project.id, project.backendId],
    );

    const handleFlowInputCancel = useCallback(() => {
        setFlowInputState(null);
    }, []);

    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: project.id,
    });
    const sortableStyle = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : undefined,
    };

    const { topLevelTasks, subtaskMap } = useMemo(() => groupTasksByParent(tasks), [tasks]);

    const activeSubtaskParentIds = useMemo(() => {
        const ids = new Set<string>();
        if (!activeTaskId) return ids;
        for (const [parentId, subs] of subtaskMap) {
            if (parentId === activeTaskId || subs.some((s) => s.id === activeTaskId)) {
                ids.add(parentId);
            }
        }
        return ids;
    }, [activeTaskId, subtaskMap]);

    const locationInvalid = project.locationValid === false;
    const projectToggleLabel = open ? "Collapse project" : "Expand project";
    const projectStatus = useSessionStore((state) => {
        if (open || locationInvalid) return undefined;
        const statusOf = (session: { id: string; mode?: SessionMode }) =>
            displaySessionStatus(
                state.sessionStatus[session.id],
                session.mode,
                state.pendingRequestsBySession[session.id]?.count ?? 0,
            );
        return aggregateDisplayStatus([
            ...project.sessions.map(statusOf),
            ...tasks.flatMap((task) => task.sessions.map(statusOf)),
        ]);
    });

    const branch = useDiffStore((s) => s.branchByProject[project.id] ?? null);
    const diffStats = useDiffStore((s) => s.statsByProject[project.id]);
    const behind = useDiffStore((s) => s.behindByProject[project.id] ?? 0);

    const hasAgents = project.sessions.length > 0 || tasks.some((t) => t.sessions.length > 0);

    const handleProjectClick = () => {
        if (locationInvalid) {
            setMissingDialogOpen(true);
        } else {
            onProjectClick(project.id);
        }
    };

    const handleCreateTask = () => {
        requestNewTask(project.id);
    };

    const handleToggleProjectArchive = () => {
        return project.hidden ? unarchiveProject(project) : archiveProject(project);
    };

    const isSessionDropTarget = useUIStore(
        (s) => s.sessionDropTarget?.key === `project:${project.id}`,
    );

    const projectHeader = (
        <div
            data-session-drop={`project:${project.id}`}
            data-session-drop-backend={project.backendId}
            className={cn(
                "group flex min-w-0 flex-col overflow-hidden",
                "rounded-lg transition-colors duration-300 [-webkit-app-region:no-drag]",
                (isActive || contextMenuOpen) && !locationInvalid
                    ? isActive
                        ? "bg-[var(--row-selected,color-mix(in_oklab,var(--accent)_15%,transparent))]"
                        : "bg-[var(--row-hover,color-mix(in_oklab,var(--accent)_8%,transparent))]"
                    : "hover:bg-[var(--row-hover,color-mix(in_oklab,var(--accent)_5%,transparent))]",
                isSessionDropTarget && "ring-accent ring-2",
            )}>
            <div className="flex items-center">
                <button
                    onClick={(e) => {
                        e.stopPropagation();
                        onOpenChange(!open);
                    }}
                    aria-label={projectToggleLabel}
                    className="text-foreground flex shrink-0 items-center px-1">
                    <PenIcon
                        name="chevron"
                        className={cn("h-3.5 w-3.5 duration-200", open ? "rotate-90" : "")}
                    />
                </button>
                <button
                    {...attributes}
                    {...listeners}
                    onClick={(e) => {
                        e.stopPropagation();
                        handleProjectClick();
                    }}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 overflow-hidden py-1.5 pr-1.5 text-left"
                    title={project.name}>
                    {locationInvalid && (
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <PenIcon
                                    name="warning"
                                    className="text-warning h-3.5 w-3.5 shrink-0"
                                />
                            </TooltipTrigger>
                            <TooltipContent side="right" sideOffset={4}>
                                Project location not found
                            </TooltipContent>
                        </Tooltip>
                    )}
                    {!open &&
                        !locationInvalid &&
                        (projectStatus ? (
                            <StatusDot status={projectStatus} />
                        ) : (
                            hasAgents && <IdleDot />
                        ))}
                    <span
                        className={cn(
                            "block min-w-0 truncate text-sm font-medium tracking-wide",
                            locationInvalid ? "text-foreground/50" : "text-foreground",
                        )}>
                        {project.name}
                    </span>
                    {project.hidden && (
                        <PenIcon
                            name="archive"
                            aria-label="Archived project"
                            className="text-muted-foreground h-3.5 w-3.5 shrink-0"
                        />
                    )}
                    {!locationInvalid && branch && (
                        <span className="text-foreground/40 min-w-0 truncate text-xs">
                            ({branch})
                        </span>
                    )}
                </button>
                {!locationInvalid && (keyBadgeNumber != null || diffStats || behind > 0) && (
                    <div className="relative mr-1.5 flex shrink-0 items-center">
                        {keyBadgeNumber != null ? (
                            <KeyBadge number={keyBadgeNumber} />
                        ) : (
                            <Badge
                                variant="outline"
                                className="border-border/60 bg-muted/50 gap-0.5 px-1.5 py-0 text-[10px] font-medium">
                                {behind > 0 && <span className="text-info">↓{behind}</span>}
                                {diffStats && (
                                    <>
                                        <span className="text-success">+{diffStats.additions}</span>
                                        <span className="text-destructive">
                                            -{diffStats.deletions}
                                        </span>
                                    </>
                                )}
                            </Badge>
                        )}
                    </div>
                )}
            </div>
            {open && !locationInvalid && project.sessions.length > 0 && (
                <button
                    onClick={(e) => {
                        e.stopPropagation();
                        handleProjectClick();
                    }}
                    className="min-w-0 cursor-pointer pr-1.5 pb-1.5 pl-5.5 text-left"
                    title={project.name}>
                    <div className="flex min-w-0 flex-wrap gap-1">
                        {project.sessions.map((session) => (
                            <SessionBadge key={session.id} session={session} mode={session.mode} />
                        ))}
                    </div>
                </button>
            )}
        </div>
    );

    //max-w-[calc(100%-0.75rem)]
    return (
        <>
            <Collapsible
                ref={setNodeRef}
                style={sortableStyle}
                open={open}
                onOpenChange={onOpenChange}
                className={cn(
                    "min-w-0 rounded-lg border border-transparent",
                    // open && topLevelTasks.length > 0 ? "border border-white/50" : ""
                )}>
                <ContextMenu onOpenChange={handleContextMenuOpenChange}>
                    <ContextMenuTrigger asChild>{projectHeader}</ContextMenuTrigger>
                    <ContextMenuContent>
                        <ContextMenuItem onSelect={handleCreateTask}>
                            <PenIcon name="plus" className="h-4 w-4" />
                            Create task
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => setForkOpen(true)}>
                            <PenIcon name="git-fork" className="h-4 w-4" />
                            Fork project
                        </ContextMenuItem>
                        {contextMenuOpen && (
                            <ProjectRunSubmenu
                                backendId={project.backendId}
                                projectId={project.id}
                                projectPath={project.path}
                                openEpoch={menuOpenEpoch}
                                onRequestFlowInput={setFlowInputState}
                            />
                        )}
                        <ContextMenuSeparator />
                        <ContextMenuItem onSelect={handleToggleProjectArchive}>
                            {project.hidden ? (
                                <PenIcon name="unarchive" className="h-4 w-4" />
                            ) : (
                                <PenIcon name="archive" className="h-4 w-4" />
                            )}
                            {project.hidden ? "Unarchive project" : "Archive project"}
                        </ContextMenuItem>
                        <ContextMenuItem variant="destructive" onSelect={() => setRemoveOpen(true)}>
                            <PenIcon name="delete" className="h-4 w-4" />
                            Delete project
                        </ContextMenuItem>
                    </ContextMenuContent>
                </ContextMenu>
                {!locationInvalid && (
                    <CollapsibleContent
                        className={
                            cn()

                            // topLevelTasks.length > 0 ? "border-border/40 mb-0.5 border-b pb-1" : "",
                        }>
                        {topLevelTasks.map((task, index) => {
                            const subtasks = subtaskMap.get(task.id);
                            const hasSubtasks = !!subtasks && subtasks.length > 0;
                            // The archive shows every task in full.
                            const isCollapsed = task.collapsed === true && !archived;
                            const holdsActive = activeSubtaskParentIds.has(task.id);
                            const isExpanded = holdsActive && !isCollapsed;
                            const prevTask = index > 0 ? topLevelTasks[index - 1] : null;
                            const showPinnedSeparator = prevTask?.pinned === true && !task.pinned;

                            return (
                                <div key={task.id}>
                                    {showPinnedSeparator && (
                                        <div className="border-border/40 mx-3 mt-1 mb-0.25 border-t" />
                                    )}
                                    <NoDragSpacer />
                                    <TaskCard
                                        task={task}
                                        projectId={project.id}
                                        projectPath={project.path}
                                        // Collapsed, it also stands for the open subtask it hides.
                                        isActive={
                                            task.id === activeTaskId || (isCollapsed && holdsActive)
                                        }
                                        onClick={() => onTaskClick(task.id)}
                                        archived={archived}
                                        collapsed={isCollapsed}
                                        compact={compact}
                                        isSubtask={false}
                                        isExpanded={hasSubtasks && isExpanded}
                                        keyBadgeNumber={taskKeyBadges?.[task.id]}
                                    />
                                    {hasSubtasks && isExpanded && (
                                        <div className="pl-4">
                                            {subtasks.map((subtask) => (
                                                <Fragment key={subtask.id}>
                                                    <NoDragSpacer />
                                                    <TaskCard
                                                        task={subtask}
                                                        projectId={project.id}
                                                        projectPath={project.path}
                                                        isActive={subtask.id === activeTaskId}
                                                        onClick={() => onTaskClick(subtask.id)}
                                                        archived={archived}
                                                        compact={compact}
                                                        isSubtask={true}
                                                    />
                                                </Fragment>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </CollapsibleContent>
                )}
            </Collapsible>

            <MissingLocationDialog
                project={project}
                open={missingDialogOpen}
                onOpenChange={setMissingDialogOpen}
            />
            <ForkProjectDialog open={forkOpen} onOpenChange={setForkOpen} project={project} />
            <RemoveProjectDialog
                open={removeOpen}
                project={project}
                onOpenChange={setRemoveOpen}
                onRemove={removeProject}
                onArchive={archiveProject}
            />
            {flowInputState && (
                <FlowInputDialog
                    open
                    backendId={project.backendId}
                    flowName={flowInputState.flowName}
                    inputs={flowInputState.inputs}
                    onSubmit={handleFlowInputSubmit}
                    onCancel={handleFlowInputCancel}
                />
            )}
        </>
    );
}
