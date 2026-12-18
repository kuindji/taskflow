import { describe, expect, test } from "bun:test";
import {
    MSG,
    type AttachmentUploadCreatePayload,
    type AttachmentUploadCreateResponse,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import {
    canSendPrompt,
    createAttachmentDrafts,
    uploadErrorMessage,
    type AttachmentDraft,
    type UploadFn,
} from "./attachment-drafts";

const MiB = 1024 * 1024;

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve: (value: T) => void = () => {};
    let reject: (error: unknown) => void = () => {};
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

interface Reservation {
    payload: AttachmentUploadCreatePayload;
    reply: Deferred<AttachmentUploadCreateResponse>;
}

interface UploadCall {
    url: string;
    body: unknown;
    mimeType: string;
    sizeBytes: number;
    signal: AbortSignal;
    result: Deferred<undefined>;
}

function setup() {
    const reservations: Reservation[] = [];
    const discarded: string[][] = [];
    const uploads: UploadCall[] = [];
    const reconnectHandlers = new Set<() => void>();
    const network = { discardFails: false };
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string, payload: unknown): Promise<TRes> {
            if (type === MSG.ATTACHMENT_UPLOAD_CREATE) {
                const reply = deferred<AttachmentUploadCreateResponse>();
                reservations.push({ payload: payload as AttachmentUploadCreatePayload, reply });
                return reply.promise as Promise<TRes>;
            }
            if (type === MSG.ATTACHMENT_DISCARD) {
                const { attachmentIds } = payload as { attachmentIds: string[] };
                discarded.push(attachmentIds);
                if (network.discardFails) return Promise.reject(new Error("Connection lost"));
                return Promise.resolve({} as TRes);
            }
            return Promise.reject(new Error(`unexpected ${type}`));
        },
        subscribeEvents: () => () => {},
        onReconnect(handler: () => void) {
            reconnectHandlers.add(handler);
            return () => {
                reconnectHandlers.delete(handler);
            };
        },
    };
    const upload: UploadFn = (url, body, mimeType, sizeBytes, signal) => {
        const result = deferred<undefined>();
        uploads.push({ url, body, mimeType, sizeBytes, signal, result });
        return result.promise;
    };
    const drafts = createAttachmentDrafts({
        transport,
        origin: "http://host:1234",
        sessionId: "s1",
        upload,
    });
    const reconnect = async () => {
        for (const handler of [...reconnectHandlers]) handler();
        await flush();
    };
    return { drafts, reservations, discarded, uploads, network, reconnectHandlers, reconnect };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function png(sizeBytes = 1000, name = "a.png") {
    return {
        name,
        mimeType: "image/png",
        sizeBytes,
        body: { bytes: name },
        previewUri: `blob:${name}`,
    };
}

function localIdOf(result: { localId: string } | { error: string }): string {
    if ("error" in result) throw new Error(result.error);
    return result.localId;
}

/** Adds a file and walks it to `ready` with attachment id `id`. */
async function addReady(ctx: ReturnType<typeof setup>, id: string) {
    const localId = localIdOf(ctx.drafts.add(png()));
    const reservation = ctx.reservations.at(-1);
    reservation?.reply.resolve({ attachmentId: id, url: `/api/upload/${id}`, expiresAt: "" });
    await flush();
    ctx.uploads.at(-1)?.result.resolve(undefined);
    await flush();
    return localId;
}

function draftOf(ctx: ReturnType<typeof setup>, localId: string): AttachmentDraft | undefined {
    return ctx.drafts.list().find((d) => d.localId === localId);
}

describe("add validation", () => {
    test("an 11th image is refused", () => {
        const { drafts } = setup();
        for (let i = 0; i < 10; i++) localIdOf(drafts.add(png(1000, `${i}.png`)));
        expect(drafts.add(png())).toEqual({ error: "Up to 10 images per message" });
        expect(drafts.list()).toHaveLength(10);
    });

    test("a TIFF is refused", () => {
        const { drafts, reservations } = setup();
        expect(drafts.add({ ...png(), name: "a.tiff", mimeType: "image/tiff" })).toEqual({
            error: "PNG, JPEG, GIF or WebP only",
        });
        expect(drafts.list()).toHaveLength(0);
        expect(reservations).toHaveLength(0);
    });

    test("a 4 MiB file is refused", () => {
        const { drafts } = setup();
        expect(drafts.add(png(4 * MiB))).toEqual({ error: "Images must be 3.75 MB or smaller" });
    });

    test("a batch over 20 MiB is refused", () => {
        const { drafts } = setup();
        for (let i = 0; i < 5; i++) localIdOf(drafts.add(png(3.5 * MiB, `${i}.png`)));
        expect(drafts.add(png(3.5 * MiB))).toEqual({
            error: "Too much image data for one message",
        });
        expect(drafts.list()).toHaveLength(5);
    });
});

describe("upload lifecycle", () => {
    test("reserves, uploads to the absolute URL, then becomes ready", async () => {
        const ctx = setup();
        const localId = localIdOf(ctx.drafts.add(png(1000)));
        expect(draftOf(ctx, localId)?.state).toBe("uploading");
        expect(ctx.reservations[0]?.payload).toEqual({
            sessionId: "s1",
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: 1000,
        });
        expect(ctx.drafts.readyIds()).toBeNull();
        ctx.reservations[0]?.reply.resolve({
            attachmentId: "att1",
            url: "/api/upload/att1",
            expiresAt: "",
        });
        await flush();
        expect(ctx.uploads[0]?.url).toBe("http://host:1234/api/upload/att1");
        expect(ctx.uploads[0]?.mimeType).toBe("image/png");
        expect(ctx.uploads[0]?.sizeBytes).toBe(1000);
        expect(ctx.uploads[0]?.body).toEqual({ bytes: "a.png" });
        expect(ctx.drafts.readyIds()).toBeNull();
        ctx.uploads[0]?.result.resolve(undefined);
        await flush();
        expect(draftOf(ctx, localId)).toMatchObject({ state: "ready", attachmentId: "att1" });
        expect(ctx.drafts.readyIds()).toEqual(["att1"]);
    });

    test("subscribers hear changes and can unsubscribe", async () => {
        const ctx = setup();
        let calls = 0;
        const off = ctx.drafts.subscribe(() => calls++);
        await addReady(ctx, "att1");
        expect(calls).toBeGreaterThanOrEqual(2);
        off();
        const before = calls;
        ctx.drafts.add(png());
        expect(calls).toBe(before);
    });

    test("a failed upload keeps the draft with its error and retry re-uploads with a fresh URL", async () => {
        const ctx = setup();
        const localId = localIdOf(ctx.drafts.add(png()));
        ctx.reservations[0]?.reply.resolve({
            attachmentId: "att1",
            url: "/api/upload/att1",
            expiresAt: "",
        });
        await flush();
        ctx.uploads[0]?.result.reject(new Error("HTTP 500"));
        await flush();
        expect(draftOf(ctx, localId)).toMatchObject({ state: "failed", error: "HTTP 500" });
        expect(ctx.drafts.readyIds()).toBeNull();
        expect(ctx.discarded.flat()).toContain("att1");

        ctx.drafts.retry(localId);
        expect(draftOf(ctx, localId)?.state).toBe("uploading");
        expect(draftOf(ctx, localId)?.error).toBeUndefined();
        expect(ctx.reservations).toHaveLength(2);
        expect(ctx.uploads).toHaveLength(1);
        ctx.reservations[1]?.reply.resolve({
            attachmentId: "att2",
            url: "/api/upload/att2",
            expiresAt: "",
        });
        await flush();
        expect(ctx.uploads[1]?.url).toBe("http://host:1234/api/upload/att2");
        ctx.uploads[1]?.result.resolve(undefined);
        await flush();
        expect(draftOf(ctx, localId)).toMatchObject({ state: "ready", attachmentId: "att2" });
        expect(ctx.drafts.readyIds()).toEqual(["att2"]);
    });

    test("a failed reservation marks the draft failed", async () => {
        const ctx = setup();
        const localId = localIdOf(ctx.drafts.add(png()));
        ctx.reservations[0]?.reply.reject(new Error("Too many pending uploads"));
        await flush();
        expect(draftOf(ctx, localId)).toMatchObject({
            state: "failed",
            error: "Too many pending uploads",
        });
        expect(ctx.uploads).toHaveLength(0);
    });

    test("clear forgets drafts without discarding them", async () => {
        const ctx = setup();
        await addReady(ctx, "att1");
        ctx.drafts.clear(["att1"]);
        expect(ctx.drafts.list()).toEqual([]);
        expect(ctx.drafts.readyIds()).toEqual([]);
        expect(ctx.discarded).toEqual([]);
    });

    test("clear forgets only the sent drafts and leaves drafts added meanwhile alone", async () => {
        const ctx = setup();
        await addReady(ctx, "att1");
        const late = await addReady(ctx, "att2");
        const uploading = localIdOf(ctx.drafts.add(png(1000, "c.png")));
        ctx.reservations[2]?.reply.resolve({
            attachmentId: "att3",
            url: "/api/upload/att3",
            expiresAt: "",
        });
        await flush();
        const call = ctx.uploads[2];

        ctx.drafts.clear(["att1"]);
        expect(ctx.drafts.list().map((d) => d.localId)).toEqual([late, uploading]);
        expect(draftOf(ctx, late)).toMatchObject({ state: "ready", attachmentId: "att2" });
        expect(call?.signal.aborted).toBe(false);
        expect(ctx.discarded).toEqual([]);
        call?.result.resolve(undefined);
        await flush();
        expect(ctx.drafts.readyIds()).toEqual(["att2", "att3"]);
    });
});

describe("remove", () => {
    test("remove of a ready draft discards it", async () => {
        const ctx = setup();
        const localId = await addReady(ctx, "att1");
        ctx.drafts.remove(localId);
        expect(ctx.drafts.list()).toEqual([]);
        expect(ctx.discarded).toEqual([["att1"]]);
    });

    test("remove before the reservation reply discards the id when it arrives", async () => {
        const ctx = setup();
        const localId = localIdOf(ctx.drafts.add(png()));
        ctx.drafts.remove(localId);
        expect(ctx.drafts.list()).toEqual([]);
        expect(ctx.discarded).toEqual([]);
        ctx.reservations[0]?.reply.resolve({
            attachmentId: "att1",
            url: "/api/upload/att1",
            expiresAt: "",
        });
        await flush();
        expect(ctx.discarded).toEqual([["att1"]]);
        expect(ctx.uploads).toHaveLength(0);
        expect(ctx.drafts.list()).toEqual([]);
    });

    test("remove while the POST is in flight aborts and discards it", async () => {
        const ctx = setup();
        const localId = localIdOf(ctx.drafts.add(png()));
        ctx.reservations[0]?.reply.resolve({
            attachmentId: "att1",
            url: "/api/upload/att1",
            expiresAt: "",
        });
        await flush();
        const call = ctx.uploads[0];
        ctx.drafts.remove(localId);
        expect(call?.signal.aborted).toBe(true);
        expect(ctx.discarded).toEqual([["att1"]]);
        call?.result.resolve(undefined);
        await flush();
        expect(ctx.drafts.list()).toEqual([]);
    });
});

describe("dispose", () => {
    test("aborts in-flight uploads, discards ready drafts, and ignores late results", async () => {
        const ctx = setup();
        await addReady(ctx, "att1");
        const inFlight = localIdOf(ctx.drafts.add(png(1000, "b.png")));
        ctx.reservations[1]?.reply.resolve({
            attachmentId: "att2",
            url: "/api/upload/att2",
            expiresAt: "",
        });
        await flush();
        localIdOf(ctx.drafts.add(png(1000, "c.png")));
        const call = ctx.uploads[1];
        let notified = 0;
        ctx.drafts.subscribe(() => notified++);

        ctx.drafts.dispose();
        expect(call?.signal.aborted).toBe(true);
        expect(ctx.discarded.flat().sort()).toEqual(["att1", "att2"]);
        expect(ctx.drafts.list()).toEqual([]);

        const afterDispose = notified;
        call?.result.resolve(undefined);
        ctx.reservations[2]?.reply.resolve({
            attachmentId: "att3",
            url: "/api/upload/att3",
            expiresAt: "",
        });
        await flush();
        expect(ctx.drafts.list()).toEqual([]);
        expect(notified).toBe(afterDispose);
        expect(ctx.uploads).toHaveLength(2);
        expect(ctx.discarded.flat().sort()).toEqual(["att1", "att2", "att3"]);
        expect(draftOf(ctx, inFlight)).toBeUndefined();
    });

    test("drafts a pending send submitted are dropped but not discarded", async () => {
        const ctx = setup();
        await addReady(ctx, "att1");
        await addReady(ctx, "att2");
        ctx.drafts.submit(["att1"]);
        ctx.drafts.dispose();
        expect(ctx.drafts.list()).toEqual([]);
        expect(ctx.discarded.flat()).toEqual(["att2"]);
    });

    test("released submissions (a failed send) are discarded again", async () => {
        const ctx = setup();
        const localId = await addReady(ctx, "att1");
        await addReady(ctx, "att2");
        const releaseFirst = ctx.drafts.submit(["att1"]);
        ctx.drafts.remove(localId);
        expect(ctx.discarded).toEqual([]);
        const releaseSecond = ctx.drafts.submit(["att2"]);
        releaseSecond();
        releaseFirst();
        ctx.drafts.dispose();
        expect(ctx.discarded.flat()).toEqual(["att2"]);
    });

    test("add after dispose is refused and sends nothing", () => {
        const ctx = setup();
        ctx.drafts.dispose();
        expect(ctx.drafts.add(png())).toEqual({ error: "Attachments are closed" });
        expect(ctx.reservations).toHaveLength(0);
        expect(ctx.drafts.list()).toEqual([]);
    });
});

describe("failed discards", () => {
    test("a failed discard is retried on reconnect, also after dispose, then unsubscribes", async () => {
        const ctx = setup();
        await addReady(ctx, "att1");
        ctx.network.discardFails = true;
        ctx.drafts.dispose();
        await flush();
        expect(ctx.discarded).toEqual([["att1"]]);

        // Still offline: the retry fails and stays queued.
        await ctx.reconnect();
        expect(ctx.discarded).toEqual([["att1"], ["att1"]]);
        expect(ctx.reconnectHandlers.size).toBe(1);

        ctx.network.discardFails = false;
        await ctx.reconnect();
        expect(ctx.discarded).toEqual([["att1"], ["att1"], ["att1"]]);
        expect(ctx.reconnectHandlers.size).toBe(0);
        await ctx.reconnect();
        expect(ctx.discarded).toHaveLength(3);
    });
});

describe("canSendPrompt", () => {
    const draft = (state: AttachmentDraft["state"]): AttachmentDraft => ({
        localId: "l",
        name: "a.png",
        mimeType: "image/png",
        sizeBytes: 1,
        previewUri: "",
        state,
    });

    test("needs text or ready drafts, and every draft ready", () => {
        expect(canSendPrompt("", [draft("ready")])).toBe(true);
        expect(canSendPrompt("", [])).toBe(false);
        expect(canSendPrompt("   ", [])).toBe(false);
        expect(canSendPrompt("hi", [])).toBe(true);
        expect(canSendPrompt("hi", [draft("uploading")])).toBe(false);
        expect(canSendPrompt("hi", [draft("failed")])).toBe(false);
    });
});

describe("uploadErrorMessage", () => {
    test("names the statuses the upload route answers, and the code otherwise", () => {
        expect(uploadErrorMessage(404)).toBe("Upload expired, retry");
        expect(uploadErrorMessage(409)).toBe("Upload expired, retry");
        expect(uploadErrorMessage(413)).toBe("Image is too large");
        expect(uploadErrorMessage(503)).toBe("Backend is busy, retry");
        expect(uploadErrorMessage(507)).toBe("Backend disk is full");
        expect(uploadErrorMessage(500)).toBe("Upload failed (500)");
    });
});
