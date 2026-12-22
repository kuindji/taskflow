import { create } from "zustand";
import { MSG, usageAccountsKey, withoutMovedAccounts } from "@taskflow/shared";
import type { UsageLimitAccount, UsageLimitsResponse } from "@taskflow/shared";
import { sendRequest } from "@/lib/connection-registry";
import { useSettingsStore } from "./settings-store";
import { registerBackendReset } from "./store-reset";

interface UsageLimitsStoreState {
    /** Whose rows these are; `loading` and `error` belong to it too. */
    backendId: string | null;
    /** Null before the first answer. */
    accounts: UsageLimitAccount[] | null;
    loading: boolean;
    error: string | null;

    /** Joins the fetch already running for the same backend. */
    fetchUsageLimits(backendId: string): Promise<void>;
}

const EMPTY = { backendId: null, accounts: null, loading: false, error: null };

/** The fetch whose answer may land; an older one finds itself replaced and changes nothing. */
let running: { backendId: string; done: Promise<void> } | null = null;

const useUsageLimitsStore = create<UsageLimitsStoreState>((set, get) => ({
    ...EMPTY,

    fetchUsageLimits(backendId) {
        if (running?.backendId === backendId) return running.done;
        // The old error stays with the old rows until an answer replaces both.
        if (get().backendId === backendId) set({ loading: true });
        else set({ ...EMPTY, backendId, loading: true });

        const settle = (changes: Partial<UsageLimitsStoreState>) => {
            if (running !== fetch) return;
            running = null;
            set({ ...changes, loading: false });
        };
        const fetch = {
            backendId,
            done: sendRequest<UsageLimitsResponse>(backendId, MSG.USAGE_LIMITS_GET, {}).then(
                ({ accounts }) => settle({ accounts, error: null }),
                (error: unknown) =>
                    settle({ error: error instanceof Error ? error.message : String(error) }),
            ),
        };
        running = fetch;
        return fetch.done;
    },
}));

registerBackendReset("usage-limits-store", (backendId) => {
    if (useUsageLimitsStore.getState().backendId !== backendId) return;
    running = null;
    useUsageLimitsStore.setState(EMPTY);
});

// An account moved to another folder is another sign-in; its old reading must not stay under it.
const unsubscribeSettings = useSettingsStore.subscribe(({ byBackend }, previous) => {
    const { backendId, accounts } = useUsageLimitsStore.getState();
    if (backendId === null || byBackend[backendId] === previous.byBackend[backendId]) return;
    const before = usageAccountsKey(previous.byBackend[backendId] ?? null);
    const after = usageAccountsKey(byBackend[backendId] ?? null);
    if (before === after) return;
    // An answer still on its way may be older than the change.
    running = null;
    useUsageLimitsStore.setState({
        accounts: withoutMovedAccounts(accounts, before, after),
        loading: false,
    });
});

if (import.meta.hot) {
    import.meta.hot.dispose(unsubscribeSettings);
}

export { useUsageLimitsStore };
