import { useId, useMemo, useState, type KeyboardEvent } from "react";
import {
    AGENT_DISPLAY_NAMES,
    ALL_AGENT_TYPES,
    getWorktreeState,
    type AgentType,
    type SessionOwnerRef,
    type Task,
} from "@taskflow/shared";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { AGENT_META } from "@/components/workspace/tab-constants";
import {
    getProjectWorkspaceKey,
    getTaskWorkspaceKey,
    MASTER_WORKSPACE_KEY,
    useActiveWorkspace,
} from "@/hooks/useActiveWorkspace";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import type { Scoped } from "@/lib/backend-scope";
import { openSession } from "@/lib/open-session";
import { cn } from "@/lib/utils";
import { useDiffStore } from "@/stores/diff-store";
import { useSessionStore } from "@/stores/session-store";
import { useSettingsStore } from "@/stores/settings-store";
import { focusedPaneKey } from "@/stores/ui-store";
import {
    machineNames,
    MASTER_PLACE,
    openChats,
    taskTitle,
    type AttentionSources,
} from "./attention-rows";
import { workspaceBranch } from "./chat-rows";
import { useOpenChatSources } from "./hooks/useOpenChatSources";
import { groupTasksByParent } from "./task-groups";

const NO_TASK = "none";
/** Long names and branches are cut in the menus instead of running out of the window. */
const MENU_WIDTH = "w-[var(--radix-select-trigger-width)]";
const MENU_ITEM = "*:min-w-0";

/** In a worktree that isn't there, an agent in a terminal would run in the project's checkout. */
function canStartIn(task: Pick<Task, "worktree">): boolean {
    const state = getWorktreeState(task.worktree);
    return state === "disabled" || state === "ready";
}

/** The projects and tasks a chat can be started in, and whether Master Workspace is one. */
function startPlaces({ projects, tasks, liveIds, primaryId }: AttentionSources) {
    return {
        projects: projects.filter((p) => liveIds.includes(p.backendId) && !p.hidden),
        tasks: tasks.filter((t) => liveIds.includes(t.backendId) && t.status !== "archived"),
        masterId: primaryId !== null && liveIds.includes(primaryId) ? primaryId : null,
    };
}
type StartPlaces = ReturnType<typeof startPlaces>;

/** The open workspace, the newest chat's, the first project or Master, if a chat can start there. */
function defaultOwner(
    sources: AttentionSources,
    places: StartPlaces,
    open: SessionOwnerRef | null,
): SessionOwnerRef | null {
    const newest = openChats(sources).sort((a, b) =>
        (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
    );
    const first = places.projects.at(0);
    const candidates: (SessionOwnerRef | null)[] = [
        open,
        ...newest.map((chat) => chat.owner),
        first ? { projectId: first.id } : null,
        { master: true },
    ];
    const isListed = (id: string | undefined) => places.projects.some((p) => p.id === id);
    const canStart = (owner: SessionOwnerRef | null) => {
        if (!owner) return false;
        if (owner.master) return places.masterId !== null;
        if (!owner.taskId) return isListed(owner.projectId);
        const task = places.tasks.find((t) => t.id === owner.taskId);
        return task !== undefined && isListed(task.projectId) && canStartIn(task);
    };
    return candidates.find(canStart) ?? null;
}

function useOpenOwner(): SessionOwnerRef | null {
    const { scope, task, project } = useActiveWorkspace();
    if (scope === "master") return { master: true };
    if (task) return { taskId: task.id };
    return project ? { projectId: project.id } : null;
}

/** Starts a chat in a project or a task chosen here, and opens it. */
export function NewChatDialog({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const [starting, setStarting] = useState(false);
    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!starting) onOpenChange(next);
            }}>
            <DialogContent showCloseButton={!starting}>
                <DialogHeader>
                    <DialogTitle>New Chat</DialogTitle>
                </DialogHeader>
                {/* Mounted with each opening, so it starts from the default again. */}
                <NewChatForm
                    starting={starting}
                    onStartingChange={setStarting}
                    onClose={() => onOpenChange(false)}
                />
            </DialogContent>
        </Dialog>
    );
}

function NewChatForm({
    starting,
    onStartingChange,
    onClose,
}: {
    starting: boolean;
    onStartingChange: (starting: boolean) => void;
    onClose: () => void;
}) {
    const id = useId();
    const sources = useOpenChatSources();
    const branchByTarget = useDiffStore((s) => s.branchByProject);
    const createSession = useSessionStore((s) => s.createSession);
    const places = useMemo(() => startPlaces(sources), [sources]);
    const openOwner = useOpenOwner();
    const [initial] = useState(() => defaultOwner(sources, places, openOwner));
    /** A project's id, or Master's key. */
    const [projectId, setProjectId] = useState<string>(() => {
        if (initial?.master) return MASTER_WORKSPACE_KEY;
        const task = places.tasks.find((t) => t.id === initial?.taskId);
        return task?.projectId ?? initial?.projectId ?? "";
    });
    const [taskId, setTaskId] = useState<string>(initial?.taskId ?? NO_TASK);
    const [picked, setPicked] = useState<AgentType | null>(null);
    const [error, setError] = useState<string | null>(null);

    const isMaster = projectId === MASTER_WORKSPACE_KEY;
    const project = places.projects.find((p) => p.id === projectId) ?? null;
    const backendId = isMaster ? places.masterId : (project?.backendId ?? null);
    const machineOf = machineNames(places.projects, sources.machines);

    const taskRows = useMemo(() => {
        if (!project) return [];
        const own = places.tasks.filter(
            (t) => t.projectId === project.id && t.backendId === project.backendId,
        );
        const { topLevelTasks, subtaskMap } = groupTasksByParent(own);
        return topLevelTasks.flatMap((task) => [
            { task, isSubtask: false },
            ...(subtaskMap.get(task.id) ?? []).map((sub) => ({ task: sub, isSubtask: true })),
        ]);
    }, [places.tasks, project]);
    const task = taskRows.find((row) => row.task.id === taskId)?.task ?? null;

    const available = useAgentAvailability(backendId);
    const favorites = useSettingsStore((s) => s.settings?.general.favoriteAgents);
    const machineDefault = useSettingsStore((s) =>
        backendId === null ? undefined : s.byBackend[backendId]?.general.defaultAgent,
    );
    const agents = useMemo(
        () =>
            [...new Set([...(favorites ?? []), ...ALL_AGENT_TYPES])].filter((type) =>
                available.some((agent) => agent.type === type && agent.available),
            ),
        [favorites, available],
    );
    const agent =
        agents.find((type) => type === picked) ??
        agents.find((type) => type === machineDefault) ??
        agents.at(0) ??
        null;

    let owner: SessionOwnerRef | null = null;
    if (isMaster) owner = { master: true };
    else if (taskId !== NO_TASK) owner = task && canStartIn(task) ? { taskId } : null;
    else if (project) owner = { projectId };
    const canStart = !starting && backendId !== null && owner !== null && agent !== null;

    const start = async () => {
        if (starting || backendId === null || owner === null || agent === null) return;
        const workspaceKey = owner.taskId
            ? getTaskWorkspaceKey(owner.taskId)
            : owner.projectId
              ? getProjectWorkspaceKey(owner.projectId)
              : MASTER_WORKSPACE_KEY;
        onStartingChange(true);
        setError(null);
        try {
            const sessionId = await createSession(
                { ...owner, backendId },
                agent,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                focusedPaneKey(workspaceKey),
            );
            openSession(backendId, owner, sessionId);
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to start the chat");
        } finally {
            onStartingChange(false);
        }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canStart) {
            e.preventDefault();
            void start();
        }
    };

    const branchOf = (of: Scoped<Task> | null) =>
        project && workspaceBranch(project.id, of, sources.tasks, branchByTarget);

    return (
        <div onKeyDown={handleKeyDown} className="contents">
            <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${id}-project`}>Project</Label>
                    <Select
                        value={projectId}
                        disabled={starting}
                        onValueChange={(next) => {
                            setProjectId(next);
                            setTaskId(NO_TASK);
                            setError(null);
                        }}>
                        <SelectTrigger id={`${id}-project`} className="w-full">
                            <SelectValue placeholder="Select a project" />
                        </SelectTrigger>
                        <SelectContent position="popper" className={MENU_WIDTH}>
                            {places.masterId !== null && (
                                <SelectItem value={MASTER_WORKSPACE_KEY}>{MASTER_PLACE}</SelectItem>
                            )}
                            {places.projects.map((p) => {
                                const machine = machineOf(p.backendId);
                                return (
                                    <SelectItem key={p.id} value={p.id} className={MENU_ITEM}>
                                        <Place
                                            name={
                                                machine === null ? p.name : `${machine} · ${p.name}`
                                            }
                                            branch={null}
                                        />
                                    </SelectItem>
                                );
                            })}
                        </SelectContent>
                    </Select>
                </div>

                {!isMaster && (
                    <div className="flex flex-col gap-1.5">
                        <Label htmlFor={`${id}-task`}>Task</Label>
                        <Select
                            value={taskId}
                            disabled={starting || !project}
                            onValueChange={(next) => {
                                setTaskId(next);
                                setError(null);
                            }}>
                            <SelectTrigger id={`${id}-task`} className="w-full">
                                <SelectValue placeholder="Select a task" />
                            </SelectTrigger>
                            <SelectContent position="popper" className={MENU_WIDTH}>
                                <SelectItem value={NO_TASK} className={MENU_ITEM}>
                                    <Place name="No task" branch={branchOf(null)} />
                                </SelectItem>
                                {taskRows.map(({ task: row, isSubtask }) => (
                                    <SelectItem
                                        key={row.id}
                                        value={row.id}
                                        disabled={!canStartIn(row)}
                                        className={cn(MENU_ITEM, isSubtask && "pl-5")}>
                                        <Place name={taskTitle(row)} branch={branchOf(row)} />
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}

                <fieldset disabled={starting} className="m-0 flex flex-col gap-1.5 border-0 p-0">
                    <legend className="text-muted-foreground mb-1.5 p-0 text-sm font-medium">
                        Agent
                    </legend>
                    {agents.length === 0 ? (
                        <p className="text-muted-foreground m-0 text-sm">
                            {backendId === null
                                ? "Select a project first."
                                : "No agent is installed on this machine."}
                        </p>
                    ) : (
                        <div className="grid grid-cols-2 gap-1.5">
                            {agents.map((type) => {
                                const { icon: AgentIcon, colorClass } = AGENT_META[type];
                                return (
                                    <label
                                        key={type}
                                        className="border-border has-checked:border-accent has-checked:bg-muted has-focus-visible:ring-ring hover:bg-muted flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm has-focus-visible:ring-2">
                                        <input
                                            type="radio"
                                            name={`${id}-agent`}
                                            value={type}
                                            checked={type === agent}
                                            onChange={() => setPicked(type)}
                                            className="sr-only"
                                        />
                                        <span className={colorClass}>
                                            <AgentIcon className="h-4 w-4" />
                                        </span>
                                        {AGENT_DISPLAY_NAMES[type]}
                                    </label>
                                );
                            })}
                        </div>
                    )}
                </fieldset>
            </div>

            {error !== null && (
                <p role="alert" className="text-destructive-text m-0 text-xs break-words">
                    {error}
                </p>
            )}

            <DialogFooter>
                <Button variant="secondary" size="sm" disabled={starting} onClick={onClose}>
                    Cancel
                </Button>
                <Button size="sm" disabled={!canStart} onClick={() => void start()}>
                    {starting ? "Starting…" : "Start Chat"}
                </Button>
            </DialogFooter>
        </div>
    );
}

/** A project's or a task's name, with the branch a chat in it works on. */
function Place({ name, branch }: { name: string; branch: string | null }) {
    return (
        <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{name}</span>
            {branch !== null && (
                <span className="text-muted-foreground flex min-w-0 items-center gap-1 text-xs">
                    <PenIcon name="git-branch" className="h-3 w-3 shrink-0" />
                    <span className="truncate font-mono">{branch}</span>
                </span>
            )}
        </span>
    );
}
