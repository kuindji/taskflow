import type { TabScope } from "@taskflow/shared";
import type { Tab } from "./session-helpers";

export interface WorkspaceTabState {
    tabsByWorkspace: Record<string, Tab[]>;
    activeTabByWorkspace: Record<string, string>;
}

export interface RegistryTabSyncAdapter<TRecord extends { id: string; scope: TabScope }> {
    /** Returns the registry record id if `tab` belongs to this registry and (when given) `backendId`. */
    recordIdOf(tab: Tab, backendId?: string): string | undefined;
    /** Builds a new workspace `Tab` for a newly discovered record. */
    createTab(record: TRecord, backendId?: string): Tab;
    /** Returns an updated `Tab` if metadata changed, or `null` if unchanged. */
    updateTab(tab: Tab, record: TRecord, backendId?: string): Tab | null;
}

export function syncRegistryTabs<TRecord extends { id: string; scope: TabScope }>(
    state: WorkspaceTabState,
    args: {
        tabs: TRecord[];
        workspaceKeyFor: (scope: TabScope) => string | null;
        knownIds: ReadonlySet<string>;
        initial: boolean;
        backendId?: string;
    },
    adapter: RegistryTabSyncAdapter<TRecord>,
): WorkspaceTabState {
    const listed = new Map(args.tabs.map((tab) => [tab.id, tab]));
    const placed = new Set<string>();
    let tabsByWorkspace = state.tabsByWorkspace;
    let activeTabByWorkspace = state.activeTabByWorkspace;

    const writeTabs = (key: string, tabs: Tab[]) => {
        if (tabsByWorkspace === state.tabsByWorkspace) tabsByWorkspace = { ...tabsByWorkspace };
        tabsByWorkspace[key] = tabs;
    };
    const activate = (key: string, id: string) => {
        if (activeTabByWorkspace[key] === id) return;
        if (activeTabByWorkspace === state.activeTabByWorkspace)
            activeTabByWorkspace = { ...activeTabByWorkspace };
        activeTabByWorkspace[key] = id;
    };

    for (const [key, tabs] of Object.entries(state.tabsByWorkspace)) {
        const next: Tab[] = [];
        let changed = false;
        for (const tab of tabs) {
            const recordId = adapter.recordIdOf(tab, args.backendId);
            const record = recordId ? listed.get(recordId) : undefined;
            if (record) {
                placed.add(record.id);
                const updated = adapter.updateTab(tab, record, args.backendId);
                if (updated) {
                    next.push(updated);
                    changed = true;
                } else {
                    next.push(tab);
                }
            } else if (recordId && args.knownIds.has(recordId)) {
                changed = true;
            } else {
                next.push(tab);
            }
        }
        if (!changed) continue;
        writeTabs(key, next);
        if (
            tabs.some((tab) => tab.id === activeTabByWorkspace[key]) &&
            !next.some((tab) => tab.id === activeTabByWorkspace[key])
        ) {
            activate(key, next.at(-1)?.id ?? "");
        }
    }

    for (const tab of args.tabs) {
        if (placed.has(tab.id)) continue;
        const key = args.workspaceKeyFor(tab.scope);
        if (!key) continue;
        const next = adapter.createTab(tab, args.backendId);
        writeTabs(key, [...(tabsByWorkspace[key] ?? []), next]);
        if (!args.initial && !args.knownIds.has(tab.id)) activate(key, next.id);
    }

    return tabsByWorkspace === state.tabsByWorkspace &&
        activeTabByWorkspace === state.activeTabByWorkspace
        ? state
        : { tabsByWorkspace, activeTabByWorkspace };
}
