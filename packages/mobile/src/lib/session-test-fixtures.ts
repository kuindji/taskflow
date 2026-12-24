import type { SdkPendingRequest, SdkSecretRequestItem, SdkTurnItem } from "@taskflow/shared";
import type { SdkSessionState } from "@taskflow/session-ui/core";

/** Test helper: a store state for one session with the given items and pending requests. */
export function sdkState(
    items: SdkTurnItem[] = [],
    pendingRequests: SdkPendingRequest[] = [],
    overrides: Partial<SdkSessionState> = {},
): SdkSessionState {
    const itemsById: Record<string, SdkTurnItem> = {};
    for (const item of items) itemsById[item.id] = item;
    return {
        backendId: "b",
        sessionId: "s1",
        connectionState: "ready",
        generation: "g",
        snapshotEpoch: 1,
        lastSequence: 0,
        hasMoreHistory: false,
        loadingHistory: false,
        snapshotMeta: { state: "idle", turnStatus: null, activeTurnId: null },
        itemOrder: items.map((item) => item.id),
        itemsById,
        itemDetailLoading: {},
        fileSearchFullOutputByItemId: {},
        fileSearchStreamOutputByItemId: {},
        pendingRequests,
        openSecretRequests: [],
        queuedPrompts: [],
        queueHeld: false,
        queueRevision: 0,
        optimisticQueuedPrompts: [],
        ...overrides,
    };
}

/** Test helper: an agent's open request for one key. */
export function secretRequest(overrides: Partial<SdkSecretRequestItem> = {}): SdkSecretRequestItem {
    return {
        id: "secret-1",
        turnId: "t1",
        createdAt: "2026-01-01T00:00:01Z",
        kind: "secret_request",
        label: "OPENAI_API_KEY",
        reason: "Needed to run the transcription test. Get it at https://platform.openai.com/api-keys.",
        status: "pending",
        ...overrides,
    };
}
