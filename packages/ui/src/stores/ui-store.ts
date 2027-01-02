import { create } from "zustand";
import type { SessionDropTarget } from "@/lib/session-drop";

const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 350;
const FILE_EXPLORER_MIN = 150;
const FILE_EXPLORER_MAX = 500;
const TASK_INFO_MIN = 150;
const TASK_INFO_MAX = 500;
const FLOW_PANEL_MIN = 150;
const FLOW_PANEL_MAX = 400;
const WIKI_RAIL_MIN = 160;
const WIKI_RAIL_MAX = 400;

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

export function updateCollapsedProjectIds(
    current: string[],
    projectId: string,
    collapsed: boolean,
): string[] {
    if (collapsed) {
        if (current.includes(projectId)) return current;
        return [...current, projectId];
    }

    return current.filter((id) => id !== projectId);
}

type PanelId = "sidebar" | "fileexplorer" | "workspace" | "taskinfo";
export type { PanelId };

/** What the sidebar lists. */
type SidebarView = "projects" | "chats";
export type { SidebarView };

const SIDEBAR_VIEW_KEY = "taskflow.sidebarView";

/** The view this device last chose. */
function storedSidebarView(): SidebarView {
    try {
        return localStorage.getItem(SIDEBAR_VIEW_KEY) === "chats" ? "chats" : "projects";
    } catch {
        return "projects";
    }
}

type PaneId = "left" | "right";
export type { PaneId };

interface WorkspaceSplit {
    open: boolean;
    ratio: number;
    activePane: PaneId;
}

/** Static ordering used by cycleFocus to determine panel cycle direction. */
const PANEL_ORDER: readonly PanelId[] = ["sidebar", "fileexplorer", "workspace", "taskinfo"];

function getOrderedPanels(registered: Set<PanelId>): PanelId[] {
    return PANEL_ORDER.filter((id) => registered.has(id));
}

export { getOrderedPanels };

/** Records a detach dropped. Project and task ids are UUIDs, unique across machines. */
interface DroppedRecords {
    projectIds: ReadonlySet<string>;
    taskIds: ReadonlySet<string>;
}

interface UIStore {
    activeProjectId: string | null;
    masterWorkspaceActive: boolean;
    /** The sidebar card a dragged session tab would move to on drop. */
    sessionDropTarget: SessionDropTarget | null;
    fileExplorerOpen: boolean;
    searchPanelOpen: boolean;
    wikiPanelOpen: boolean;
    chatsPanelOpen: boolean;
    /** Info and Branches share a slot too: opening one closes the other. */
    taskInfoOpen: boolean;
    branchesPanelOpen: boolean;
    settingsOpen: boolean;
    flowPanelOpen: boolean;
    flowManagementOpen: boolean;
    scheduleManagementOpen: boolean;
    broadcastOpen: boolean;
    appearanceOpen: boolean;
    shortcutsDialogOpen: boolean;
    agentOperationsHelpOpen: boolean;
    commandPaletteOpen: boolean;
    focusedPanel: PanelId;
    navigationMode: boolean;
    cmdHeld: boolean;
    registeredPanels: Set<PanelId>;
    sidebarFocusedItem: { type: "project" | "task"; id: string } | null;
    sidebarView: SidebarView;
    sidebarWidth: number;
    fileExplorerWidth: number;
    taskInfoWidth: number;
    flowPanelWidth: number;
    panelGap: number;
    collapsedProjectIds: string[];
    splitByWorkspace: Record<string, WorkspaceSplit>;
    toggleFileExplorer(): void;
    toggleSearchPanel(): void;
    toggleWikiPanel(): void;
    toggleChatsPanel(): void;
    toggleTaskInfo(): void;
    toggleBranchesPanel(): void;
    openSettings(): void;
    toggleSettings(): void;
    toggleFlowManagement(): void;
    toggleScheduleManagement(): void;
    setBroadcastOpen(open: boolean): void;
    setAppearanceOpen(open: boolean): void;
    toggleAppearance(): void;
    openShortcutsDialog(): void;
    setShortcutsDialogOpen(open: boolean): void;
    toggleShortcutsDialog(): void;
    openAgentOperationsHelp(): void;
    setAgentOperationsHelpOpen(open: boolean): void;
    setCommandPaletteOpen(open: boolean): void;
    toggleCommandPalette(): void;
    setFocusedPanel(panel: PanelId): void;
    setNavigationMode(active: boolean): void;
    setCmdHeld(held: boolean): void;
    registerPanel(id: PanelId): void;
    unregisterPanel(id: PanelId): void;
    setSidebarFocusedItem(item: { type: "project" | "task"; id: string } | null): void;
    setFlowPanelOpen(open: boolean): void;
    setMasterWorkspaceActive(active: boolean): void;
    setSessionDropTarget(target: SessionDropTarget | null): void;
    setActiveProject(id: string | null): void;
    setSidebarView(view: SidebarView): void;
    setSidebarWidth(width: number): void;
    setFileExplorerWidth(width: number): void;
    setTaskInfoWidth(width: number): void;
    setFlowPanelWidth(width: number): void;
    setPanelGap(gap: number): void;
    setProjectCollapsed(projectId: string, collapsed: boolean): void;
    wikiRailOpen: boolean;
    wikiRailWidth: number;
    toggleWikiRail(): void;
    setWikiRailWidth(width: number): void;
    hydrateLayout(panels: {
        sidebarWidth?: number;
        fileExplorerWidth?: number;
        taskInfoWidth?: number;
        flowPanelWidth?: number;
        collapsedProjectIds?: string[];
        wikiRailOpen?: boolean;
        wikiRailWidth?: number;
    }): void;
    toggleSplit(workspaceKey: string): void;
    setSplitRatio(workspaceKey: string, ratio: number): void;
    setActivePane(workspaceKey: string, pane: PaneId): void;
    getSplit(workspaceKey: string): WorkspaceSplit | undefined;
    /** Forget every reference to records a detached machine held. */
    forgetRecords(dropped: DroppedRecords): void;
}

/** The panels that share the slot beside the sidebar: one is open at a time. */
const SIDE_PANELS_CLOSED = {
    fileExplorerOpen: false,
    searchPanelOpen: false,
    wikiPanelOpen: false,
    chatsPanelOpen: false,
};
type SidePanels = typeof SIDE_PANELS_CLOSED;

function toggledSidePanel(open: SidePanels, panel: keyof SidePanels): SidePanels {
    return { ...SIDE_PANELS_CLOSED, [panel]: !open[panel] };
}

export const useUIStore = create<UIStore>((set, get) => ({
    activeProjectId: null,
    masterWorkspaceActive: false,
    sessionDropTarget: null,
    fileExplorerOpen: false,
    searchPanelOpen: false,
    wikiPanelOpen: false,
    chatsPanelOpen: false,
    wikiRailOpen: true,
    wikiRailWidth: 220,
    taskInfoOpen: false,
    branchesPanelOpen: false,
    settingsOpen: false,
    flowPanelOpen: false,
    flowManagementOpen: false,
    scheduleManagementOpen: false,
    broadcastOpen: false,
    appearanceOpen: false,
    shortcutsDialogOpen: false,
    agentOperationsHelpOpen: false,
    commandPaletteOpen: false,
    focusedPanel: "workspace" as const,
    navigationMode: false,
    cmdHeld: false,
    registeredPanels: new Set<PanelId>(["sidebar", "workspace"]),
    sidebarFocusedItem: null,
    sidebarView: storedSidebarView(),
    sidebarWidth: 220,
    fileExplorerWidth: 220,
    taskInfoWidth: 220,
    flowPanelWidth: 220,
    panelGap: 6,
    collapsedProjectIds: [],
    splitByWorkspace: {},
    toggleFileExplorer() {
        set((s) => toggledSidePanel(s, "fileExplorerOpen"));
    },
    toggleSearchPanel() {
        set((s) => toggledSidePanel(s, "searchPanelOpen"));
    },
    toggleWikiPanel() {
        set((s) => toggledSidePanel(s, "wikiPanelOpen"));
    },
    toggleChatsPanel() {
        set((s) => toggledSidePanel(s, "chatsPanelOpen"));
    },
    toggleTaskInfo() {
        set((s) => ({ taskInfoOpen: !s.taskInfoOpen, branchesPanelOpen: false }));
    },
    toggleBranchesPanel() {
        set((s) => ({ branchesPanelOpen: !s.branchesPanelOpen, taskInfoOpen: false }));
    },
    openSettings() {
        set({ settingsOpen: true });
    },
    toggleSettings() {
        set((s) => ({ settingsOpen: !s.settingsOpen }));
    },
    toggleFlowManagement() {
        set((s) => ({ flowManagementOpen: !s.flowManagementOpen }));
    },
    toggleScheduleManagement() {
        set((s) => ({ scheduleManagementOpen: !s.scheduleManagementOpen }));
    },
    setAppearanceOpen(open) {
        set({ appearanceOpen: open });
    },
    toggleAppearance() {
        set((s) => ({ appearanceOpen: !s.appearanceOpen }));
    },
    openShortcutsDialog() {
        set({ shortcutsDialogOpen: true });
    },
    setShortcutsDialogOpen(open) {
        set({ shortcutsDialogOpen: open });
    },
    toggleShortcutsDialog() {
        set((s) => ({ shortcutsDialogOpen: !s.shortcutsDialogOpen }));
    },
    setBroadcastOpen(open) {
        set({ broadcastOpen: open });
    },
    openAgentOperationsHelp() {
        set({ agentOperationsHelpOpen: true });
    },
    setAgentOperationsHelpOpen(open) {
        set({ agentOperationsHelpOpen: open });
    },
    setCommandPaletteOpen(open) {
        set({ commandPaletteOpen: open });
    },
    toggleCommandPalette() {
        set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen }));
    },
    setFocusedPanel(panel) {
        set({ focusedPanel: panel });
    },
    setNavigationMode(active) {
        set({ navigationMode: active });
    },
    setCmdHeld(held) {
        set((s) => (s.cmdHeld === held ? s : { cmdHeld: held }));
    },
    registerPanel(id) {
        set((s) => {
            if (s.registeredPanels.has(id)) return s;
            const next = new Set(s.registeredPanels);
            next.add(id);
            return { registeredPanels: next };
        });
    },
    unregisterPanel(id) {
        set((s) => {
            if (!s.registeredPanels.has(id)) return s;
            const next = new Set(s.registeredPanels);
            next.delete(id);
            // Fall back to workspace if the unregistered panel was focused
            const patch: Partial<UIStore> = { registeredPanels: next };
            if (s.focusedPanel === id) patch.focusedPanel = "workspace";
            return patch;
        });
    },
    setSidebarFocusedItem(item) {
        set({ sidebarFocusedItem: item });
    },
    setFlowPanelOpen(open) {
        set({ flowPanelOpen: open });
    },
    setMasterWorkspaceActive(active) {
        set({ masterWorkspaceActive: active });
    },
    setSessionDropTarget(target) {
        set((state) =>
            state.sessionDropTarget?.key === target?.key ? state : { sessionDropTarget: target },
        );
    },
    setActiveProject(id) {
        set({ activeProjectId: id, ...(id ? { masterWorkspaceActive: false } : {}) });
    },
    setSidebarView(view) {
        set({ sidebarView: view });
        try {
            localStorage.setItem(SIDEBAR_VIEW_KEY, view);
        } catch (err) {
            console.warn("[taskflow] couldn't save the sidebar's view", err);
        }
    },
    setSidebarWidth(width) {
        set({ sidebarWidth: width });
    },
    setFileExplorerWidth(width) {
        set({ fileExplorerWidth: width });
    },
    setTaskInfoWidth(width) {
        set({ taskInfoWidth: width });
    },
    setFlowPanelWidth(width) {
        set({ flowPanelWidth: width });
    },
    setPanelGap(gap) {
        set({ panelGap: gap });
    },
    setProjectCollapsed(projectId, collapsed) {
        set((s) => ({
            collapsedProjectIds: updateCollapsedProjectIds(
                s.collapsedProjectIds,
                projectId,
                collapsed,
            ),
        }));
    },
    toggleWikiRail() {
        set((s) => ({ wikiRailOpen: !s.wikiRailOpen }));
    },
    setWikiRailWidth(width) {
        set({ wikiRailWidth: clamp(width, WIKI_RAIL_MIN, WIKI_RAIL_MAX) });
    },
    hydrateLayout(panels) {
        set({
            sidebarWidth: clamp(panels.sidebarWidth ?? 220, SIDEBAR_MIN, SIDEBAR_MAX),
            fileExplorerWidth: clamp(
                panels.fileExplorerWidth ?? 220,
                FILE_EXPLORER_MIN,
                FILE_EXPLORER_MAX,
            ),
            taskInfoWidth: clamp(panels.taskInfoWidth ?? 220, TASK_INFO_MIN, TASK_INFO_MAX),
            flowPanelWidth: clamp(panels.flowPanelWidth ?? 220, FLOW_PANEL_MIN, FLOW_PANEL_MAX),
            collapsedProjectIds: panels.collapsedProjectIds ?? [],
            wikiRailOpen: panels.wikiRailOpen ?? true,
            wikiRailWidth: clamp(panels.wikiRailWidth ?? 220, WIKI_RAIL_MIN, WIKI_RAIL_MAX),
        });
    },
    toggleSplit(workspaceKey) {
        set((s) => {
            const existing = s.splitByWorkspace[workspaceKey];
            if (existing) {
                const { [workspaceKey]: _, ...rest } = s.splitByWorkspace;
                return { splitByWorkspace: rest };
            }
            return {
                splitByWorkspace: {
                    ...s.splitByWorkspace,
                    [workspaceKey]: { open: true, ratio: 0.5, activePane: "left" },
                },
            };
        });
    },
    setSplitRatio(workspaceKey, ratio) {
        set((s) => {
            const existing = s.splitByWorkspace[workspaceKey];
            if (!existing) return s;
            return {
                splitByWorkspace: {
                    ...s.splitByWorkspace,
                    [workspaceKey]: { ...existing, ratio: clamp(ratio, 0.2, 0.8) },
                },
            };
        });
    },
    setActivePane(workspaceKey, pane) {
        set((s) => {
            const existing = s.splitByWorkspace[workspaceKey];
            if (!existing) return s;
            return {
                splitByWorkspace: {
                    ...s.splitByWorkspace,
                    [workspaceKey]: { ...existing, activePane: pane },
                },
            };
        });
    },
    getSplit(workspaceKey) {
        return get().splitByWorkspace[workspaceKey];
    },
    forgetRecords({ projectIds, taskIds }) {
        const dropped = (type: "project" | "task", id: string) =>
            type === "project" ? projectIds.has(id) : taskIds.has(id);
        set((s) => ({
            activeProjectId:
                s.activeProjectId && projectIds.has(s.activeProjectId) ? null : s.activeProjectId,
            sidebarFocusedItem:
                s.sidebarFocusedItem && dropped(s.sidebarFocusedItem.type, s.sidebarFocusedItem.id)
                    ? null
                    : s.sidebarFocusedItem,
            collapsedProjectIds: s.collapsedProjectIds.filter((id) => !projectIds.has(id)),
            splitByWorkspace: Object.fromEntries(
                Object.entries(s.splitByWorkspace).filter(([key]) => {
                    if (key.startsWith("task:")) return !taskIds.has(key.slice("task:".length));
                    if (key.startsWith("project:")) {
                        return !projectIds.has(key.slice("project:".length));
                    }
                    return true;
                }),
            ),
        }));
    },
}));

/**
 * The tab-list key of a workspace's focused pane: `<key>:right` while its
 * split is open with the right pane active, the base key otherwise.
 */
export function focusedPaneKey(workspaceKey: string): string {
    const split = useUIStore.getState().splitByWorkspace[workspaceKey];
    return split?.open && split.activePane === "right" ? `${workspaceKey}:right` : workspaceKey;
}
