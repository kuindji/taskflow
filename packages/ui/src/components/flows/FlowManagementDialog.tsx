import { useState, useEffect, useCallback, useMemo } from "react";
import type { FlowDefinition, ActionDefinition, BuiltinActionOverride } from "@taskflow/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useUIStore } from "@/stores/ui-store";
import { usePrimaryBackend } from "@/hooks/usePrimaryBackend";
import { useFlowStore } from "@/stores/flow-store";
import { useProjectStore } from "@/stores/project-store";
import { FlowEditor } from "./FlowEditor";
import { ActionEditor } from "./ActionEditor";
import { BuiltinActionEditor } from "./BuiltinActionEditor";
import { selectableProjects } from "@/lib/project-visibility";

function FlowManagementDialog() {
    const open = useUIStore((s) => s.flowManagementOpen);
    const toggleFlowManagement = useUIStore((s) => s.toggleFlowManagement);

    // An app-level manager: it shows and edits primary's definitions only.
    // Another machine's are changed by hard-switching to it.
    const primaryId = usePrimaryBackend();
    const allFlows = useFlowStore((s) => s.flows);
    const allActions = useFlowStore((s) => s.actions);
    const allProjects = useProjectStore((s) => s.projects);
    const flows = useMemo(
        () => allFlows.filter((flow) => flow.backendId === primaryId),
        [allFlows, primaryId],
    );
    const actions = useMemo(
        () => allActions.filter((action) => action.backendId === primaryId),
        [allActions, primaryId],
    );
    const allBuiltinActions = useFlowStore((s) => s.builtinActions);
    const builtinActions = useMemo(
        () => allBuiltinActions.filter((action) => action.backendId === primaryId),
        [allBuiltinActions, primaryId],
    );
    const projects = useMemo(
        () => allProjects.filter((project) => project.backendId === primaryId),
        [allProjects, primaryId],
    );
    const activeProjectId = useUIStore((s) => s.activeProjectId);

    const [tab, setTab] = useState<"flows" | "actions">("actions");
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    // "all" = user flows/actions, "global" = only global, "builtin" = built-in actions, otherwise a projectId
    const [projectFilter, setProjectFilter] = useState<string>(activeProjectId ?? "all");
    const isBuiltinFilter = projectFilter === "builtin";
    /** Why the last save or delete of a flow or an action failed. */
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open || !primaryId) return;
        const { fetchFlows, fetchActions, fetchBuiltinActions } = useFlowStore.getState();
        void fetchFlows(primaryId);
        void fetchActions(primaryId);
        void fetchBuiltinActions(primaryId);
    }, [open, primaryId]);

    const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
    const referencedProjectIds = useMemo(
        () => [
            ...flows.flatMap((flow) => (flow.projectId ? [flow.projectId] : [])),
            ...actions.flatMap((action) => (action.projectId ? [action.projectId] : [])),
        ],
        [actions, flows],
    );
    const projectOptions = useMemo(
        () => selectableProjects(projects, referencedProjectIds),
        [projects, referencedProjectIds],
    );

    useEffect(() => {
        if (projectFilter === "all" || projectFilter === "global" || projectFilter === "builtin")
            return;
        if (projectOptions.some((project) => project.id === projectFilter)) return;
        setProjectFilter("all");
    }, [projectFilter, projectOptions]);

    const filteredFlows = useMemo(() => {
        if (projectFilter === "builtin") return [];
        if (projectFilter === "all") return flows;
        if (projectFilter === "global") return flows.filter((f) => !f.projectId);
        return flows.filter((f) => f.projectId === projectFilter);
    }, [flows, projectFilter]);

    const filteredActions = useMemo(() => {
        if (projectFilter === "builtin") return [];
        if (projectFilter === "all") return actions;
        if (projectFilter === "global") return actions.filter((a) => !a.projectId);
        return actions.filter((a) => a.projectId === projectFilter);
    }, [actions, projectFilter]);

    const defaultProjectId =
        projectFilter !== "all" && projectFilter !== "global" && projectFilter !== "builtin"
            ? projectFilter
            : undefined;

    const selectedFlow =
        tab === "flows" ? (filteredFlows.find((f) => f.id === selectedId) ?? null) : null;
    const selectedAction =
        tab === "actions" ? (filteredActions.find((s) => s.id === selectedId) ?? null) : null;
    const selectedBuiltin =
        tab === "actions" && isBuiltinFilter
            ? (builtinActions.find((a) => a.id === selectedId) ?? null)
            : null;

    const referencingFlowsByActionId = useMemo(
        () =>
            new Map(
                actions.map((action) => [
                    action.id,
                    flows.filter((flow) =>
                        flow.actions.some(
                            (entry) => "actionId" in entry && entry.actionId === action.id,
                        ),
                    ),
                ]),
            ),
        [flows, actions],
    );

    const handleOpenChange = useCallback(
        (value: boolean) => {
            if (value) return;
            setError(null);
            toggleFlowManagement();
        },
        [toggleFlowManagement],
    );

    const select = useCallback((id: string | null, isNew = false) => {
        setSelectedId(id);
        setCreating(isNew);
        setError(null);
    }, []);

    /** Runs a save or a delete, then selects `nextId`; a failed one leaves the editor as it is. */
    const change = useCallback(
        async (nextId: string | null, run: () => Promise<void>) => {
            setError(null);
            try {
                await run();
                select(nextId);
            } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
            }
        },
        [select],
    );

    const handleSaveFlow = useCallback(
        (flow: FlowDefinition) =>
            void change(flow.id, async () => {
                if (!primaryId) throw new Error("Not connected to a backend");
                await useFlowStore.getState().saveFlow(primaryId, flow);
            }),
        [change, primaryId],
    );

    const handleSaveAction = useCallback(
        (action: ActionDefinition) =>
            void change(action.id, async () => {
                if (!primaryId) throw new Error("Not connected to a backend");
                await useFlowStore.getState().saveAction(primaryId, action);
            }),
        [change, primaryId],
    );

    const handleSaveBuiltin = useCallback(
        async (override: BuiltinActionOverride) => {
            if (!primaryId) throw new Error("Not connected to a backend");
            await useFlowStore.getState().saveBuiltinAction(primaryId, override);
        },
        [primaryId],
    );

    const handleResetBuiltin = useCallback(async () => {
        if (!primaryId || !selectedBuiltin) return;
        await useFlowStore.getState().resetBuiltinAction(primaryId, selectedBuiltin.id);
    }, [primaryId, selectedBuiltin]);

    const switchTab = useCallback(
        (newTab: "flows" | "actions") => {
            setTab(newTab);
            select(null);
        },
        [select],
    );

    const startCreating = useCallback(() => select(null, true), [select]);

    const clearSelection = useCallback(() => select(null), [select]);

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                compact
                className="bg-dialog-shell border-foreground/11 w-4xl max-w-[calc(100vw-2rem)] gap-0 rounded-xl p-1.5 sm:max-w-[calc(100vw-2rem)]"
                aria-describedby={undefined}>
                <DialogHeader className="px-2 py-2">
                    <DialogTitle className="text-[15px]">Actions and Flows</DialogTitle>
                </DialogHeader>

                <div className="flex h-[60vh] min-w-0 gap-1.5">
                    {/* Left sidebar nav */}
                    <nav className="bg-card w-[148px] shrink-0 rounded-[10px] p-1.5">
                        <button
                            onClick={() => switchTab("actions")}
                            className={`mb-px block w-full rounded-md px-3 py-[7px] text-left text-[13px] transition-colors ${
                                tab === "actions"
                                    ? "bg-muted text-foreground font-medium"
                                    : "text-muted-foreground hover:text-secondary-foreground hover:bg-muted/50"
                            }`}>
                            Actions
                        </button>
                        <button
                            onClick={() => switchTab("flows")}
                            className={`mb-px block w-full rounded-md px-3 py-[7px] text-left text-[13px] transition-colors ${
                                tab === "flows"
                                    ? "bg-muted text-foreground font-medium"
                                    : "text-muted-foreground hover:text-secondary-foreground hover:bg-muted/50"
                            }`}>
                            Flows
                        </button>
                    </nav>

                    {/* Middle list column */}
                    <div className="bg-card flex w-[196px] shrink-0 flex-col rounded-[10px]">
                        <div className="p-2">
                            <Select
                                value={projectFilter}
                                onValueChange={(v) => {
                                    setProjectFilter(v);
                                    select(null);
                                }}>
                                <SelectTrigger className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All</SelectItem>
                                    <SelectItem value="global">Global</SelectItem>
                                    <SelectItem value="builtin">Built-in</SelectItem>
                                    {projectOptions.map((p) => (
                                        <SelectItem key={p.id} value={p.id}>
                                            {p.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex-1 overflow-y-auto px-1.5 py-0.5">
                            {tab === "flows" &&
                                filteredFlows.map((f) => (
                                    <button
                                        key={f.id}
                                        onClick={() => select(f.id)}
                                        className={`mb-0.5 w-full rounded-md px-2.5 py-2 text-left text-[13px] transition-colors ${
                                            selectedId === f.id
                                                ? "bg-muted text-foreground font-medium"
                                                : "text-secondary-foreground hover:bg-muted/50"
                                        }`}>
                                        <div className="flex items-center gap-1.5">
                                            <span className="truncate font-medium">{f.name}</span>
                                            {f.loop && (
                                                <PenIcon
                                                    name="repeat"
                                                    aria-label="Loops"
                                                    className="text-muted-foreground h-3 w-3 shrink-0"
                                                />
                                            )}
                                        </div>
                                        <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                                            <span>
                                                {f.actions.length} action
                                                {f.actions.length !== 1 ? "s" : ""}
                                            </span>
                                            {projectFilter === "all" && f.projectId && (
                                                <span className="bg-muted truncate rounded px-1">
                                                    {projectMap.get(f.projectId) ?? "Unknown"}
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                ))}
                            {tab === "flows" && !isBuiltinFilter && filteredFlows.length === 0 && (
                                <div className="text-muted-foreground px-3 py-6 text-center text-xs">
                                    No flows yet
                                </div>
                            )}
                            {tab === "flows" && isBuiltinFilter && (
                                <div className="text-muted-foreground px-3 py-6 text-center text-xs">
                                    Built-in actions can&apos;t be used in flows
                                </div>
                            )}
                            {tab === "actions" &&
                                filteredActions.map((s) => (
                                    <button
                                        key={s.id}
                                        onClick={() => select(s.id)}
                                        className={`mb-0.5 w-full rounded-md px-2.5 py-2 text-left text-[13px] transition-colors ${
                                            selectedId === s.id
                                                ? "bg-muted text-foreground font-medium"
                                                : "text-secondary-foreground hover:bg-muted/50"
                                        }`}>
                                        <div className="font-medium">{s.name}</div>
                                        <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                                            <span>{s.sessionType}</span>
                                            {projectFilter === "all" && s.projectId && (
                                                <span className="bg-muted truncate rounded px-1">
                                                    {projectMap.get(s.projectId) ?? "Unknown"}
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                ))}
                            {tab === "actions" &&
                                !isBuiltinFilter &&
                                filteredActions.length === 0 && (
                                    <div className="text-muted-foreground px-3 py-6 text-center text-xs">
                                        No actions yet
                                    </div>
                                )}
                            {tab === "actions" &&
                                isBuiltinFilter &&
                                builtinActions.map((b) => (
                                    <button
                                        key={b.id}
                                        onClick={() => select(b.id)}
                                        className={`mb-0.5 w-full rounded-md px-2.5 py-2 text-left text-[13px] transition-colors ${
                                            selectedId === b.id
                                                ? "bg-muted text-foreground font-medium"
                                                : "text-secondary-foreground hover:bg-muted/50"
                                        }`}>
                                        <div className="font-medium">{b.name}</div>
                                        <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                                            <span>{b.sessionType ?? "Default agent"}</span>
                                            {b.isModified && (
                                                <span className="bg-muted rounded px-1">
                                                    Modified
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                ))}
                        </div>
                        {!isBuiltinFilter && (
                            <div className="flex justify-end p-1">
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={startCreating}
                                    title={tab === "flows" ? "New flow" : "New action"}>
                                    <PenIcon name="plus" className="h-4 w-4" />
                                </Button>
                            </div>
                        )}
                    </div>

                    {/* Right editor column */}
                    <div className="bg-background flex min-h-0 min-w-0 flex-1 flex-col rounded-[10px]">
                        {error && (
                            <p role="alert" className="text-destructive px-6 pt-4 text-sm">
                                {error}
                            </p>
                        )}
                        {tab === "flows" && (creating || selectedFlow) && (
                            <FlowEditor
                                key={
                                    creating
                                        ? `new-flow-${defaultProjectId ?? "global"}`
                                        : selectedFlow?.id
                                }
                                flow={creating ? null : selectedFlow}
                                backendId={primaryId}
                                globalActions={actions}
                                defaultProjectId={defaultProjectId}
                                onSave={handleSaveFlow}
                                onCancel={clearSelection}
                                onDelete={
                                    selectedFlow
                                        ? () =>
                                              void change(null, () =>
                                                  useFlowStore.getState().deleteFlow(selectedFlow),
                                              )
                                        : undefined
                                }
                            />
                        )}
                        {tab === "actions" && (creating || selectedAction) && (
                            <ActionEditor
                                key={
                                    creating
                                        ? `new-action-${defaultProjectId ?? "global"}`
                                        : selectedAction?.id
                                }
                                action={creating ? null : selectedAction}
                                backendId={primaryId}
                                defaultProjectId={defaultProjectId}
                                onSave={handleSaveAction}
                                onCancel={clearSelection}
                                onDelete={
                                    selectedAction
                                        ? () =>
                                              void change(null, () =>
                                                  useFlowStore
                                                      .getState()
                                                      .deleteAction(selectedAction),
                                              )
                                        : undefined
                                }
                                deleteDisabled={
                                    !!selectedAction &&
                                    (referencingFlowsByActionId.get(selectedAction.id)?.length ??
                                        0) > 0
                                }
                                deleteDisabledReason={
                                    selectedAction &&
                                    (referencingFlowsByActionId.get(selectedAction.id)?.length ??
                                        0) > 0
                                        ? `Used by ${
                                              referencingFlowsByActionId
                                                  .get(selectedAction.id)
                                                  ?.map((f) => f.name)
                                                  .join(", ") ?? ""
                                          }`
                                        : undefined
                                }
                            />
                        )}
                        {selectedBuiltin && (
                            <BuiltinActionEditor
                                key={`${selectedBuiltin.id}-${selectedBuiltin.updatedAt ?? "default"}`}
                                action={selectedBuiltin}
                                backendId={primaryId}
                                onSave={handleSaveBuiltin}
                                onReset={handleResetBuiltin}
                                onCancel={clearSelection}
                            />
                        )}
                        {!creating && !selectedFlow && !selectedAction && !selectedBuiltin && (
                            <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
                                {isBuiltinFilter ? (
                                    "Select a built-in action"
                                ) : (
                                    <>
                                        Select an item or click{" "}
                                        <PenIcon name="plus" className="mx-1 inline h-4 w-4" /> to
                                        create
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export { FlowManagementDialog };
