import { describe, expect, test } from "bun:test";
import { FORCE_STOP_AFTER_MS, type AttachmentDraft } from "@taskflow/session-ui/core";

import {
    canSendComposer,
    composerMode,
    sendComposer,
    type ComposerStopState,
} from "./composer-state";

const IDLE: ComposerStopState = {
    interruptedTurnKey: null,
    interruptedAt: null,
    forceSentTurnKey: null,
};

describe("composerMode", () => {
    test("no turn is none, whatever the stop state", () => {
        expect(composerMode(null, IDLE, 0)).toBe("none");
        expect(composerMode(null, { ...IDLE, interruptedTurnKey: "A", interruptedAt: 0 }, 5)).toBe(
            "none",
        );
    });
    test("a turn that wasn't interrupted is interrupt", () => {
        expect(composerMode("A", IDLE, 0)).toBe("interrupt");
    });
    test("interrupting until FORCE_STOP_AFTER_MS, then force-stop at the exact boundary", () => {
        const stop = { ...IDLE, interruptedTurnKey: "A", interruptedAt: 1000 };
        expect(composerMode("A", stop, 1000)).toBe("interrupting");
        expect(composerMode("A", stop, 1000 + FORCE_STOP_AFTER_MS - 1)).toBe("interrupting");
        expect(composerMode("A", stop, 1000 + FORCE_STOP_AFTER_MS)).toBe("force-stop");
    });
    test("after force stop it is stopping until the turn ends", () => {
        const stop = { interruptedTurnKey: "A", interruptedAt: 0, forceSentTurnKey: "A" };
        expect(composerMode("A", stop, 99_999)).toBe("stopping");
        expect(composerMode(null, stop, 99_999)).toBe("none");
    });
    test("a new turn from the desktop starts at interrupt again", () => {
        const stop = { interruptedTurnKey: "A", interruptedAt: 0, forceSentTurnKey: null };
        expect(composerMode("B", stop, 3000)).toBe("interrupt");
        expect(composerMode("B", stop, 11_000)).toBe("interrupt");
        const forced = { interruptedTurnKey: "A", interruptedAt: 0, forceSentTurnKey: "A" };
        expect(composerMode("B", forced, 3000)).toBe("interrupt");
    });
});

describe("canSendComposer", () => {
    const draft = (state: AttachmentDraft["state"]): AttachmentDraft => ({
        localId: "l1",
        name: "a.jpg",
        mimeType: "image/jpeg",
        sizeBytes: 1,
        previewUri: "file:///a.jpg",
        state,
        ...(state === "ready" ? { attachmentId: "att1" } : {}),
    });
    const base = { text: "", drafts: [], preparing: false, sending: false, closed: false };

    test("Send is disabled while a draft uploads", () => {
        expect(canSendComposer({ ...base, text: "hi", drafts: [draft("uploading")] })).toBe(false);
    });
    test("Send is enabled with empty text and one ready image", () => {
        expect(canSendComposer({ ...base, drafts: [draft("ready")] })).toBe(true);
    });
    test("Send is disabled while a pick is being prepared", () => {
        expect(canSendComposer({ ...base, text: "hi", preparing: true })).toBe(false);
    });
    test("Send is disabled while sending, when closed, and with nothing to send", () => {
        expect(canSendComposer({ ...base, text: "hi", sending: true })).toBe(false);
        expect(canSendComposer({ ...base, text: "hi", closed: true })).toBe(false);
        expect(canSendComposer({ ...base, text: "  " })).toBe(false);
        expect(canSendComposer({ ...base, text: "hi" })).toBe(true);
    });
});

describe("sendComposer", () => {
    function harness(readyIds: string[] | null) {
        const prompts: [string, string[]][] = [];
        const sent: string[][] = [];
        return {
            prompts,
            sent,
            deps: (text: string) => ({
                text,
                readyIds: () => readyIds,
                sendPrompt: async (prompt: string, ids: string[]) => {
                    prompts.push([prompt, ids]);
                },
                onSent: (ids: string[]) => sent.push(ids),
            }),
        };
    }

    test("an image alone is sent with empty text, once", async () => {
        const h = harness(["att1"]);
        expect(await sendComposer(h.deps("   "))).toBe(true);
        expect(h.prompts).toEqual([["", ["att1"]]]);
        expect(h.sent).toEqual([["att1"]]);
    });
    test("text is trimmed and sent with no attachments", async () => {
        const h = harness([]);
        expect(await sendComposer(h.deps("  hi \n"))).toBe(true);
        expect(h.prompts).toEqual([["hi", []]]);
        expect(h.sent).toEqual([[]]);
    });
    test("drafts that aren't ready send nothing", async () => {
        const h = harness(null);
        expect(await sendComposer(h.deps("hi"))).toBe(false);
        expect(h.prompts).toEqual([]);
        expect(h.sent).toEqual([]);
    });
    test("no text and no images send nothing", async () => {
        const h = harness([]);
        expect(await sendComposer(h.deps(" "))).toBe(false);
        expect(h.prompts).toEqual([]);
    });
    test("a failed send propagates and claims nothing", async () => {
        const sent: string[][] = [];
        const send = sendComposer({
            text: "hi",
            readyIds: () => ["att1"],
            sendPrompt: () => Promise.reject(new Error("offline")),
            onSent: (ids) => sent.push(ids),
        });
        const error = await send.then(
            () => null,
            (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof Error ? error.message : "").toBe("offline");
        expect(sent).toEqual([]);
    });
});
