import { describe, expect, test } from "bun:test";
import {
    FORCE_STOP_AFTER_MS,
    createAttachmentDrafts,
    type AttachmentDraft,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { MSG, type AttachmentUploadCreateResponse } from "@taskflow/shared";

import {
    attachPhotos,
    canSendComposer,
    composerMode,
    draftTypedSince,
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
                submit: () => () => {},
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
    test("a failed send propagates, claims nothing, and releases its submission", async () => {
        const sent: string[][] = [];
        let released = 0;
        const send = sendComposer({
            text: "hi",
            readyIds: () => ["att1"],
            submit: () => () => released++,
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
        expect(released).toBe(1);
    });
    test("a dispose while the send is pending discards nothing it submitted", async () => {
        const discarded: string[][] = [];
        const transport: SdkTransport = {
            sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
                if (type === MSG.ATTACHMENT_UPLOAD_CREATE) {
                    const reply: AttachmentUploadCreateResponse = {
                        attachmentId: "att1",
                        url: "/api/upload/att1",
                        expiresAt: "",
                    };
                    return Promise.resolve(reply as TRes);
                }
                if (type === MSG.ATTACHMENT_DISCARD) {
                    discarded.push((payload as { attachmentIds: string[] }).attachmentIds);
                }
                return Promise.resolve({} as TRes);
            },
            subscribeEvents: () => () => {},
        };
        const drafts = createAttachmentDrafts({
            transport,
            origin: "http://host:1",
            sessionId: "s1",
            upload: async () => {},
        });
        drafts.add({
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: 10,
            body: "file:///a.png",
            previewUri: "file:///a.png",
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(drafts.readyIds()).toEqual(["att1"]);

        let finishSend: () => void = () => {};
        const send = sendComposer({
            text: "",
            readyIds: drafts.readyIds,
            submit: drafts.submit,
            sendPrompt: () =>
                new Promise<void>((resolve) => {
                    finishSend = resolve;
                }),
            onSent: (ids) => drafts.clear(ids),
        });
        drafts.dispose();
        finishSend();
        expect(await send).toBe(true);
        expect(discarded).toEqual([]);
    });
});

test("a draft keeps only what was typed while its message went out", () => {
    expect(draftTypedSince("first", "first")).toBe("");
    expect(draftTypedSince("first second", "first")).toBe("second");
    expect(draftTypedSince("other", "first")).toBeNull();
    // Only an image went out.
    expect(draftTypedSince("typed since", "")).toBeNull();
});

describe("attachPhotos", () => {
    type Asset = { uri: string; fileName?: string | null };
    type Launched = { canceled: true } | { canceled: false; assets: Asset[] };

    function setup() {
        const log: string[] = [];
        const added: string[] = [];
        const discarded: string[] = [];
        let launches = 0;
        let resolveLaunch: (result: Launched | PromiseLike<Launched>) => void = () => {};
        const attaching = { current: false };
        const session = {
            beginPreparing() {
                log.push("begin");
                return () => log.push("release");
            },
            addFile(file: { uri: string }) {
                added.push(file.uri);
                return { localId: file.uri };
            },
        };
        const run = () =>
            attachPhotos<Asset>({
                attaching,
                session,
                launch: () => {
                    launches++;
                    log.push("launch");
                    return new Promise<Launched>((resolve) => (resolveLaunch = resolve));
                },
                prepare: async (asset) => {
                    log.push(`prepare ${asset.uri}`);
                    return asset.uri.endsWith("bad")
                        ? { error: "Couldn't read it", temporaries: ["file:///tmp"] }
                        : {
                              uri: asset.uri,
                              name: "a.jpg",
                              mimeType: "image/jpeg",
                              sizeBytes: 1,
                              temporaries: [],
                          };
                },
                discard: (uri) => discarded.push(uri),
            });
        return {
            log,
            added,
            discarded,
            attaching,
            run,
            launches: () => launches,
            finishLaunch: (result: Launched | PromiseLike<Launched>) => resolveLaunch(result),
        };
    }

    test("preparing holds from before the picker opens until the last pick is added", async () => {
        const h = setup();
        const done = h.run();
        expect(h.log).toEqual(["begin", "launch"]);
        h.finishLaunch({ canceled: false, assets: [{ uri: "file:///a" }, { uri: "file:///b" }] });
        expect(await done).toEqual([]);
        expect(h.log).toEqual([
            "begin",
            "launch",
            "prepare file:///a",
            "prepare file:///b",
            "release",
        ]);
        expect(h.added).toEqual(["file:///a", "file:///b"]);
    });

    test("a second press while a batch runs does nothing", async () => {
        const h = setup();
        const first = h.run();
        expect(await h.run()).toBeNull();
        expect(h.launches()).toBe(1);
        h.finishLaunch({ canceled: true });
        expect(await first).toBeNull();
        expect(h.log).toEqual(["begin", "launch", "release"]);
        expect(h.attaching.current).toBe(false);
        void h.run();
        expect(h.launches()).toBe(2);
    });

    test("a pick that can't be prepared is listed and its files discarded", async () => {
        const h = setup();
        const done = h.run();
        h.finishLaunch({ canceled: false, assets: [{ uri: "file:///bad", fileName: "x.heic" }] });
        expect(await done).toEqual(["x.heic: Couldn't read it"]);
        expect(h.discarded).toEqual(["file:///tmp", "file:///bad"]);
        expect(h.log.at(-1)).toBe("release");
    });

    test("a picker failure is listed and releases preparing", async () => {
        const h = setup();
        const done = h.run();
        h.finishLaunch(Promise.reject(new Error("denied")));
        expect(await done).toEqual(["denied"]);
        expect(h.log).toEqual(["begin", "launch", "release"]);
        expect(h.attaching.current).toBe(false);
    });
});
