import {
    SDK_MAX_QUEUE_BYTES,
    type SdkBroadcastPayload,
    type SdkBroadcastResponse,
} from "@taskflow/shared";
import type { ClientContext } from "../ws/router";
import { assertLaunchKey, createLaunchDedupe, launchScope } from "./launch-dedupe";
import type { ChatActivity, SdkSessionManager } from "./sdk/sdk-session-manager";

/** Well below the 30 s after which the apps give up on a request. */
const CONFIRM_TIMEOUT_MS = 15_000;

interface BroadcastServiceDeps {
    chats: Pick<
        SdkSessionManager,
        "isLive" | "isClosing" | "isInternal" | "getStartedBy" | "isSendingHeld" | "sendPrompt"
    > & {
        listActivity(): Pick<ChatActivity, "sessionId" | "state" | "queueHeld">[];
    };
    /** The chats that the last restart has yet to resume. */
    listResuming: () => string[];
    isMobileEligible: (sessionId: string) => Promise<boolean>;
    /** Null when there is no such chat any more. */
    findLabel: (sessionId: string) => Promise<string | null>;
    confirmTimeoutMs?: number;
}

interface BroadcastService {
    /** How many chats would get a message now. */
    countTargets(ctx: ClientContext): Promise<number>;
    broadcast(payload: SdkBroadcastPayload, ctx: ClientContext): Promise<SdkBroadcastResponse>;
}

/** Hands one message of the owner to every running chat they can see. */
function createBroadcastService(deps: BroadcastServiceDeps): BroadcastService {
    const { chats } = deps;
    const confirmTimeoutMs = deps.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS;
    const broadcasts = createLaunchDedupe<SdkBroadcastResponse>({
        // The owner may press Send again long after a lost reply.
        ttlMs: 24 * 60 * 60_000,
        maxEntries: 50,
    });

    const isRunning = (sessionId: string) => chats.isLive(sessionId) && !chats.isClosing(sessionId);

    /** The chat that started this one gets the message too, and passes it on. */
    function hasMessenger(sessionId: string): boolean {
        const starter = chats.getStartedBy(sessionId);
        // A scheduled run is internal: it gets no broadcasts.
        return starter !== null && isRunning(starter) && !chats.isInternal(starter);
    }

    async function reachable(sessionIds: string[], ctx: ClientContext): Promise<string[]> {
        const own = sessionIds.filter((id) => !hasMessenger(id));
        if (ctx.principal !== "mobile") return own;
        const eligible = await Promise.all(own.map((id) => deps.isMobileEligible(id)));
        return own.filter((_, index) => eligible[index]);
    }

    const listTargets = (ctx: ClientContext) =>
        reachable(
            chats
                .listActivity()
                .map(({ sessionId }) => sessionId)
                .filter(isRunning),
            ctx,
        );

    function listStarting(ctx: ClientContext): Promise<string[]> {
        const starting = chats
            .listActivity()
            .filter(({ state }) => state === "starting")
            .map(({ sessionId }) => sessionId);
        const ids = new Set([...starting, ...deps.listResuming()]);
        return reachable(
            [...ids].filter((id) => !chats.isLive(id) && !chats.isClosing(id)),
            ctx,
        );
    }

    async function send(text: string, ctx: ClientContext): Promise<SdkBroadcastResponse> {
        const [targets, starting] = await Promise.all([listTargets(ctx), listStarting(ctx)]);

        // From here on nothing may reject: a failed broadcast is forgotten, and a retry
        // would send it to every chat again.
        const { promise: late, resolve: expire } = Promise.withResolvers<"late">();
        const timer = setTimeout(() => expire("late"), confirmTimeoutMs);
        const lookUpLabel = (sessionId: string): Promise<string | null> =>
            Promise.race([deps.findLabel(sessionId).catch(() => "Chat"), late.then(() => "Chat")]);
        const sendTo = async (sessionId: string) => {
            const label = lookUpLabel(sessionId);
            const outcome = await Promise.race([
                chats
                    .sendPrompt(sessionId, text, ctx, { mode: "steer", ahead: true })
                    .then(({ disposition }) => ({ disposition }))
                    .catch((error: unknown) => ({
                        error: error instanceof Error ? error.message : String(error),
                    })),
                late.then(() => ({
                    error: "It didn't confirm in time and may still get the message.",
                })),
            ]);
            return { sessionId, label: (await label) ?? "Chat", outcome };
        };
        const [sends, missed] = await Promise.all([
            Promise.all(targets.map(sendTo)),
            Promise.all(
                starting.map(async (sessionId) => ({
                    sessionId,
                    label: await lookUpLabel(sessionId),
                })),
            ),
        ]);
        clearTimeout(timer);

        const result: SdkBroadcastResponse = {
            sent: 0,
            queued: 0,
            restarting: chats.isSendingHeld(),
            paused: [],
            failed: [],
        };
        const onHold = new Set(
            chats
                .listActivity()
                .filter(({ queueHeld }) => queueHeld)
                .map(({ sessionId }) => sessionId),
        );
        for (const { sessionId, label, outcome } of sends) {
            if ("error" in outcome) {
                result.failed.push({ sessionId, label, error: outcome.error });
            } else if (outcome.disposition !== "queued") result.sent += 1;
            else if (onHold.has(sessionId)) result.paused.push({ sessionId, label });
            else result.queued += 1;
        }
        for (const { sessionId, label } of missed) {
            // The owner closed it before its turn to be resumed came.
            if (label === null) continue;
            result.failed.push({ sessionId, label, error: "It was still starting." });
        }
        return result;
    }

    return {
        countTargets: async (ctx) => (await listTargets(ctx)).length,

        async broadcast({ broadcastId, text }, ctx) {
            assertLaunchKey(broadcastId, "broadcastId");
            if (typeof text !== "string" || text.trim() === "") throw new Error("Message is empty");
            if (Buffer.byteLength(text, "utf-8") > SDK_MAX_QUEUE_BYTES) {
                throw new Error("Message is too long");
            }
            return broadcasts.run(`${launchScope(ctx)}:${broadcastId}`, text, () =>
                send(text, ctx),
            );
        },
    };
}

export { createBroadcastService };
export type { BroadcastService };
