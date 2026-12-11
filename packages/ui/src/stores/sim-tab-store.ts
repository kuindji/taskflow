import { create } from "zustand";
import { MSG, type SimTabListResponse } from "@taskflow/shared";
import { onEvent, sendRequest } from "@/lib/connection-registry";
import { createSlices } from "@/lib/backend-scope";
import { registerBackendReset } from "./store-reset";

interface RekeyMarker {
    fromId: string;
    toId: string;
    seq: number;
}

interface SimTabStoreState {
    byBackend: Record<string, SimTabListResponse>;
    initialByBackend: Record<string, boolean>;
    lastRekey: RekeyMarker | null;
    fetchSimTabs(backendId: string): Promise<void>;
    rekeyBackend(fromId: string, toId: string): void;
}

const slices = createSlices<SimTabListResponse>();
let rekeySeq = 0;

function publish(backendId: string, initial: boolean, rekey?: RekeyMarker | null) {
    useSimTabStore.setState((state) => {
        const byBackend = Object.fromEntries(
            slices.read().map(({ backendId: sliceBackendId, tabs }) => {
                const old = state.byBackend[sliceBackendId];
                return [sliceBackendId, old && old.tabs === tabs ? old : { tabs }];
            }),
        );
        const initialByBackend = Object.fromEntries(
            Object.keys(byBackend).map((id) => [
                id,
                id === backendId ? initial : (state.initialByBackend[id] ?? false),
            ]),
        );
        return {
            byBackend,
            initialByBackend,
            ...(rekey !== undefined ? { lastRekey: rekey } : {}),
        };
    });
}

export const useSimTabStore = create<SimTabStoreState>(() => ({
    byBackend: {},
    initialByBackend: {},
    lastRekey: null,
    async fetchSimTabs(backendId) {
        const landed = await slices.load(backendId, async () => {
            const response = await sendRequest<SimTabListResponse>(backendId, MSG.SIM_TABS_LIST, {});
            if (!validList(response)) throw new Error("Invalid simulator tab list");
            return [response];
        });
        if (landed) publish(backendId, true);
    },
    rekeyBackend(fromId, toId) {
        if (!slices.rekey(fromId, toId)) return;
        const marker: RekeyMarker = { fromId, toId, seq: ++rekeySeq };
        publish(toId, true, marker);
    },
}));

registerBackendReset("sim-tab-store", (backendId) => {
    slices.drop(backendId);
    publish(backendId, false, null);
});

function validList(response: unknown): response is SimTabListResponse {
    return (
        typeof response === "object" &&
        response !== null &&
        "tabs" in response &&
        Array.isArray(response.tabs)
    );
}

const unsubscribe = onEvent(MSG.SIM_TABS_LIST, (payload, backendId) => {
    if (!validList(payload)) return;
    slices.apply(backendId, () => [{ ...payload, backendId }]);
    publish(backendId, !useSimTabStore.getState().byBackend[backendId], null);
});

if (import.meta.hot) import.meta.hot.dispose(unsubscribe);
