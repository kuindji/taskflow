import { describe, expect, test } from "bun:test";
import {
    createAttachmentDrafts,
    type SdkTransport,
    type UploadFn,
} from "@taskflow/session-ui/core";
import { MSG, type AttachmentUploadCreateResponse } from "@taskflow/shared";

import { createAttachmentDraftsRegistry, type DraftsTarget } from "./attachment-drafts-registry";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup() {
    const discarded: string[] = [];
    const signals: AbortSignal[] = [];
    const finishUploads: (() => void)[] = [];
    let created = 0;
    let reservations = 0;
    const transport: SdkTransport = {
        sendRequest<TRes>(type: string): Promise<TRes> {
            if (type === MSG.ATTACHMENT_UPLOAD_CREATE) {
                const id = `pending-${++reservations}`;
                const reply: AttachmentUploadCreateResponse = {
                    attachmentId: id,
                    url: `/api/media/upload/${id}`,
                    expiresAt: "",
                };
                return Promise.resolve(reply as TRes);
            }
            return Promise.resolve({} as TRes);
        },
        subscribeEvents: () => () => {},
    };
    const upload: UploadFn = (_url, _body, _mimeType, _sizeBytes, signal) => {
        signals.push(signal);
        return new Promise<void>((resolve) => finishUploads.push(resolve));
    };
    const registry = createAttachmentDraftsRegistry({
        create: (target) => {
            created++;
            return createAttachmentDrafts({ ...target, upload });
        },
        discardFile: (uri) => discarded.push(uri),
    });
    const target: DraftsTarget = { transport, origin: "http://host:1", sessionId: "s1" };
    const file = (uri: string) => ({ uri, name: "a.jpg", mimeType: "image/jpeg", sizeBytes: 10 });
    return {
        registry,
        target,
        transport,
        file,
        discarded,
        signals,
        finishUploads,
        created: () => created,
    };
}

function localIdOf(result: { localId: string } | { error: string }): string {
    if ("error" in result) throw new Error(result.error);
    return result.localId;
}

describe("attachment drafts registry", () => {
    test("one controller per session while its target is the same", () => {
        const h = setup();
        const a = h.registry.forSession("k1", h.target);
        expect(h.registry.forSession("k1", { ...h.target })).toBe(a);
        expect(h.registry.peek("k1")).toBe(a);
        expect(h.registry.peek("k2")).toBeNull();
        expect(h.created()).toBe(1);
    });

    test("drafts cleared on machine switch", async () => {
        const h = setup();
        const session = h.registry.forSession("k1", h.target);
        session.addFile(h.file("file:///a.jpg"), ["file:///a-big.png"]);
        await flush();
        expect(h.signals).toHaveLength(1);

        h.registry.disposeAll();
        expect(h.signals[0]?.aborted).toBe(true);
        expect(session.drafts.list()).toEqual([]);
        expect(h.discarded.sort()).toEqual(["file:///a-big.png", "file:///a.jpg"]);
        expect(h.registry.peek("k1")).toBeNull();

        const fresh = h.registry.forSession("k1", h.target);
        expect(fresh).not.toBe(session);
        expect(fresh.drafts.list()).toEqual([]);
        expect(h.created()).toBe(2);
    });

    test("a different target disposes the old controller first", async () => {
        const h = setup();
        const old = h.registry.forSession("k1", h.target);
        old.addFile(h.file("file:///a.jpg"));
        await flush();
        const next = h.registry.forSession("k1", { ...h.target, origin: "http://host:2" });
        expect(next).not.toBe(old);
        expect(h.signals[0]?.aborted).toBe(true);
        expect(h.discarded).toEqual(["file:///a.jpg"]);
        expect(old.addFile(h.file("file:///b.jpg"))).toEqual({ error: "Attachments are closed" });
        expect(h.discarded).toEqual(["file:///a.jpg", "file:///b.jpg"]);
    });

    test("a file the drafts refuse is discarded at once, with its extras", () => {
        const h = setup();
        const session = h.registry.forSession("k1", h.target);
        const result = session.addFile(
            { uri: "file:///a.heic", name: "a.heic", mimeType: "image/heic", sizeBytes: 10 },
            ["file:///tmp.png"],
        );
        expect(result).toEqual({ error: "PNG, JPEG, GIF or WebP only" });
        expect(h.discarded).toEqual(["file:///a.heic", "file:///tmp.png"]);
    });

    test("removing a draft discards its files", async () => {
        const h = setup();
        const session = h.registry.forSession("k1", h.target);
        const a = localIdOf(session.addFile(h.file("file:///a.jpg"), ["file:///a.png"]));
        session.addFile(h.file("file:///b.jpg"));
        await flush();
        session.drafts.remove(a);
        expect(h.discarded).toEqual(["file:///a.jpg", "file:///a.png"]);
    });

    test("clearing the sent drafts discards their files; drafts added meanwhile stay", async () => {
        const h = setup();
        const session = h.registry.forSession("k1", h.target);
        session.addFile(h.file("file:///a.jpg"));
        await flush();
        h.finishUploads[0]?.();
        await flush();
        const ids = session.drafts.readyIds();
        expect(ids).toEqual(["pending-1"]);
        session.addFile(h.file("file:///b.jpg"));
        session.drafts.clear(ids ?? []);
        expect(h.discarded).toEqual(["file:///a.jpg"]);
        expect(session.drafts.list().map((draft) => draft.previewUri)).toEqual(["file:///b.jpg"]);
    });

    test("preparing is counted, notifies, and its release is idempotent and inert after dispose", () => {
        const h = setup();
        const session = h.registry.forSession("k1", h.target);
        let notified = 0;
        session.subscribe(() => notified++);
        const first = session.beginPreparing();
        const second = session.beginPreparing();
        expect(session.preparing()).toBe(true);
        first();
        first();
        expect(session.preparing()).toBe(true);
        second();
        expect(session.preparing()).toBe(false);
        expect(notified).toBe(4);

        const late = session.beginPreparing();
        h.registry.disposeAll();
        const before = notified;
        late();
        expect(notified).toBe(before);
    });

    test("disposeAll sends the discards for ready and pending drafts before returning", async () => {
        const h = setup();
        const sent: { type: string; payload: unknown }[] = [];
        const sendRequest = h.transport.sendRequest;
        h.transport.sendRequest = <TRes>(type: string, payload: unknown): Promise<TRes> => {
            sent.push({ type, payload });
            return sendRequest<TRes>(type, payload);
        };
        const session = h.registry.forSession("k1", h.target);
        session.addFile(h.file("file:///a.jpg"));
        session.addFile(h.file("file:///b.jpg"));
        await flush();
        h.finishUploads[0]?.();
        await flush();
        expect(session.drafts.readyIds()).toBeNull();

        h.registry.disposeAll();
        expect(sent.filter((request) => request.type === MSG.ATTACHMENT_DISCARD)).toEqual([
            {
                type: MSG.ATTACHMENT_DISCARD,
                payload: { sessionId: "s1", attachmentIds: ["pending-1", "pending-2"] },
            },
        ]);
    });

    test("disposeSession disposes and forgets only that session", async () => {
        const h = setup();
        const one = h.registry.forSession("k1", h.target);
        const two = h.registry.forSession("k2", { ...h.target, sessionId: "s2" });
        one.addFile(h.file("file:///a.jpg"));
        two.addFile(h.file("file:///b.jpg"));
        await flush();

        h.registry.disposeSession("k1");
        expect(h.signals[0]?.aborted).toBe(true);
        expect(h.signals[1]?.aborted).toBe(false);
        expect(h.discarded).toEqual(["file:///a.jpg"]);
        expect(one.drafts.list()).toEqual([]);
        expect(h.registry.peek("k1")).toBeNull();
        expect(h.registry.peek("k2")).toBe(two);
        expect(two.drafts.list()).toHaveLength(1);
    });

    test("disposeSession of an unknown key does nothing", () => {
        const h = setup();
        const one = h.registry.forSession("k1", h.target);
        h.registry.disposeSession("nope");
        expect(h.registry.peek("k1")).toBe(one);
        expect(h.discarded).toEqual([]);
    });

    test("subscribers hear draft changes", () => {
        const h = setup();
        const session = h.registry.forSession("k1", h.target);
        let notified = 0;
        session.subscribe(() => notified++);
        session.addFile(h.file("file:///a.jpg"));
        expect(notified).toBeGreaterThan(0);
    });
});
