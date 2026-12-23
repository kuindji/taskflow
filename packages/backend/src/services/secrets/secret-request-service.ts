import { randomUUID } from "crypto";
import {
    readSecretValues,
    type SdkAgentType,
    type SdkSecretRequestItem,
    type SecretRequestDetails,
    type SecretRequestReply,
} from "@taskflow/shared";
import type { ClientContext } from "../../ws/router";
import type { DataDirGate } from "../data-dir-gate";
import type { HandOver } from "../mcp/json-rpc";
import type { SdkSessionManager, SdkSessionManagerDeps } from "../sdk/sdk-session-manager";
import type { SecretFiles } from "./secret-files";

const ANSWERED = "This request was already answered.";
const CLOSED = "This request was closed.";

const WAIT_MS = 5 * 60_000;
/** Antigravity ends every tool call after 3 minutes, and no setting changes that. */
const ANTIGRAVITY_WAIT_MS = 165_000;

/** How long a tool call waits before the answer has to come as a message. */
export function secretWaitMs(agentType: SdkAgentType | null): number {
    return agentType === "antigravity" ? ANTIGRAVITY_WAIT_MS : WAIT_MS;
}

export type SecretRequestOutcome =
    | { status: "saved"; files: Record<string, string> }
    | { status: "declined" | "waiting" | "cancelled" };

export interface SecretRequestService {
    /** The tool call. The transport reports with `handedOver` what became of the result. */
    request(
        sessionId: string,
        details: SecretRequestDetails,
        signal: AbortSignal,
    ): Promise<{ outcome: SecretRequestOutcome; handedOver: (result: HandOver) => Promise<void> }>;
    /** The owner's reply. Resolves once it is written; no error contains a value. */
    answer(
        sessionId: string,
        requestId: string,
        reply: unknown,
        callerCtx?: ClientContext,
    ): Promise<void>;
    hooks: NonNullable<SdkSessionManagerDeps["secretRequests"]>;
}

/** An answer from the owner's click until its fate is written. */
interface Answer {
    sessionId: string;
    /** The owner has pressed Stop since: it isn't sent by itself any more. */
    stopped: boolean;
    /** Ends the work a restart waits for. Set once the answer has claimed a call. */
    release: (() => void) | null;
}

/** A tool call, from its start until its result is on the way. */
interface OpenCall {
    sessionId: string;
    /** Null while it waits. A stop may still turn "waiting" into "cancelled". */
    outcome: SecretRequestOutcome | null;
    /** The answer being written for this call, or the one it returns. */
    claim: Answer | null;
    /** What would have ended the call while its answer was being written. */
    noted: "waiting" | "cancelled" | null;
    finish: () => void;
}

function settleCall(call: OpenCall, outcome: SecretRequestOutcome): void {
    call.outcome = outcome;
    call.finish();
}

/** Something other than an answer ends the call. A stop wins over everything else. */
function endCall(call: OpenCall, status: "waiting" | "cancelled"): void {
    if (call.outcome?.status === "waiting" && status === "cancelled") {
        call.outcome = { status };
    } else if (call.outcome === null) {
        if (!call.claim) settleCall(call, { status });
        else if (call.noted !== "cancelled") call.noted = status;
    }
}

/** The answer couldn't be written: the call waits on, or ends by what came meanwhile. */
function dropClaim(call: OpenCall, claim: Answer): void {
    if (call.claim !== claim || call.outcome !== null) return;
    call.claim = null;
    if (call.noted) settleCall(call, { status: call.noted });
}

function errorCode(error: unknown): string {
    return error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : "unknown error";
}

/** The values are still unchecked. */
function readReply(reply: unknown): { type: SecretRequestReply["type"]; values: unknown } {
    if (typeof reply === "object" && reply !== null && "type" in reply) {
        const { type } = reply;
        if (type === "save" || type === "decline" || type === "resend" || type === "dismiss") {
            return { type, values: "values" in reply ? reply.values : undefined };
        }
    }
    // Not repeated: a mixed-up client could have put the value there.
    throw new Error("The answer has an unknown type.");
}

function refusalFor(item: SdkSecretRequestItem | null): string {
    return item === null || item.status === "cancelled" ? CLOSED : ANSWERED;
}

/** Holds the open `request_secret` calls and brings the owner's answers to them. */
export function createSecretRequestService(deps: {
    files: Pick<SecretFiles, "save" | "exist" | "remove">;
    chats: Pick<
        SdkSessionManager,
        "openSecretRequest" | "getSecretRequest" | "changeSecretRequest"
    >;
    gate: Pick<DataDirGate, "run" | "track">;
    waitMs: (sessionId: string) => number;
}): SecretRequestService {
    const { files, chats, gate } = deps;
    /** By request id. */
    const calls = new Map<string, OpenCall>();
    const answers = new Set<Answer>();

    function callsOf(sessionId: string): OpenCall[] {
        return [...calls.values()].filter((call) => call.sessionId === sessionId);
    }

    async function request(
        sessionId: string,
        details: SecretRequestDetails,
        signal: AbortSignal,
    ): ReturnType<SecretRequestService["request"]> {
        const requestId = randomUUID();
        const ended = Promise.withResolvers<null>();
        const call: OpenCall = {
            sessionId,
            outcome: null,
            claim: null,
            noted: null,
            finish: () => ended.resolve(null),
        };
        // Before the card is there, so that an answer or a stop always finds the call.
        calls.set(requestId, call);
        const leaveOpen = () => endCall(call, "waiting");
        const timer = setTimeout(leaveOpen, deps.waitMs(sessionId));
        signal.addEventListener("abort", leaveOpen, { once: true });
        if (signal.aborted) leaveOpen();
        try {
            await gate.run(
                () => chats.openSecretRequest(sessionId, requestId, details),
                "Asking for a key",
            );
            await ended.promise;
            if (call.outcome?.status === "cancelled") await closeCard(sessionId, requestId);
        } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", leaveOpen);
            calls.delete(requestId);
        }
        const { claim, outcome } = call;
        if (!outcome) throw new Error("The request ended without a result.");
        return {
            outcome,
            handedOver: async (result) => {
                if (claim) await settleAnswer(claim, requestId, result);
            },
        };
    }

    async function closeCard(sessionId: string, requestId: string): Promise<void> {
        // A chat that closes has closed its cards itself.
        if (chats.getSecretRequest(sessionId, requestId)?.status !== "pending") return;
        try {
            await chats.changeSecretRequest(sessionId, requestId, (item) =>
                item.status === "pending" ? { ...item, status: "cancelled" } : null,
            );
        } catch (error) {
            // The card stays and can still be answered: the answer then comes as a message.
            console.error(`[secrets] Could not close a card of ${sessionId}:`, error);
        }
    }

    /** What became of an answer that a call has returned. */
    async function settleAnswer(
        answer: Answer,
        requestId: string,
        result: HandOver,
    ): Promise<void> {
        try {
            await chats.changeSecretRequest(answer.sessionId, requestId, (item) => {
                if (item.delivery !== "sending") return null;
                if (result === "sent") return { ...item, delivery: "sent" };
                return { ...item, delivery: answer.stopped ? "unconfirmed" : "queued" };
            });
        } catch (error) {
            // It still says `sending` on disk, and the next resume makes that `unconfirmed`.
            if (chats.getSecretRequest(answer.sessionId, requestId)) {
                console.error(
                    `[secrets] Could not save what became of an answer of ${answer.sessionId}:`,
                    error,
                );
            }
        } finally {
            answers.delete(answer);
            answer.release?.();
        }
    }

    function saveFiles(values: Record<string, string>): Promise<Record<string, string>> {
        return files.save(values).catch((error: unknown) => {
            // Only the code: whatever failed had the values in its hands.
            throw new Error(`The answer couldn't be saved (${errorCode(error)}).`);
        });
    }

    async function removeFiles(paths: Record<string, string>): Promise<void> {
        try {
            await files.remove(Object.values(paths));
        } catch (error) {
            console.warn(`[secrets] Could not delete a refused answer (${errorCode(error)}).`);
        }
    }

    /** Runs right before the write, so nothing can happen between the decision and the write. */
    function claimOrQueue(
        item: SdkSecretRequestItem,
        answer: Answer,
        saved: Record<string, string> | undefined,
    ): SdkSecretRequestItem {
        if (item.status !== "pending") throw new Error(refusalFor(item));
        const call = calls.get(item.id);
        // Still pending although an answer was written for it: that write has failed.
        if (call?.claim) dropClaim(call, call.claim);
        if (call?.outcome?.status === "cancelled") throw new Error(CLOSED);
        const answered: SdkSecretRequestItem = {
            ...item,
            status: saved ? "saved" : "declined",
            ...(saved ? { files: saved } : {}),
        };
        if (!call || call.outcome) {
            return { ...answered, delivery: answer.stopped ? "unconfirmed" : "queued" };
        }
        call.claim = answer;
        const handOver = Promise.withResolvers<null>();
        answer.release = () => handOver.resolve(null);
        void gate.track(handOver.promise, "Handing over a key");
        return { ...answered, delivery: "sending" };
    }

    async function giveAnswer(
        requestId: string,
        answer: Answer,
        saved: Record<string, string> | undefined,
        callerCtx: ClientContext | undefined,
    ): Promise<void> {
        const { sessionId } = answer;
        try {
            const written = await chats.changeSecretRequest(
                sessionId,
                requestId,
                (item) => claimOrQueue(item, answer, saved),
                callerCtx,
            );
            if (!written) throw new Error(CLOSED);
        } catch (error) {
            const call = calls.get(requestId);
            if (call) dropClaim(call, answer);
            answer.release?.();
            answer.release = null;
            if (saved) await removeFiles(saved);
            throw error;
        }
        const call = calls.get(requestId);
        if (call?.claim === answer) {
            settleCall(call, saved ? { status: "saved", files: saved } : { status: "declined" });
        }
    }

    /** The owner's decision about an answer that may not have reached the agent. */
    async function decideAgain(
        requestId: string,
        answer: Answer,
        type: "resend" | "dismiss",
        callerCtx: ClientContext | undefined,
    ): Promise<void> {
        const { sessionId } = answer;
        const paths = Object.values(chats.getSecretRequest(sessionId, requestId)?.files ?? {});
        const usable = type === "dismiss" || (await files.exist(paths));
        const written = await chats.changeSecretRequest(
            sessionId,
            requestId,
            (item) => {
                if (item.delivery !== "unconfirmed") throw new Error(refusalFor(item));
                const { delivery: _delivery, ...settled } = item;
                if (type === "dismiss") return settled;
                if (usable) {
                    return { ...item, delivery: answer.stopped ? "unconfirmed" : "queued" };
                }
                const { files: _files, ...asked } = settled;
                return { ...asked, status: "pending" };
            },
            callerCtx,
        );
        if (!written) throw new Error(CLOSED);
    }

    async function answer(
        sessionId: string,
        requestId: string,
        reply: unknown,
        callerCtx?: ClientContext,
    ): Promise<void> {
        const { type, values } = readReply(reply);
        const item = chats.getSecretRequest(sessionId, requestId);
        if (!item) throw new Error(CLOSED);
        const own: Answer = { sessionId, stopped: false, release: null };
        answers.add(own);
        try {
            if (type === "resend" || type === "dismiss") {
                await decideAgain(requestId, own, type, callerCtx);
                return;
            }
            if (item.status !== "pending") throw new Error(refusalFor(item));
            const saved =
                type === "save" ? await saveFiles(readSecretValues(item, values)) : undefined;
            await giveAnswer(requestId, own, saved, callerCtx);
        } finally {
            // A claimed one stays until it is handed over: a stop still counts for it.
            if (!own.release) answers.delete(own);
        }
    }

    return {
        request,
        answer,
        hooks: {
            isWaiting: (sessionId) =>
                callsOf(sessionId).some((call) => call.outcome === null && call.claim === null),
            stopRequested: (sessionId) => {
                for (const pending of answers) {
                    if (pending.sessionId === sessionId) pending.stopped = true;
                }
                for (const call of callsOf(sessionId)) endCall(call, "cancelled");
            },
            messageSent: (sessionId) => {
                for (const call of callsOf(sessionId)) endCall(call, "waiting");
            },
            closing: (sessionId) => {
                for (const call of callsOf(sessionId)) endCall(call, "cancelled");
            },
            filesExist: (paths) => files.exist(Object.values(paths)),
        },
    };
}
