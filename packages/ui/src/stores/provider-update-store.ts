import { create } from "zustand";
import { MSG } from "@taskflow/shared";
import type {
    ProviderStatus,
    ProviderUpdatePayload,
    ProviderUpdateResult,
    ProviderUpdatesListPayload,
    ProviderUpdatesResponse,
} from "@taskflow/shared";
import { createSlices, type Scoped } from "@/lib/backend-scope";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { registerBackendReset } from "./store-reset";

interface ProviderUpdateStoreState {
    /** What each backend last said about its agent CLIs. */
    providers: Scoped<ProviderStatus>[];

    /** `recheck` lets the backend look for new versions when its last check is old. */
    fetchProviderUpdates(backendId: string, recheck?: boolean): Promise<void>;
    /** Resolves with the live session count when the backend wants a new confirmation. */
    updateProvider(
        row: Scoped<ProviderStatus>,
        confirmedSessions: number,
    ): Promise<{ confirm: number } | null>;
}

const slices = createSlices<ProviderStatus>();

/** Counts each backend's resets: an update asked for before one has nothing left to change. */
const resets = new Map<string, number>();

function publish(): void {
    useProviderUpdateStore.setState({ providers: slices.read() });
}

const useProviderUpdateStore = create<ProviderUpdateStoreState>((_set, get) => ({
    providers: [],

    async fetchProviderUpdates(backendId, recheck = false) {
        const payload: ProviderUpdatesListPayload = { recheck };
        const landed = await slices.load(backendId, () =>
            sendRequest<ProviderUpdatesResponse>(
                backendId,
                MSG.PROVIDER_UPDATES_LIST,
                payload,
            ).then(
                ({ providers }) => providers,
                // A backend too old to know the message has no rows to show.
                () => [],
            ),
        );
        if (landed) publish();
    },

    async updateProvider({ backendId, type }, confirmedSessions) {
        const reset = resets.get(backendId);
        const payload: ProviderUpdatePayload = { type, confirmedSessions };
        let result: ProviderUpdateResult;
        try {
            result = await sendRequest<ProviderUpdateResult>(
                backendId,
                MSG.PROVIDER_UPDATE,
                payload,
            );
        } catch (error) {
            if (resets.get(backendId) !== reset) return null;
            const message = error instanceof Error ? error.message : String(error);
            slices.apply(backendId, (rows) =>
                rows.map((row) =>
                    row.type === type ? { ...row, run: { state: "failed", message } } : row,
                ),
            );
            publish();
            return null;
        }
        if (result.ok || resets.get(backendId) !== reset) return null;
        if (result.reason === "sessions-changed") return { confirm: result.liveSessions };
        await get().fetchProviderUpdates(backendId);
        return null;
    },
}));

registerBackendReset("provider-update-store", (backendId) => {
    resets.set(backendId, (resets.get(backendId) ?? 0) + 1);
    slices.drop(backendId);
    publish();
});

// A full list, so the write replaces the slice. Through `apply`, not `replace`: a
// fetch in flight replays it over its older response instead of overwriting it.
const _unsubProviderUpdates = onEvent(MSG.PROVIDER_UPDATES_LIST, (payload, backendId) => {
    const { providers } = payload as ProviderUpdatesResponse;
    if (!Array.isArray(providers)) return;
    const scoped = providers.map((row) => ({ ...row, backendId }));
    slices.apply(backendId, () => scoped);
    publish();
});

export { useProviderUpdateStore };

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        _unsubProviderUpdates();
    });
}
