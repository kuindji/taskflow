import type { PushRelayAccess } from "@taskflow/shared";
import {
    isRelayMessage,
    RELAY_MESSAGES,
    RELAY_PATHS,
    type PushSendFailure,
    type RelaySendRequest,
    type RelaySendResponse,
} from "@taskflow/shared/push-relay";
import { isRecord } from "../cli-probe";
import { sealPush, type PushContents } from "./push-envelope";

export interface RelayMessage {
    access: PushRelayAccess;
    contents: PushContents;
    /** 32 hex characters. A notification replaces an earlier one of its group. */
    group: string;
    /** Milliseconds. Apple stops trying to deliver it after this. */
    expiresAt: number;
}

export type RelayResult = RelaySendResponse | { ok: false; reason: "not-wanted" };

export interface RelayClient {
    /**
     * Makes one attempt and never throws. `mayStart` is asked right before the request goes
     * out; false sends nothing.
     */
    send(message: RelayMessage, mayStart: () => boolean): Promise<RelayResult>;
    dispose(): void;
}

interface RelayClientDeps {
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;

const UNREACHABLE: PushSendFailure = {
    ok: false,
    reason: "failed",
    message: "Couldn't reach Taskflow's notification service.",
    retryAfterMs: 2_000,
};
const TOO_LONG: PushSendFailure = {
    ok: false,
    reason: "failed",
    message: "The notification is too long.",
};

/** Null for anything the relay doesn't say, such as a login page in between. */
function parseAnswer(text: string): RelaySendResponse | null {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isRecord(value)) return null;
    if (value.ok === true) return { ok: true };
    const { ok, reason, retryAfterMs } = value;
    if (ok !== false || typeof value.message !== "string") return null;
    // It gets into the log and onto the screen, so an unknown text isn't repeated.
    const message = isRelayMessage(value.message) ? value.message : RELAY_MESSAGES.problem;
    if (reason === "bad-ticket") return { ok, reason, message };
    if (reason !== "bad-token" && reason !== "bad-key" && reason !== "failed") return null;
    if (retryAfterMs === undefined) return { ok, reason, message };
    if (typeof retryAfterMs !== "number" || retryAfterMs < 0) return null;
    return { ok, reason, message, retryAfterMs };
}

export function createRelayClient({
    fetch = globalThis.fetch,
    timeoutMs = TIMEOUT_MS,
}: RelayClientDeps = {}): RelayClient {
    const disposal = new AbortController();

    return {
        async send({ access, contents, group, expiresAt }, mayStart) {
            let request: RelaySendRequest;
            try {
                const envelope = sealPush(access.key, contents);
                request = { ticket: access.ticket, envelope, group, expiresAt };
            } catch {
                return TOO_LONG;
            }
            if (disposal.signal.aborted || !mayStart()) return { ok: false, reason: "not-wanted" };
            try {
                const response = await fetch(access.url + RELAY_PATHS.send, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(request),
                    redirect: "manual",
                    signal: AbortSignal.any([disposal.signal, AbortSignal.timeout(timeoutMs)]),
                });
                // The relay answers 200 for everything it could read.
                const answer = response.status === 200 ? parseAnswer(await response.text()) : null;
                return answer ?? UNREACHABLE;
            } catch {
                // The error may name the address, so it isn't repeated.
                return UNREACHABLE;
            }
        },
        dispose() {
            disposal.abort();
        },
    };
}
