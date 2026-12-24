import { describe, expect, spyOn, test } from "bun:test";
import { SDK_MAX_QUEUE_BYTES, type SdkSessionPromptResponse } from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";
import type { ClientContext } from "../../ws/router";
import { createBroadcastService } from "../broadcast-service";

type Disposition = SdkSessionPromptResponse["disposition"];

interface FakeChat {
    /** Starting or closing: not live, but listed. */
    starting?: boolean;
    closing?: boolean;
    internal?: boolean;
    startedBy?: string;
    queueHeld?: boolean;
    send?: () => Promise<Disposition>;
}

const DESKTOP: ClientContext = { clientId: "ui", principal: "local" };
const PHONE: ClientContext = { clientId: "m", principal: "mobile", mobileSessionId: "mob-1" };

function setup(
    chats: Record<string, FakeChat>,
    opts: {
        resuming?: string[];
        hidden?: string[];
        sendingHeld?: boolean;
        findLabel?: (sessionId: string) => Promise<string | null>;
    } = {},
) {
    const sends: { sessionId: string; text: string; opts: unknown }[] = [];
    const service = createBroadcastService({
        chats: {
            // Like the manager's, without internal chats.
            listActivity: () =>
                Object.entries(chats)
                    .filter(([, chat]) => !chat.internal)
                    .map(([sessionId, { starting, closing, queueHeld }]) => ({
                        sessionId,
                        state: starting || closing ? ("starting" as const) : null,
                        queueHeld: queueHeld ?? false,
                    })),
            isLive: (id) => id in chats && !chats[id].starting,
            isClosing: (id) => chats[id]?.closing ?? false,
            isInternal: (id) => chats[id]?.internal ?? false,
            getStartedBy: (id) => chats[id]?.startedBy ?? null,
            isSendingHeld: () => opts.sendingHeld ?? false,
            sendPrompt: async (sessionId, text, _ctx, sendOpts) => {
                sends.push({ sessionId, text, opts: sendOpts });
                const disposition = (await chats[sessionId].send?.()) ?? "started";
                return { success: true, disposition };
            },
        },
        listResuming: () => opts.resuming ?? [],
        isMobileEligible: async (id) => !opts.hidden?.includes(id),
        findLabel: opts.findLabel ?? (async (id) => `Chat ${id}`),
        confirmTimeoutMs: 20,
    });
    const broadcast = (text = "stop", broadcastId = "b-1", ctx = DESKTOP) =>
        service.broadcast({ broadcastId, text }, ctx);
    return { service, sends, broadcast, sentTo: () => sends.map((send) => send.sessionId) };
}

describe("who gets a broadcast", () => {
    test("every live chat, with the text untouched and ahead of its queue", async () => {
        const { service, sends, broadcast } = setup({ a: {}, b: {} });
        expect(await service.countTargets(DESKTOP)).toBe(2);
        await broadcast("  stop\nnow ");
        const opts = { mode: "steer", ahead: true };
        expect(sends).toEqual([
            { sessionId: "a", text: "  stop\nnow ", opts },
            { sessionId: "b", text: "  stop\nnow ", opts },
        ]);
    });

    test("not a chat whose starter gets it, but one whose starter doesn't", async () => {
        const { service, broadcast, sentTo } = setup({
            lead: {},
            helper: { startedBy: "lead" },
            chained: { startedBy: "gone" },
            leaving: { closing: true },
            left: { startedBy: "leaving" },
            schedule: { internal: true },
            scheduled: { startedBy: "schedule" },
        });
        expect(await service.countTargets(DESKTOP)).toBe(4);
        await broadcast();
        expect(sentTo()).toEqual(["lead", "chained", "left", "scheduled"]);
    });

    test("names chats that are still starting once, and leaves out closing and closed ones", async () => {
        const { service, sentTo, broadcast } = setup(
            { a: {}, back: { starting: true }, leaving: { closing: true, starting: true } },
            {
                resuming: ["a", "back", "later", "leaving", "closed"],
                findLabel: async (id) => (id === "closed" ? null : `Chat ${id}`),
            },
        );
        expect(await service.countTargets(DESKTOP)).toBe(1);
        const result = await broadcast();
        expect(sentTo()).toEqual(["a"]);
        const error = "It was still starting.";
        expect(result.failed).toEqual([
            { sessionId: "back", label: "Chat back", error },
            { sessionId: "later", label: "Chat later", error },
        ]);
    });

    test("a phone reaches and sees only the chats it may open", async () => {
        const { service, broadcast, sentTo } = setup(
            { a: {}, b: {}, c: { starting: true } },
            { hidden: ["b", "c"] },
        );
        expect(await service.countTargets(PHONE)).toBe(1);
        const result = await broadcast("stop", "b-1", PHONE);
        expect(sentTo()).toEqual(["a"]);
        expect(result.failed).toEqual([]);
    });
});

describe("what a broadcast reports", () => {
    test("each outcome, and one failure doesn't stop the others", async () => {
        const { broadcast } = setup({
            idle: {},
            working: { send: async () => "steered" },
            waiting: { send: async () => "queued" },
            paused: { send: async () => "queued", queueHeld: true },
            broken: {
                send: () => Promise.reject(new Error("The agent has exited")),
            },
        });
        expect(await broadcast()).toEqual({
            sent: 2,
            queued: 1,
            restarting: false,
            paused: [{ sessionId: "paused", label: "Chat paused" }],
            failed: [{ sessionId: "broken", label: "Chat broken", error: "The agent has exited" }],
        });
    });

    test("a chat that doesn't confirm in time", async () => {
        const { broadcast } = setup({ a: {}, stuck: { send: () => new Promise(() => {}) } });
        const result = await broadcast();
        expect(result.sent).toBe(1);
        expect(result.failed).toEqual([
            {
                sessionId: "stuck",
                label: "Chat stuck",
                error: "It didn't confirm in time and may still get the message.",
            },
        ]);
    });

    test("that Taskflow is about to restart", async () => {
        const { broadcast } = setup({ a: { send: async () => "queued" } }, { sendingHeld: true });
        expect(await broadcast()).toMatchObject({ queued: 1, restarting: true });
    });

    test("a chat without its name when that can't be found out in time", async () => {
        const broken = { send: () => Promise.reject(new Error("no")) };
        for (const findLabel of [
            () => Promise.reject(new Error("disk")),
            () => new Promise<null>(() => {}),
            async () => null,
        ]) {
            const { broadcast, sends } = setup({ a: {}, broken }, { findLabel });
            const result = await broadcast();
            expect(result.failed).toEqual([{ sessionId: "broken", label: "Chat", error: "no" }]);
            expect(await broadcast()).toEqual(result);
            expect(sends).toHaveLength(2);
        }
    });
});

describe("a repeated broadcast", () => {
    test("reaches each chat once, also while the first is running", async () => {
        const { broadcast, sends } = setup({ a: {}, b: {} });
        const [first, second] = await Promise.all([broadcast(), broadcast()]);
        expect(second).toEqual(first);
        expect(await broadcast()).toEqual(first);
        expect(sends).toHaveLength(2);
        await broadcast("something else", "b-2");
        expect(sends).toHaveLength(4);
    });

    test("reaches each chat once, also when the owner retries hours later", async () => {
        const now = spyOn(Date, "now").mockReturnValue(0);
        try {
            const { broadcast, sends } = setup({ a: {} });
            await broadcast();
            now.mockReturnValue(12 * 60 * 60_000);
            await broadcast();
            expect(sends).toHaveLength(1);
        } finally {
            now.mockRestore();
        }
    });

    test("is refused with another text", async () => {
        const { broadcast, sends } = setup({ a: {} });
        await broadcast();
        await expectRejects(broadcast("changed"));
        expect(sends).toHaveLength(1);
    });
});

test("an unusable request sends nothing", async () => {
    const { broadcast, sends } = setup({ a: {} });
    await expectRejects(broadcast(" \n"), "Message is empty");
    await expectRejects(broadcast("é".repeat(SDK_MAX_QUEUE_BYTES / 2 + 1)), "Message is too long");
    await expectRejects(broadcast("stop", ""), "Invalid broadcastId");
    expect(sends).toEqual([]);
});
