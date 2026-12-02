import { useState, useEffect, useCallback, useMemo } from "react";
import type { Schedule, ScheduleCreatePayload, ScheduleUpdatePayload } from "@taskflow/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useUIStore } from "@/stores/ui-store";
import { useScheduleStore } from "@/stores/schedule-store";
import { useConnectivity } from "@/hooks/useConnectivity";
import { useProjectStore } from "@/stores/project-store";
import { useFlowStore } from "@/stores/flow-store";
import type { Scoped } from "@/lib/backend-scope";
import { usePrimaryBackend } from "@/hooks/usePrimaryBackend";
import { ScheduleForm } from "./ScheduleForm";
import { cn } from "@/lib/utils";
import { selectableProjects } from "@/lib/project-visibility";
import {
    getElementMenuPosition,
    showNativeMenuAndRun,
    supportsNativeMenus,
} from "@/lib/native-menu";

function formatRelativeTime(dateStr: string | null): string {
    if (!dateStr) return "Never";
    const diff = Date.now() - new Date(dateStr).getTime();
    if (diff < 0) return "Just now";
    const seconds = Math.floor(diff / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
}

type ScheduleStatus = "running" | "error" | "idle";

function getScheduleStatus(schedule: Schedule): ScheduleStatus {
    if (schedule.runningSessionId) return "running";
    if (schedule.lastError) return "error";
    return "idle";
}

const statusColors: Record<ScheduleStatus, string> = {
    running: "bg-blue-500",
    error: "bg-red-500",
    idle: "bg-green-500",
};

function ScheduleManagementDialog() {
    const open = useUIStore((s) => s.scheduleManagementOpen);
    const toggleScheduleManagement = useUIStore((s) => s.toggleScheduleManagement);

    // An app-level view: it shows and edits primary's schedules only. Another
    // machine's are changed by hard-switching to it.
    const primaryId = usePrimaryBackend();
    const everySchedule = useScheduleStore((s) => s.schedules);
    const everyProject = useProjectStore((s) => s.projects);
    const everyAction = useFlowStore((s) => s.actions);
    const schedules = useMemo(
        () => everySchedule.filter((schedule) => schedule.backendId === primaryId),
        [everySchedule, primaryId],
    );
    const projects = useMemo(
        () => everyProject.filter((project) => project.backendId === primaryId),
        [everyProject, primaryId],
    );
    const allActions = useMemo(
        () => everyAction.filter((action) => action.backendId === primaryId),
        [everyAction, primaryId],
    );
    const activeProjectId = useUIStore((s) => s.activeProjectId);

    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    const [projectFilter, setProjectFilter] = useState<string>(activeProjectId ?? "all");
    const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
    const [triggerError, setTriggerError] = useState<string | null>(null);
    const nativeMenus = supportsNativeMenus();
    const online = useConnectivity();

    useEffect(() => {
        if (!open || !primaryId) return;
        void useScheduleStore.getState().fetchSchedules(primaryId);
        void useFlowStore.getState().fetchActions(primaryId);
    }, [open, primaryId]);

    const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
    const projectOptions = useMemo(
        () =>
            selectableProjects(
                projects,
                schedules.map((schedule) => schedule.projectId),
            ),
        [projects, schedules],
    );

    useEffect(() => {
        if (projectFilter === "all") return;
        if (projectOptions.some((project) => project.id === projectFilter)) return;
        setProjectFilter("all");
    }, [projectFilter, projectOptions]);
    const actionMap = useMemo(() => new Map(allActions.map((a) => [a.id, a])), [allActions]);

    const filteredSchedules = useMemo(() => {
        if (projectFilter === "all") return schedules;
        return schedules.filter((s) => s.projectId === projectFilter);
    }, [schedules, projectFilter]);

    const defaultProjectId = projectFilter !== "all" ? projectFilter : undefined;

    const selectedSchedule = filteredSchedules.find((s) => s.id === selectedId) ?? null;

    const handleOpenChange = useCallback(
        (value: boolean) => {
            if (!value) toggleScheduleManagement();
        },
        [toggleScheduleManagement],
    );

    const handleSave = useCallback(
        async (payload: ScheduleCreatePayload | ScheduleUpdatePayload) => {
            const store = useScheduleStore.getState();
            if ("id" in payload) {
                const { id, ...changes } = payload;
                const schedule = store.schedules.find((sc) => sc.id === id);
                if (!schedule) throw new Error("Schedule not found");
                const updated = await store.updateSchedule(schedule, changes);
                setSelectedId(updated.id);
            } else {
                // A schedule runs on its project's machine.
                const project = useProjectStore
                    .getState()
                    .projects.find((p) => p.id === payload.projectId);
                if (!project) throw new Error("Unknown project");
                const created = await store.createSchedule(project.backendId, payload);
                setSelectedId(created.id);
            }
            setCreating(false);
        },
        [],
    );

    const handleDelete = useCallback(async (id: string) => {
        const store = useScheduleStore.getState();
        const schedule = store.schedules.find((sc) => sc.id === id);
        if (schedule) await store.deleteSchedule(schedule);
        setSelectedId(null);
        setCreating(false);
    }, []);

    const handleToggleEnabled = useCallback(async (schedule: Scoped<Schedule>) => {
        await useScheduleStore.getState().updateSchedule(schedule, {
            enabled: !schedule.enabled,
        });
    }, []);

    const handleTrigger = useCallback(async (id: string) => {
        const store = useScheduleStore.getState();
        const schedule = store.schedules.find((sc) => sc.id === id);
        if (!schedule) return;
        setTriggerError(null);
        try {
            await store.triggerSchedule(schedule);
        } catch (err) {
            const name = schedule.name || schedule.prompt.slice(0, 40);
            const reason = err instanceof Error ? err.message : String(err);
            setTriggerError(`Run now failed for "${name}": ${reason}`);
        }
    }, []);

    const startCreating = useCallback(() => {
        setSelectedId(null);
        setCreating(true);
    }, []);

    const selectItem = useCallback((id: string) => {
        setSelectedId(id);
        setCreating(false);
    }, []);

    const clearSelection = useCallback(() => {
        setCreating(false);
        setSelectedId(null);
    }, []);

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                className="bg-dialog-shell border-border w-4xl max-w-[calc(100vw-2rem)] gap-0 rounded-xl p-1.5 sm:max-w-[calc(100vw-2rem)]"
                aria-describedby={undefined}>
                <DialogHeader className="px-2 py-2">
                    <DialogTitle className="text-[15px]">Schedules</DialogTitle>
                </DialogHeader>

                {triggerError && (
                    <div
                        role="alert"
                        className="mx-2 mb-1.5 flex items-start justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                        <span>{triggerError}</span>
                        <button
                            className="shrink-0 hover:text-red-300"
                            title="Dismiss"
                            onClick={() => setTriggerError(null)}>
                            <PenIcon name="close" className="h-3.5 w-3.5" />
                        </button>
                    </div>
                )}

                <div className="flex h-[60vh] gap-1.5">
                    {/* Left list column */}
                    <div className="bg-card flex w-[260px] shrink-0 flex-col rounded-[10px]">
                        <div className="p-2">
                            <Select
                                value={projectFilter}
                                onValueChange={(v) => {
                                    setProjectFilter(v);
                                    setSelectedId(null);
                                    setCreating(false);
                                }}>
                                <SelectTrigger className="h-7 w-full text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All Projects</SelectItem>
                                    {projectOptions.map((p) => (
                                        <SelectItem key={p.id} value={p.id}>
                                            {p.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="flex-1 overflow-y-auto px-1.5 py-0.5">
                            {filteredSchedules.map((s) => {
                                const status = getScheduleStatus(s);
                                return (
                                    <button
                                        key={s.id}
                                        onClick={() => selectItem(s.id)}
                                        className={cn(
                                            `mb-0.5 w-full rounded-md px-2.5 py-2 text-left text-[13px] transition-colors`,
                                            selectedId === s.id
                                                ? "bg-muted text-foreground font-medium"
                                                : "text-secondary-foreground hover:bg-muted/50",
                                        )}>
                                        <div className="flex items-center gap-2">
                                            <span
                                                className={`h-2 w-2 shrink-0 rounded-full ${statusColors[status]}`}
                                                title={status}
                                            />
                                            <span className="truncate font-medium">
                                                {s.name || s.prompt.slice(0, 40)}
                                            </span>
                                        </div>
                                        <div className="text-muted-foreground mt-1 flex items-center gap-1.5 text-[11px]">
                                            <span className="truncate">{s.expression}</span>
                                            <span>&middot;</span>
                                            <span className="shrink-0">
                                                {formatRelativeTime(s.lastRunAt)}
                                            </span>
                                        </div>
                                        {s.actionId && (
                                            <div className="text-muted-foreground mt-0.5 text-[11px]">
                                                <span className="bg-muted truncate rounded px-1">
                                                    {actionMap.get(s.actionId)?.name ??
                                                        "Unknown action"}
                                                </span>
                                            </div>
                                        )}
                                        {projectFilter === "all" && (
                                            <div className="text-muted-foreground mt-0.5 text-[11px]">
                                                <span className="bg-muted truncate rounded px-1">
                                                    {projectMap.get(s.projectId) ?? "Unknown"}
                                                </span>
                                            </div>
                                        )}
                                        <div
                                            className="mt-1.5 flex items-center gap-1.5"
                                            onClick={(e) => e.stopPropagation()}>
                                            <Switch
                                                checked={s.enabled}
                                                onCheckedChange={() => void handleToggleEnabled(s)}
                                                className="scale-75"
                                            />
                                            {nativeMenus ? (
                                                <button
                                                    className="text-muted-foreground hover:text-foreground rounded p-0.5"
                                                    title="Actions"
                                                    onClick={(e) =>
                                                        void showNativeMenuAndRun(
                                                            [
                                                                {
                                                                    id: "run-now",
                                                                    label: online
                                                                        ? "Run now"
                                                                        : "Run now (offline)",
                                                                    enabled: online,
                                                                },
                                                                {
                                                                    id: "delete",
                                                                    label: "Delete",
                                                                },
                                                            ],
                                                            {
                                                                "run-now": () =>
                                                                    void handleTrigger(s.id),
                                                                delete: () =>
                                                                    setPendingDeleteId(s.id),
                                                            },
                                                            getElementMenuPosition(
                                                                e.currentTarget,
                                                                "start",
                                                            ),
                                                        )
                                                    }>
                                                    <PenIcon name="more" className="h-3.5 w-3.5" />
                                                </button>
                                            ) : (
                                                <DropdownMenu>
                                                    <DropdownMenuTrigger asChild>
                                                        <button
                                                            className="text-muted-foreground hover:text-foreground rounded p-0.5"
                                                            title="Actions">
                                                            <PenIcon
                                                                name="more"
                                                                className="h-3.5 w-3.5"
                                                            />
                                                        </button>
                                                    </DropdownMenuTrigger>
                                                    <DropdownMenuContent align="start">
                                                        <DropdownMenuItem
                                                            disabled={!online}
                                                            onClick={() =>
                                                                online && void handleTrigger(s.id)
                                                            }>
                                                            <PenIcon
                                                                name="play"
                                                                className="mr-2 h-3.5 w-3.5"
                                                            />
                                                            {online
                                                                ? "Run now"
                                                                : "Run now (offline)"}
                                                        </DropdownMenuItem>
                                                        <DropdownMenuItem
                                                            className="text-destructive"
                                                            onClick={() =>
                                                                setPendingDeleteId(s.id)
                                                            }>
                                                            Delete
                                                        </DropdownMenuItem>
                                                    </DropdownMenuContent>
                                                </DropdownMenu>
                                            )}
                                        </div>
                                    </button>
                                );
                            })}
                            {filteredSchedules.length === 0 && (
                                <div className="text-muted-foreground px-3 py-6 text-center text-xs">
                                    No schedules yet
                                </div>
                            )}
                        </div>

                        <div className="flex justify-end p-1">
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={startCreating}
                                title="New schedule">
                                <PenIcon name="plus" className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>

                    {/* Right form column */}
                    <div className="bg-background flex min-h-0 min-w-0 flex-1 flex-col rounded-[10px]">
                        {creating || selectedSchedule ? (
                            <ScheduleForm
                                key={
                                    creating
                                        ? `new-schedule-${defaultProjectId ?? "none"}`
                                        : selectedSchedule?.id
                                }
                                schedule={creating ? null : selectedSchedule}
                                projects={projects}
                                actions={allActions}
                                defaultProjectId={defaultProjectId}
                                onSave={handleSave}
                                onCancel={clearSelection}
                                onDelete={
                                    selectedSchedule
                                        ? () => void handleDelete(selectedSchedule.id)
                                        : undefined
                                }
                            />
                        ) : (
                            <div className="text-muted-foreground flex h-full flex-col items-center justify-center gap-2 text-sm">
                                <PenIcon name="date-time" className="h-8 w-8 opacity-40" />
                                <span>
                                    Select a schedule or click{" "}
                                    <PenIcon name="plus" className="mx-0.5 inline h-4 w-4" /> to
                                    create
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
            <ConfirmDeleteDialog
                open={pendingDeleteId !== null}
                onOpenChange={(open) => {
                    if (!open) setPendingDeleteId(null);
                }}
                onConfirm={() => {
                    if (pendingDeleteId) {
                        void handleDelete(pendingDeleteId);
                        setPendingDeleteId(null);
                    }
                }}
                title="Delete this schedule?"
            />
        </Dialog>
    );
}

export { ScheduleManagementDialog };
