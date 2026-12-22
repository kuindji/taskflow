import { useMobileStore } from "@taskflow/mobile-core";
import { MSG, usageAccountsKey, type UsageLimitsResponse } from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import {
    createUsageLimitsLoader,
    isReady,
    shouldLoad,
    type LoadGate,
    type UsageLimitsLoad,
} from "../lib/usage-limits-load";
import { useForeground } from "../native/use-foreground";

/**
 * The connected machine's weekly limits. While `active` it asks for them on every new connection,
 * return to the tab and return to the app; the backend limits how often agents are really read.
 */
export function useUsageLimits(
    active: boolean,
): UsageLimitsLoad & { ready: boolean; reload: () => Promise<void> } {
    const { transport, readyEpoch } = useConnection();
    const socketUp = useSocketUp();
    const foreground = useForeground();
    const accountsKey = useMobileStore((s) => usageAccountsKey(s.settings));

    // The transport belongs to one connection to one machine, as `backendId` does.
    const loader = useMemo(
        () =>
            createUsageLimitsLoader(() =>
                transport
                    ? transport.sendRequest<UsageLimitsResponse>(MSG.USAGE_LIMITS_GET, {})
                    : Promise.reject(new Error("No connection")),
            ),
        [transport],
    );
    useEffect(() => () => loader.dispose(), [loader]);
    const load = useSyncExternalStore(loader.subscribe, loader.getSnapshot);

    const lastGate = useRef<LoadGate | null>(null);
    useEffect(() => {
        const gate: LoadGate = { active, readyEpoch, socketUp, foreground, accountsKey };
        const last = lastGate.current;
        const due = shouldLoad(last, gate);
        lastGate.current = gate;
        if (last && last.accountsKey !== accountsKey) {
            loader.dropMoved(last.accountsKey, accountsKey);
        }
        if (due) void loader.load();
    }, [loader, active, readyEpoch, socketUp, foreground, accountsKey]);

    const ready = isReady({ readyEpoch, socketUp });
    const reload = useCallback(() => (ready ? loader.load() : Promise.resolve()), [loader, ready]);
    return useMemo(() => ({ ...load, ready, reload }), [load, ready, reload]);
}
