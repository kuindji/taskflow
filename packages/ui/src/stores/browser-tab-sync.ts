import type { BrowserTab, BrowserTabScope } from "@taskflow/shared";
import type { Tab } from "./session-helpers";
import {
    syncRegistryTabs,
    type RegistryTabSyncAdapter,
    type WorkspaceTabState,
} from "./registry-tab-sync";

const browserAdapter: RegistryTabSyncAdapter<BrowserTab> = {
    recordIdOf(tab) {
        return tab.browserTabId;
    },
    createTab(record) {
        return {
            id: `browser:${record.id}`,
            type: "browser",
            browserTabId: record.id,
            label: record.title || record.label,
            url: record.url,
            agentConnected: record.agentConnections > 0 ? true : undefined,
        };
    },
    updateTab(tab, record) {
        const label = record.title || record.label;
        const agentConnected = record.agentConnections > 0 ? true : undefined;
        if (
            tab.label !== label ||
            tab.url !== record.url ||
            tab.agentConnected !== agentConnected
        ) {
            return { ...tab, label, url: record.url, agentConnected };
        }
        return null;
    },
};

export function syncBrowserTabs(
    state: WorkspaceTabState,
    args: {
        tabs: BrowserTab[];
        workspaceKeyFor: (scope: BrowserTabScope) => string | null;
        knownIds: ReadonlySet<string>;
        initial: boolean;
    },
): WorkspaceTabState {
    return syncRegistryTabs(state, args, browserAdapter);
}
