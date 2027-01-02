import { useState, useCallback, useMemo } from "react";
import type {
    Schedule,
    ScheduleCreatePayload,
    ScheduleUpdatePayload,
    ScheduleSessionType,
    Project,
    AgentLaunchOptions,
    ActionDefinition,
} from "@taskflow/shared";
import {
    AGENT_DISPLAY_NAMES,
    ALL_AGENT_TYPES,
    SESSION_MODE_LABELS,
    supportsSdkMode,
} from "@taskflow/shared";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { ConfirmDeleteDialog } from "@/components/ui/confirm-delete-dialog";
import { Label } from "@/components/ui/label";
import { ExpandableTextarea } from "@/components/ui/expandable-textarea";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { AgentOptionsPanel } from "@/components/workspace/AgentOptionsPanel";
import { SessionModeSelect } from "@/components/workspace/SessionModeSelect";
import { launchDefaultLabel } from "@/components/shared/launch-defaults";
import { useSettingsStore } from "@/stores/settings-store";
import type { Scoped } from "@/lib/backend-scope";
import {
    computeNextRunPreview,
    normalizeTimeout,
    scheduleActionOptions,
    serializeScheduleState,
} from "./schedule-helpers";
import { selectableProjectId, selectableProjects } from "@/lib/project-visibility";
import { editedMode, savableMode } from "@/lib/saved-mode";

interface ScheduleFormProps {
    schedule: Schedule | null;
    projects: Scoped<Project>[];
    actions: Scoped<ActionDefinition>[];
    defaultProjectId?: string;
    onSave: (payload: ScheduleCreatePayload | ScheduleUpdatePayload) => Promise<void>;
    onCancel: () => void;
    onDelete?: () => void;
}

function ScheduleForm({
    schedule,
    projects,
    actions,
    defaultProjectId,
    onSave,
    onCancel,
    onDelete,
}: ScheduleFormProps) {
    const isEditing = schedule !== null;
    const [saving, setSaving] = useState(false);
    const projectOptions = useMemo(
        () => selectableProjects(projects, schedule?.projectId ? [schedule.projectId] : []),
        [projects, schedule],
    );
    const initialProjectId =
        schedule?.projectId ?? selectableProjectId(projects, defaultProjectId) ?? "";

    const [projectId, setProjectId] = useState<string>(initialProjectId);
    const [pickedActionId, setActionId] = useState<string>(schedule?.actionId ?? "");
    const [name, setName] = useState(schedule?.name ?? "");
    const [prompt, setPrompt] = useState(schedule?.prompt ?? "");
    const [conditionScript, setConditionScript] = useState(schedule?.conditionScript ?? "");
    const [expressionType, setExpressionType] = useState<"cron" | "rate">(
        schedule?.expressionType ?? "rate",
    );
    const [expression, setExpression] = useState(schedule?.expression ?? "rate(30 minutes)");
    const [agentType, setAgentType] = useState<ScheduleSessionType | "">(schedule?.agentType ?? "");
    const [agentOptions, setAgentOptions] = useState<AgentLaunchOptions | undefined>(
        schedule?.agentOptions,
    );
    const [sessionMode, setSessionMode] = useState(editedMode(schedule));
    const [timeout, setTimeout] = useState(String(schedule?.timeout ?? 30));
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [resetCounter, setResetCounter] = useState(0);

    // A schedule runs on its project's machine, so only that machine's actions apply.
    const projectBackendId = projects.find((p) => p.id === projectId)?.backendId;
    // A schedule without a type runs that machine's Settings default agent.
    const defaultAgent = useSettingsStore(
        (s) =>
            (projectBackendId ? s.byBackend[projectBackendId] : s.settings)?.general.defaultAgent,
    );
    const savedActionId = schedule?.actionId;
    const availableActions = useMemo(
        () => scheduleActionOptions(actions, projectId, projectBackendId, savedActionId),
        [actions, projectId, projectBackendId, savedActionId],
    );
    // Derived, not cleared: the list is empty until projects and actions
    // load, and clearing then would drop the schedule's saved action.
    const selectedAction = useMemo(
        () => (pickedActionId ? availableActions.find((a) => a.id === pickedActionId) : undefined),
        [pickedActionId, availableActions],
    );
    const actionId = selectedAction?.id ?? "";

    const useAction = !!selectedAction;
    const selectedActionMode = selectedAction && editedMode(selectedAction);

    const handleAgentTypeChange = useCallback((value: string) => {
        const next = value === "__default__" ? "" : (value as ScheduleSessionType);
        setAgentType(next);
        setAgentOptions((current) => {
            if (!next || next === "shell") return undefined;
            return current?.type === next ? current : undefined;
        });
    }, []);

    const handleAgentOptionsChange = useCallback((options: AgentLaunchOptions) => {
        setAgentOptions(options);
    }, []);

    const handleResetAgentOptions = useCallback(() => {
        setAgentOptions(undefined);
        setSessionMode("default");
        setResetCounter((c) => c + 1);
    }, []);

    const nextRunPreview = useMemo(
        () => computeNextRunPreview(expression, expressionType),
        [expression, expressionType],
    );
    const initialSnapshot = useMemo(
        () =>
            serializeScheduleState({
                projectId: initialProjectId,
                name: schedule?.name,
                actionId: schedule?.actionId,
                prompt: schedule?.prompt,
                conditionScript: schedule?.conditionScript,
                expression: schedule?.expression ?? "rate(30 minutes)",
                expressionType: schedule?.expressionType ?? "rate",
                agentType: schedule?.agentType ?? "",
                agentOptions: schedule?.agentOptions,
                sessionMode: editedMode(schedule),
                timeout: schedule?.timeout ?? 30,
                useAction: Boolean(schedule?.actionId),
            }),
        [initialProjectId, schedule],
    );
    const currentSnapshot = useMemo(
        () =>
            serializeScheduleState({
                projectId,
                name,
                actionId,
                prompt,
                conditionScript,
                expression,
                expressionType,
                agentType,
                agentOptions,
                sessionMode,
                timeout,
                useAction,
            }),
        [
            actionId,
            agentOptions,
            agentType,
            expression,
            expressionType,
            name,
            projectId,
            prompt,
            conditionScript,
            sessionMode,
            timeout,
            useAction,
        ],
    );
    const hasChanges = initialSnapshot !== currentSnapshot;

    const canSave =
        (useAction || prompt.trim().length > 0) &&
        expression.trim().length > 0 &&
        projectId.length > 0;

    const [saveError, setSaveError] = useState<string | null>(null);

    const handleSave = useCallback(async () => {
        if (!canSave || saving || !hasChanges) return;

        const effectiveTimeout = normalizeTimeout(timeout);

        setSaving(true);
        setSaveError(null);
        try {
            if (isEditing) {
                const payload: ScheduleUpdatePayload = {
                    id: schedule.id,
                    projectId,
                    name: name || undefined,
                    actionId: actionId || null,
                    prompt: useAction ? undefined : prompt,
                    conditionScript: conditionScript.trim() ? conditionScript : null,
                    expression,
                    expressionType,
                    agentType: useAction ? null : agentType || null,
                    agentOptions: useAction ? null : agentType ? agentOptions : null,
                    sessionMode: useAction ? null : (savableMode(agentType, sessionMode) ?? null),
                    timeout: effectiveTimeout,
                };
                await onSave(payload);
                setActionId(actionId);
            } else {
                const payload: ScheduleCreatePayload = {
                    projectId,
                    name: name || undefined,
                    actionId: actionId || undefined,
                    prompt: useAction ? undefined : prompt,
                    conditionScript: conditionScript.trim() ? conditionScript : undefined,
                    expression,
                    expressionType,
                    agentType: useAction ? undefined : agentType || undefined,
                    agentOptions: useAction ? undefined : agentType ? agentOptions : undefined,
                    sessionMode: useAction ? undefined : savableMode(agentType, sessionMode),
                    timeout: effectiveTimeout,
                };
                await onSave(payload);
            }
        } catch (err) {
            setSaveError(err instanceof Error ? err.message : "Failed to save schedule");
        } finally {
            setSaving(false);
        }
    }, [
        canSave,
        hasChanges,
        saving,
        isEditing,
        schedule,
        name,
        actionId,
        useAction,
        prompt,
        conditionScript,
        expression,
        expressionType,
        agentType,
        agentOptions,
        sessionMode,
        timeout,
        projectId,
        onSave,
    ]);

    return (
        <div className="flex h-full flex-col">
            <div className="border-border flex items-center justify-between border-b px-4 py-2">
                <h3 className="text-sm font-medium">
                    {isEditing ? "Edit Schedule" : "New Schedule"}
                </h3>
                <div className="flex items-center gap-1.5">
                    {onDelete && (
                        <>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
                                onClick={() => setConfirmDelete(true)}
                                title="Delete schedule">
                                <PenIcon name="delete" className="h-3.5 w-3.5" />
                            </Button>
                            <ConfirmDeleteDialog
                                open={confirmDelete}
                                onOpenChange={setConfirmDelete}
                                onConfirm={onDelete}
                                title="Delete this schedule?"
                            />
                        </>
                    )}
                </div>
            </div>

            {schedule?.lastError && (
                <div className="mx-4 mt-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                    {schedule.lastError}
                </div>
            )}

            <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {/* Project selector */}
                <div className="space-y-1.5">
                    <Label htmlFor="schedule-project">Project</Label>
                    <Select value={projectId} onValueChange={setProjectId}>
                        <SelectTrigger id="schedule-project">
                            <SelectValue placeholder="Select project" />
                        </SelectTrigger>
                        <SelectContent>
                            {projectOptions.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                    {p.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>

                {/* Action selector */}
                {availableActions.length > 0 && (
                    <div className="space-y-1.5">
                        <Label>Action</Label>
                        <Select
                            value={actionId || "__none__"}
                            onValueChange={(v) => setActionId(v === "__none__" ? "" : v)}>
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="__none__">None (custom prompt)</SelectItem>
                                {availableActions.map((a) => (
                                    <SelectItem key={a.id} value={a.id}>
                                        {a.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                )}

                {/* Action summary when action is selected */}
                {useAction && selectedAction && (
                    <div className="border-border bg-muted/30 rounded-md border p-3">
                        <p className="text-muted-foreground text-[11px] tracking-wide uppercase">
                            Action: {selectedAction.name}
                        </p>
                        <p className="text-muted-foreground mt-1 text-xs">
                            Agent: {selectedAction.sessionType}
                        </p>
                        {selectedActionMode && supportsSdkMode(selectedAction.sessionType) && (
                            <p className="text-muted-foreground mt-1 text-xs">
                                Mode:{" "}
                                {selectedActionMode === "default"
                                    ? "Default"
                                    : SESSION_MODE_LABELS[selectedActionMode]}
                            </p>
                        )}
                        <p className="text-muted-foreground mt-1 line-clamp-3 text-xs">
                            {selectedAction.prompt}
                        </p>
                    </div>
                )}

                {/* Session type — hidden when action selected */}
                {!useAction && (
                    <div className="space-y-1.5">
                        <Label>Type</Label>
                        <Select
                            value={agentType || "__default__"}
                            onValueChange={handleAgentTypeChange}>
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="__default__">
                                    {launchDefaultLabel(
                                        "Taskflow",
                                        defaultAgent && AGENT_DISPLAY_NAMES[defaultAgent],
                                    )}
                                </SelectItem>
                                {ALL_AGENT_TYPES.map((t) => (
                                    <SelectItem key={t} value={t}>
                                        {AGENT_DISPLAY_NAMES[t]}
                                    </SelectItem>
                                ))}
                                <SelectItem value="shell">Shell</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                )}

                {/* Name — hidden when action selected */}
                {!useAction && (
                    <div className="space-y-1.5">
                        <Label>Name (optional)</Label>
                        <Input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="Auto-generated from prompt"
                        />
                    </div>
                )}

                {/* Prompt — hidden when action selected */}
                {!useAction && (
                    <div className="space-y-1.5">
                        <Label>{agentType === "shell" ? "Command" : "Prompt"}</Label>
                        <ExpandableTextarea
                            className="min-h-[80px]"
                            dialogTitle={
                                agentType === "shell" ? "Shell Command" : "Schedule Prompt"
                            }
                            value={prompt}
                            onChange={(e) => setPrompt(e.target.value)}
                            placeholder={
                                agentType === "shell"
                                    ? "Shell command to run"
                                    : "What should the agent do?"
                            }
                        />
                    </div>
                )}

                <div className="space-y-1.5">
                    <Label htmlFor="schedule-condition">Condition script (optional)</Label>
                    <ExpandableTextarea
                        showInfoButton={false}
                        id="schedule-condition"
                        className="min-h-[80px] font-mono"
                        dialogTitle="Schedule condition script"
                        value={conditionScript}
                        onChange={(e) => setConditionScript(e.target.value)}
                        placeholder="./scripts/should-run.sh"
                    />
                    <p className="text-muted-foreground text-[11px]">
                        Runs in the project folder on its machine before each run, including Run
                        now. Exit 0 to run, 1 to skip. Other exits or a 30-second timeout report an
                        error. Leave empty to always run.
                    </p>
                </div>

                {/* Schedule expression */}
                <div className="space-y-1.5">
                    <Label>Schedule</Label>
                    <div className="flex items-center gap-2">
                        <Select
                            value={expressionType}
                            onValueChange={(v) => setExpressionType(v as "cron" | "rate")}>
                            <SelectTrigger className="w-24">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="rate">Rate</SelectItem>
                                <SelectItem value="cron">Cron</SelectItem>
                            </SelectContent>
                        </Select>
                        <Input
                            className="flex-1"
                            value={expression}
                            onChange={(e) => setExpression(e.target.value)}
                            placeholder={
                                expressionType === "rate" ? "rate(30 minutes)" : "0 */6 * * *"
                            }
                        />
                    </div>
                    {nextRunPreview && (
                        <p className="text-muted-foreground text-[11px]">
                            Next run: {nextRunPreview}
                        </p>
                    )}
                </div>

                {/* Agent options — hidden when action selected or shell */}
                {!useAction && agentType && agentType !== "shell" && (
                    <div className="border-border rounded-md border p-3">
                        <AgentOptionsPanel
                            key={`${schedule?.id ?? "new"}-${agentType}-${resetCounter}`}
                            backendId={projectBackendId}
                            projectId={projectId}
                            agentType={agentType}
                            value={agentOptions}
                            emitOnMount
                            onChange={handleAgentOptionsChange}
                            onReset={handleResetAgentOptions}
                            savedSessionMode={{ value: sessionMode, onChange: setSessionMode }}
                        />
                    </div>
                )}
                {!useAction && !agentType && (
                    <div className="border-border rounded-md border p-3">
                        <SessionModeSelect
                            backendId={projectBackendId}
                            value={sessionMode}
                            onChange={setSessionMode}
                        />
                    </div>
                )}

                {/* Timeout */}
                <div className="space-y-1.5">
                    <Label>Timeout (minutes)</Label>
                    <Input
                        className="block w-24"
                        type="number"
                        min={1}
                        value={timeout}
                        onChange={(e) => setTimeout(e.target.value)}
                    />
                </div>
            </div>

            {/* Footer */}
            {saveError && (
                <div
                    role="alert"
                    className="text-destructive border-border border-t px-4 py-1.5 text-xs">
                    {saveError}
                </div>
            )}
            <div className="border-border flex justify-end gap-2 border-t px-4 py-2">
                <Button variant="secondary" size="sm" onClick={onCancel}>
                    Cancel
                </Button>
                <Button
                    size="sm"
                    disabled={!canSave || saving || !hasChanges}
                    onClick={() => void handleSave()}>
                    {saving
                        ? isEditing
                            ? "Saving..."
                            : "Creating..."
                        : isEditing
                          ? "Save"
                          : "Create"}
                </Button>
            </div>
        </div>
    );
}

export { ScheduleForm };
