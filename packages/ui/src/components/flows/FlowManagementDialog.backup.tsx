import { useState, useEffect, useCallback, useMemo } from "react";
import type { FlowDefinition, ActionDefinition } from "@taskflow/shared";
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
import { getPrimary } from "@/lib/connection-registry";
import { definitionBackend, useFlowStore } from "@/stores/flow-store";
import { useProjectStore } from "@/stores/project-store";
import { FlowEditor } from "./FlowEditor";
import { ActionEditor } from "./ActionEditor";

function FlowManagementDialog() {
    const open = useUIStore((s) => s.flowManagementOpen);
    const toggleFlowManagement = useUIStore((s) => s.toggleFlowManagement);

    const flows = useFlowStore((s) => s.flows);
    const actions = useFlowStore((s) => s.actions);
    const projects = useProjectStore((s) => s.projects);
    const activeProjectId = useUIStore((s) => s.activeProjectId);

    const [tab, setTab] = useState<"flows" | "actions">("flows");
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);
    // "all" = show everything, "global" = only global, otherwise a projectId
    const [projectFilter, setProjectFilter] = useState<string>(activeProjectId ?? "all");

    useEffect(() => {
        if (!open) return;
        // The app-level manager addresses primary; other machines' definitions
        // arrive with their bootstrap.
        const primary = getPrimary();
        if (!primary) return;
        const { fetchFlows, fetchActions } = useFlowStore.getState();
        void fetchFlows(primary);
        void fetchActions(primary);
    }, [open]);

    const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

    const filteredFlows = useMemo(() => {
        if (projectFilter === "all") return flows;
        if (projectFilter === "global") return flows.filter((f) => !f.projectId);
        return flows.filter((f) => f.projectId === projectFilter);
    }, [flows, projectFilter]);

    const filteredActions = useMemo(() => {
        if (projectFilter === "all") return actions;
        if (projectFilter === "global") return actions.filter((a) => !a.projectId);
        return actions.filter((a) => a.projectId === projectFilter);
    }, [actions, projectFilter]);

    const defaultProjectId =
        projectFilter !== "all" && projectFilter !== "global" ? projectFilter : undefined;

    const selectedFlow =
        tab === "flows" ? (filteredFlows.find((f) => f.id === selectedId) ?? null) : null;
    const selectedAction =
        tab === "actions" ? (filteredActions.find((s) => s.id === selectedId) ?? null) : null;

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
            if (!value) toggleFlowManagement();
        },
        [toggleFlowManagement],
    );

    const handleSaveFlow = useCallback(async (flow: FlowDefinition) => {
        const store = useFlowStore.getState();
        await store.saveFlow(definitionBackend(store.flows, flow.id), flow);
        setSelectedId(flow.id);
        setCreating(false);
    }, []);

    const handleSaveAction = useCallback(async (action: ActionDefinition) => {
        const store = useFlowStore.getState();
        await store.saveAction(definitionBackend(store.actions, action.id), action);
        setSelectedId(action.id);
        setCreating(false);
    }, []);

    const handleDeleteFlow = useCallback(async (flowId: string) => {
        const store = useFlowStore.getState();
        const flow = store.flows.find((f) => f.id === flowId);
        if (flow) await store.deleteFlow(flow);
        setSelectedId(null);
        setCreating(false);
    }, []);

    const handleDeleteAction = useCallback(async (actionId: string) => {
        const store = useFlowStore.getState();
        const action = store.actions.find((a) => a.id === actionId);
        if (action) await store.deleteAction(action);
        setSelectedId(null);
        setCreating(false);
    }, []);

    const switchTab = useCallback((newTab: "flows" | "actions") => {
        setTab(newTab);
        setSelectedId(null);
        setCreating(false);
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
            <DialogContent className="w-6xl max-w-[calc(100vw-2rem)] sm:max-w-[calc(100vw-2rem)]">
                <DialogHeader>
                    <DialogTitle>Flows & Actions</DialogTitle>
                </DialogHeader>

                <div className="flex h-[60vh] flex-1">
                    {/* Left column: navigation tabs */}
                    <nav className="border-border w-40 shrink-0 space-y-1 border-r py-2 pr-2">
                        <button
                            onClick={() => switchTab("flows")}
                            className={`flex w-full items-center rounded-md px-3 py-2 text-left text-sm transition-colors ${
                                tab === "flows"
                                    ? "bg-accent text-accent-foreground font-medium"
                                    : "text-muted-foreground hover:text-foreground hover:bg-accent/50"
                            }`}>
                            Flows
                        </button>
                        <button
                            onClick={() => switchTab("actions")}
                            className={`flex w-full items-center rounded-md px-3 py-2 text-left text-sm transition-colors ${
                                tab === "actions"
                                    ? "bg-accent text-accent-foreground font-medium"
                                    : "text-muted-foreground hover:text-foreground hover:bg-accent/50"
                            }`}>
                            Actions
                        </button>
                    </nav>

                    {/* Middle column: item list */}
                    <div className="border-border flex w-56 shrink-0 flex-col border-r">
                        <div className="border-border border-b p-2">
                            <Select
                                value={projectFilter}
                                onValueChange={(v) => {
                                    setProjectFilter(v);
                                    setSelectedId(null);
                                    setCreating(false);
                                }}>
                                <SelectTrigger className="h-7 text-xs">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All</SelectItem>
                                    <SelectItem value="global">Global</SelectItem>
                                    {projects.map((p) => (
                                        <SelectItem key={p.id} value={p.id}>
                                            {p.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
                            {tab === "flows" &&
                                filteredFlows.map((f) => (
                                    <button
                                        key={f.id}
                                        onClick={() => selectItem(f.id)}
                                        className={`w-full rounded-md px-3 py-2 text-left text-sm transition-colors ${
                                            selectedId === f.id
                                                ? "bg-accent text-accent-foreground"
                                                : "hover:bg-muted"
                                        }`}>
                                        <div className="font-medium">{f.name}</div>
                                        <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                                            <span>
                                                {f.actions.length} action
                                                {f.actions.length !== 1 ? "s" : ""}
                                            </span>
                                            {projectFilter === "all" && f.projectId && (
                                                <span className="bg-accent truncate rounded px-1">
                                                    {projectMap.get(f.projectId) ?? "Unknown"}
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                ))}
                            {tab === "flows" && filteredFlows.length === 0 && (
                                <div className="text-muted-foreground px-3 py-6 text-center text-xs">
                                    No flows yet
                                </div>
                            )}
                            {tab === "actions" &&
                                filteredActions.map((s) => (
                                    <button
                                        key={s.id}
                                        onClick={() => selectItem(s.id)}
                                        className={`w-full rounded-md px-3 py-2 text-left text-sm transition-colors ${
                                            selectedId === s.id
                                                ? "bg-accent text-accent-foreground"
                                                : "hover:bg-muted"
                                        }`}>
                                        <div className="font-medium">{s.name}</div>
                                        <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs">
                                            <span>{s.sessionType}</span>
                                            {projectFilter === "all" && s.projectId && (
                                                <span className="bg-accent truncate rounded px-1">
                                                    {projectMap.get(s.projectId) ?? "Unknown"}
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                ))}
                            {tab === "actions" && filteredActions.length === 0 && (
                                <div className="text-muted-foreground px-3 py-6 text-center text-xs">
                                    No actions yet
                                </div>
                            )}
                        </div>
                        <div className="flex items-center justify-end px-2">
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7"
                                onClick={startCreating}
                                title={tab === "flows" ? "New flow" : "New action"}>
                                <PenIcon name="plus" className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>

                    {/* Right column: editor */}
                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                        {tab === "flows" && (creating || selectedFlow) && (
                            <FlowEditor
                                key={
                                    creating
                                        ? `new-flow-${defaultProjectId ?? "global"}`
                                        : selectedFlow?.id
                                }
                                flow={creating ? null : selectedFlow}
                                backendId={
                                    creating ? getPrimary() : (selectedFlow?.backendId ?? null)
                                }
                                globalActions={actions}
                                defaultProjectId={defaultProjectId}
                                onSave={handleSaveFlow}
                                onCancel={clearSelection}
                                onDelete={
                                    selectedFlow
                                        ? () => void handleDeleteFlow(selectedFlow.id)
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
                                backendId={
                                    creating ? getPrimary() : (selectedAction?.backendId ?? null)
                                }
                                defaultProjectId={defaultProjectId}
                                onSave={handleSaveAction}
                                onCancel={clearSelection}
                                onDelete={
                                    selectedAction
                                        ? () => void handleDeleteAction(selectedAction.id)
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
                        {!creating && !selectedFlow && !selectedAction && (
                            <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
                                Select an item or click{" "}
                                <PenIcon name="plus" className="mx-1 inline h-4 w-4" /> to create
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export { FlowManagementDialog };
