import type { MobileConnectionStatus } from "@taskflow/mobile-core";
import {
    withoutMovedAccounts,
    type UsageLimitAccount,
    type UsageLimitsResponse,
} from "@taskflow/shared";

import type { ConnectionState } from "./connection-controller";

export interface UsageLimitsLoad {
    /** Null before the first answer. */
    accounts: UsageLimitAccount[] | null;
    status: "idle" | "loading" | "failed" | "unsupported";
}

interface UsageLimitsLoader {
    getSnapshot(): UsageLimitsLoad;
    subscribe(listener: () => void): () => void;
    /** Loads, or joins the load in flight. */
    load(): Promise<void>;
    /**
     * Drops the rows of accounts that changed folders between two `usageAccountsKey`s, and any
     * answer still on its way: it may be older than the change.
     */
    dropMoved(before: string, after: string): void;
    /** Drops rows and any answer still on its way. */
    dispose(): void;
}

export interface LoadGate {
    /** The Limits tab is selected and no other route covers it. */
    active: boolean;
    readyEpoch: number;
    socketUp: boolean;
    foreground: boolean;
    /** From `usageAccountsKey`. */
    accountsKey: string;
}

const EMPTY: UsageLimitsLoad = { accounts: null, status: "idle" };

/** What a backend without this request answers a phone. */
const UNSUPPORTED = /not permitted for mobile|No handler for message type/;

/** One machine's limits: at most one request at a time, and rows that outlive a failure. */
export function createUsageLimitsLoader(
    request: () => Promise<UsageLimitsResponse>,
): UsageLimitsLoader {
    let snapshot = EMPTY;
    let inflight: Promise<void> | null = null;
    const listeners = new Set<() => void>();
    const update = (next: UsageLimitsLoad) => {
        snapshot = next;
        for (const listener of listeners) listener();
    };

    return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        load() {
            if (inflight) return inflight;
            const settle = (next: UsageLimitsLoad) => {
                if (inflight !== run) return;
                inflight = null;
                update(next);
            };
            const run = request().then(
                ({ accounts }) => settle({ accounts, status: "idle" }),
                (error: unknown) =>
                    settle({
                        accounts: snapshot.accounts,
                        status: UNSUPPORTED.test(String(error)) ? "unsupported" : "failed",
                    }),
            );
            inflight = run;
            update({ accounts: snapshot.accounts, status: "loading" });
            return run;
        },
        dropMoved(before, after) {
            inflight = null;
            update({
                accounts: withoutMovedAccounts(snapshot.accounts, before, after),
                status: "idle",
            });
        },
        dispose() {
            inflight = null;
            update(EMPTY);
        },
    };
}

/**
 * Whether requests can get through. A first connection stays "connecting" until its projects have
 * loaded, but answers from the handshake on; after a drop the state stays "connected" for a while
 * and only the socket's status knows. That status is null until it has been read.
 */
export function isSocketUp(
    kind: ConnectionState["kind"],
    status: MobileConnectionStatus | null,
): boolean {
    if (kind === "connecting") return true;
    return kind === "connected" && (status === null || status === "connected");
}

/** Whether requests can be sent now. */
export function isReady(gate: Pick<LoadGate, "readyEpoch" | "socketUp">): boolean {
    return gate.readyEpoch > 0 && gate.socketUp;
}

/** Whether a load is due; pure, so the hook has no rules of its own. */
export function shouldLoad(prev: LoadGate | null, next: LoadGate): boolean {
    const isOpen = (gate: LoadGate) => gate.active && gate.foreground && isReady(gate);
    if (!isOpen(next)) return false;
    return (
        prev === null ||
        !isOpen(prev) ||
        prev.readyEpoch !== next.readyEpoch ||
        prev.accountsKey !== next.accountsKey
    );
}
