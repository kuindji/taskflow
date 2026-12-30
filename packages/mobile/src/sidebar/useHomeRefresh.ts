import { useMobileStore } from "@taskflow/mobile-core";
import { useState } from "react";

import { useConnection } from "../connection/useConnection";
import { MASTER_WORKSPACE_ID, PROJECT_WORKSPACE_PREFIX } from "../lib/sidebar-model";

/** Pull to refresh on the main screen. `openId`: the open workspace. */
export function useHomeRefresh(openId: string | null): {
    refreshing: boolean;
    refresh: () => Promise<void>;
} {
    const { transport, refreshArchived, reloadData } = useConnection();
    const loadError = useMobileStore((s) => s.loadError);
    const refreshTasks = useMobileStore((s) => s.refreshTasks);
    const [refreshing, setRefreshing] = useState(false);

    const refresh = async () => {
        if (!transport) return;
        setRefreshing(true);
        try {
            if (loadError) {
                // The store records a failed load; a failed theme list keeps the last theme.
                await reloadData().catch(() => {});
                return;
            }
            await refreshTasks(transport);
            const isTask =
                openId !== null &&
                openId !== MASTER_WORKSPACE_ID &&
                !openId.startsWith(PROJECT_WORKSPACE_PREFIX);
            if (isTask) await refreshArchived();
        } finally {
            setRefreshing(false);
        }
    };
    return { refreshing, refresh };
}
