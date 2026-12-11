import type { SimTab, SimTabScope } from "@taskflow/shared";
import { MASTER_WORKSPACE_KEY } from "@/hooks/useActiveWorkspace";
import type { Tab } from "./session-helpers";
import {
    syncRegistryTabs,
    type RegistryTabSyncAdapter,
    type WorkspaceTabState,
} from "./registry-tab-sync";

const simAdapter: RegistryTabSyncAdapter<SimTab> = {
    recordIdOf(tab, backendId) {
        if (!tab.simTabId) return undefined;
        if (backendId && tab.simBackendId && tab.simBackendId !== backendId) return undefined;
        return tab.simTabId;
    },
    createTab(record, backendId) {
        return {
            id: `sim:${record.id}`,
            type: "sim",
            simTabId: record.id,
            ...(backendId ? { simBackendId: backendId } : {}),
            label: record.label,
        };
    },
    updateTab(tab, record, backendId) {
        const nextBackend = backendId ?? tab.simBackendId;
        if (tab.label !== record.label || tab.simBackendId !== nextBackend) {
            return {
                ...tab,
                label: record.label,
                ...(nextBackend ? { simBackendId: nextBackend } : {}),
            };
        }
        return null;
    },
};

export function syncSimTabs(
    state: WorkspaceTabState,
    args: {
        tabs: SimTab[];
        workspaceKeyFor: (scope: SimTabScope) => string | null;
        knownIds: ReadonlySet<string>;
        initial: boolean;
        backendId: string;
    },
): WorkspaceTabState {
    return syncRegistryTabs(state, args, simAdapter);
}

/**
 * Retags every simulator tab owned by `fromId` to `toId` across all workspaces
 * (including split panes), preserving tab order and activeTabByWorkspace.
 */
export function rekeySimTabs(
    state: WorkspaceTabState,
    fromId: string,
    toId: string,
): WorkspaceTabState {
    if (fromId === toId) return state;
    let tabsByWorkspace = state.tabsByWorkspace;
    for (const [key, tabs] of Object.entries(state.tabsByWorkspace)) {
        let changed = false;
        const next = tabs.map((tab) => {
            if (tab.simTabId && tab.simBackendId === fromId) {
                changed = true;
                return { ...tab, simBackendId: toId };
            }
            return tab;
        });
        if (changed) {
            if (tabsByWorkspace === state.tabsByWorkspace) {
                tabsByWorkspace = { ...tabsByWorkspace };
            }
            tabsByWorkspace[key] = next;
        }
    }
    return tabsByWorkspace === state.tabsByWorkspace
        ? state
        : { tabsByWorkspace, activeTabByWorkspace: state.activeTabByWorkspace };
}

/**
 * Removes master-workspace simulator tabs that belong to a backend other than
 * `primaryId` when primary changes.
 */
export function dropForeignMasterSimTabs(
    state: WorkspaceTabState,
    primaryId: string | null,
): WorkspaceTabState {
    let tabsByWorkspace = state.tabsByWorkspace;
    let activeTabByWorkspace = state.activeTabByWorkspace;

    for (const [key, tabs] of Object.entries(state.tabsByWorkspace)) {
        const baseKey = key.endsWith(":right") ? key.slice(0, -6) : key;
        if (baseKey !== MASTER_WORKSPACE_KEY) continue;
        const next = tabs.filter(
            (tab) => !tab.simTabId || (primaryId !== null && tab.simBackendId === primaryId),
        );
        if (next.length === tabs.length) continue;
        if (tabsByWorkspace === state.tabsByWorkspace) {
            tabsByWorkspace = { ...tabsByWorkspace };
        }
        tabsByWorkspace[key] = next;
        if (
            tabs.some((tab) => tab.id === activeTabByWorkspace[key]) &&
            !next.some((tab) => tab.id === activeTabByWorkspace[key])
        ) {
            if (activeTabByWorkspace === state.activeTabByWorkspace) {
                activeTabByWorkspace = { ...activeTabByWorkspace };
            }
            activeTabByWorkspace[key] = next.at(-1)?.id ?? "";
        }
    }

    return tabsByWorkspace === state.tabsByWorkspace &&
        activeTabByWorkspace === state.activeTabByWorkspace
        ? state
        : { tabsByWorkspace, activeTabByWorkspace };
}
