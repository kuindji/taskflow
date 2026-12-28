import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, rm, writeFile } from "fs/promises";
import { join } from "path";
import {
    MEDIA_LIMITS,
    MSG,
    type AttachmentUploadCreateResponse,
    type MediaUrlCreateResponse,
    type SessionCreateResponse,
    type SessionRef,
    type Task,
} from "@taskflow/shared";
import { TestRouter } from "../../../tests/test-router";
import { expectRejects } from "../../../tests/expect-rejects";
import {
    createSdkSessionHarness,
    type FakePtyManager,
    type FakeSdkDriver,
} from "../../../tests/fake-sdk";
import type { TaskStore } from "../../services/task-store";
import type { createSessionLifecycle } from "../../services/session-lifecycle";
import type { SdkSessionManager } from "../../services/sdk/sdk-session-manager";
import type { PtyManager } from "../../services/pty-manager";
import {
    createMediaAccess,
    mediaSessionHooks,
    type MediaAccess,
} from "../../services/media/media-access";
import { createMediaStore, type MediaStore } from "../../services/media/media-store";
import { createToolImageSink, toolOutputImageLookup } from "../../services/media/tool-images";
import { createPayloadSigner } from "../../services/media/payload-signer";
import { createAttachmentStore, type AttachmentStore } from "../../services/media/attachments";
import type { ClientContext } from "../../ws/router";
import { registerSessionHandlers } from "../session";

const MOBILE: ClientContext = { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" };

/** A PNG header: signature + IHDR with the given size. */
function png(width: number, height: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const data = new DataView(bytes.buffer);
    data.setUint32(8, 13);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    data.setUint32(16, width);
    data.setUint32(20, height);
    return bytes;
}

describe("MEDIA_URL_CREATE", () => {
    let tempDir: string;
    let projectPath: string;
    let store: TaskStore;
    let lifecycle: ReturnType<typeof createSessionLifecycle>;
    let sdkManager: SdkSessionManager;
    let ptyManager: FakePtyManager;
    let router: TestRouter;
    let mobileEnabled: boolean;
    let pairings: Set<string>;
    let task: Task;
    let imagePath: string;
    let mediaAccess: MediaAccess;
    let mediaStore: MediaStore;
    let driver: FakeSdkDriver;

    beforeEach(async () => {
        const h = await createSdkSessionHarness("taskflow-session-media-", {
            // The store is created below, before any session launches.
            mediaSinkFor: (sessionId) => createToolImageSink(mediaStore, sessionId),
        });
        ({ tempDir, projectPath, store, lifecycle, sdkManager, ptyManager, driver } = h);
        mobileEnabled = true;
        pairings = h.activeMobileSessions;
        mediaStore = createMediaStore(join(tempDir, "data"), "test");
        await mediaStore.init();
        mediaAccess = createMediaAccess({
            signer: createPayloadSigner("session-media-test-key"),
            store: mediaStore,
            now: () => Date.now(),
            forbiddenRoots: [join(tempDir, "data")],
            ...mediaSessionHooks({
                lifecycle,
                isMobileSessionActive: (mobileSessionId) =>
                    h.activeMobileSessions.has(mobileSessionId),
                isMobileEnabled: () => mobileEnabled,
            }),
            toolOutputImage: toolOutputImageLookup(mediaStore),
            attachment: async () => null,
        });
        router = new TestRouter();
        registerSessionHandlers({
            systemShellPath: null,
            router,
            ptyManager: ptyManager as unknown as PtyManager,
            terminalViewers: h.terminalViewers,
            taskStore: store,
            sessionLifecycle: lifecycle,
            sdkSessionManager: sdkManager,
            mediaAccess,
        });

        const project = await store.addProject({ name: "proj", path: projectPath });
        task = await store.createTask({ projectId: project.id, title: "T", description: "" });
        imagePath = join(tempDir, "shot.png");
        await writeFile(imagePath, png(4, 3));
    });

    afterEach(async () => {
        await sdkManager.stopAllSessions();
        await rm(tempDir, { recursive: true, force: true });
    });

    async function createSession(payload: Record<string, unknown>): Promise<string> {
        const created = (await router.handle(MSG.SESSION_CREATE, payload)) as SessionCreateResponse;
        return created.sessionId;
    }

    const liveSdkSession = () => createSession({ taskId: task.id, type: "claude", mode: "sdk" });

    function mint(payload: unknown, ctx?: ClientContext): Promise<MediaUrlCreateResponse> {
        return router.handle(MSG.MEDIA_URL_CREATE, payload, ctx) as Promise<MediaUrlCreateResponse>;
    }

    /** Redeems a minted URL the way the route would; true when an fd came back (closed here). */
    async function redeems(url: string): Promise<boolean> {
        const [token, name] = url.split("/").slice(3);
        const resolved = await mediaAccess.resolve(token, decodeURIComponent(name));
        await resolved?.media.close();
        return resolved !== null;
    }

    function savedRef(id: string, cwd?: string): SessionRef {
        return {
            id,
            type: "claude",
            label: "Saved",
            createdAt: new Date().toISOString(),
            mode: "sdk",
            state: "interrupted",
            ...(cwd ? { cwd } : {}),
        };
    }

    test("render resource reaches mint, traversal is invalid", async () => {
        const sessionId = await liveSdkSession();
        const mintSpy = spyOn(mediaAccess, "mint").mockResolvedValue({
            url: "/abc.html",
            expiresAt: new Date().toISOString(),
        });
        expect(
            (await mint({ sessionId, resource: { kind: "html-render", renderId: "abc" } })).url,
        ).toBe("/abc.html");
        expect(mintSpy).toHaveBeenCalled();
        expect(
            await mint({ sessionId, resource: { kind: "html-render", renderId: "../x" } }).catch(
                (e: unknown) => e,
            ),
        ).toMatchObject({ message: "Invalid media request" });
        mintSpy.mockRestore();
    });

    test("a chat preview cannot return text to a phone unpaired during the read", async () => {
        const sessionId = await liveSdkSession();
        await writeFile(join(projectPath, "app.ts"), "export {}");
        const pending = router.handle(
            MSG.SDK_SESSION_FILE_PREVIEW,
            { sessionId, path: "app.ts" },
            MOBILE,
        );
        pairings.clear();
        await expectRejects(pending, /revoked/);
    });

    test("local mints for an image file in the temp dir", async () => {
        const sessionId = await liveSdkSession();
        const result = await mint({ sessionId, resource: { kind: "file", path: imagePath } });
        expect(result.url).toStartWith("/api/media/");
        expect(result.url).toEndWith("/shot.png");
        expect(result.width).toBe(4);
        expect(result.height).toBe(3);
        expect(Date.parse(result.expiresAt)).toBeGreaterThan(Date.now());
    });

    test("a relative path resolves against the workspace of a live session", async () => {
        const sessionId = await liveSdkSession();
        await writeFile(join(projectPath, "rel.png"), png(2, 2));
        const result = await mint({ sessionId, resource: { kind: "file", path: "rel.png" } });
        expect(result.url).toEndWith("/rel.png");
    });

    test("a saved session mints against its SessionRef cwd; moved to master its claims hold", async () => {
        const cwd = join(tempDir, "saved-cwd");
        await mkdir(cwd);
        await writeFile(join(cwd, "saved.png"), png(2, 2));
        const ref = savedRef("saved-1", cwd);
        await store.updateTask(task.id, { sessions: [ref] });
        const result = await mint({
            sessionId: "saved-1",
            resource: { kind: "file", path: "saved.png" },
        });
        expect(result.url).toEndWith("/saved.png");

        const file = { kind: "file", path: imagePath };
        const mobileUrl = (await mint({ sessionId: "saved-1", resource: file }, MOBILE)).url;
        await store.updateTask(task.id, { sessions: [] });
        await store.addMasterSession(ref);
        // Master has no workspace to fall back on: the ref's cwd still counts.
        expect((await mint({ sessionId: "saved-1", resource: file })).url).toEndWith("/shot.png");
        expect(await redeems(result.url)).toBe(true);
        expect(await redeems(mobileUrl)).toBe(true);
        const moved = await mint({ sessionId: "saved-1", resource: file }, MOBILE);
        expect(await redeems(moved.url)).toBe(true);
    });

    test("a saved session being closed is refused while its teardown is paused", async () => {
        await store.updateTask(task.id, { sessions: [savedRef("saved-c")] });
        const file = { kind: "file", path: imagePath };
        const before = await mint({ sessionId: "saved-c", resource: file });
        expect(await redeems(before.url)).toBe(true);

        const reached = Promise.withResolvers<undefined>();
        const gate = Promise.withResolvers<undefined>();
        const stop = sdkManager.stopSession.bind(sdkManager);
        const spy = spyOn(sdkManager, "stopSession").mockImplementation(async (id) => {
            reached.resolve(undefined);
            await gate.promise;
            await stop(id);
        });
        try {
            const closing = lifecycle.closeClientSession("saved-c");
            await reached.promise;
            expect(sdkManager.isClosing("saved-c")).toBe(true);
            await expectRejects(mint({ sessionId: "saved-c", resource: file }), "Media not-found");
            expect(await redeems(before.url)).toBe(false);
            gate.resolve(undefined);
            await closing;
        } finally {
            gate.resolve(undefined);
            spy.mockRestore();
        }
    });

    test("a live master session mints locally and from mobile; a closing session cannot mint", async () => {
        const masterId = await createSession({ master: true, type: "claude", mode: "sdk" });
        const resource = { kind: "file", path: imagePath };
        for (const ctx of [undefined, MOBILE]) {
            const minted = await mint({ sessionId: masterId, resource }, ctx);
            expect(await redeems(minted.url)).toBe(true);
        }
        const sessionId = await liveSdkSession();
        sdkManager.markClosing(sessionId);
        await expectRejects(
            mint({ sessionId, resource: { kind: "file", path: imagePath } }),
            "Media not-found",
        );
        sdkManager.clearClosing(sessionId);
    });

    test("mobile mints for an eligible session", async () => {
        const sessionId = await liveSdkSession();
        const result = await mint(
            { sessionId, resource: { kind: "file", path: imagePath } },
            MOBILE,
        );
        expect(result.url).toStartWith("/api/media/");
    });

    test("mobile is refused for an ineligible session, a revoked pairing and Mobile Access off", async () => {
        const cliId = await createSession({ taskId: task.id, type: "claude", mode: "cli" });
        await expectRejects(
            mint({ sessionId: cliId, resource: { kind: "file", path: imagePath } }, MOBILE),
            "Media forbidden",
        );
        const sessionId = await liveSdkSession();
        await expectRejects(
            mint(
                { sessionId, resource: { kind: "file", path: imagePath } },
                { ...MOBILE, mobileSessionId: "revoked" },
            ),
            "Media forbidden",
        );
        mobileEnabled = false;
        await expectRejects(
            mint({ sessionId, resource: { kind: "file", path: imagePath } }, MOBILE),
            "Media forbidden",
        );
    });

    test("an sdk-agent principal and a mobile principal without a pairing are refused", async () => {
        const sessionId = await liveSdkSession();
        const payload = { sessionId, resource: { kind: "file", path: imagePath } };
        // WS connections never carry `sdk-agent`; the handler still refuses it.
        const agent = { clientId: "a1", principal: "sdk-agent" } as unknown as ClientContext;
        await expectRejects(mint(payload, agent), /not permitted/);
        await expectRejects(
            mint(payload, { clientId: "m2", principal: "mobile" }),
            /not permitted/,
        );
    });

    test("an unknown session is an error", async () => {
        await expectRejects(
            mint({ sessionId: "nope", resource: { kind: "file", path: imagePath } }),
            "Media not-found",
        );
    });

    test("tool-output and attachment resolve to not-found until their stores exist", async () => {
        const sessionId = await liveSdkSession();
        await expectRejects(
            mint({ sessionId, resource: { kind: "tool-output", itemId: "i1", index: 0 } }),
            "Media not-found",
        );
        await expectRejects(
            mint({ sessionId, resource: { kind: "attachment", attachmentId: "a1" } }),
            "Media not-found",
        );
    });

    test("a tool image a launched driver saves mints and redeems", async () => {
        const sessionId = await liveSdkSession();
        const base64 = Buffer.from(png(5, 6)).toString("base64");
        const saved = driver.last().ctx.media.saveToolImage("item-1", 0, base64, "image/png");
        expect(saved).toEqual({ index: 0, mimeType: "image/png", sizeBytes: 33 });
        const result = await mint({
            sessionId,
            resource: { kind: "tool-output", itemId: "item-1", index: 0 },
        });
        expect(result.width).toBe(5);
        expect(result.height).toBe(6);
        expect(await redeems(result.url)).toBe(true);
        await expectRejects(
            mint({ sessionId, resource: { kind: "tool-output", itemId: "item-1", index: 1 } }),
            "Media not-found",
        );
    });

    test("malformed payloads are refused before any lookup", async () => {
        const sessionId = await liveSdkSession();
        const file = { kind: "file", path: imagePath };
        const bad: unknown[] = [
            null,
            "x",
            { resource: file },
            { sessionId: 1, resource: file },
            { sessionId: "", resource: file },
            { sessionId },
            { sessionId, resource: null },
            { sessionId, resource: { kind: "folder", path: imagePath } },
            { sessionId, resource: { kind: "file" } },
            { sessionId, resource: { kind: "file", path: 1 } },
            { sessionId, resource: { kind: "tool-output", itemId: "i", index: -1 } },
            { sessionId, resource: { kind: "tool-output", itemId: "i", index: 1.5 } },
            { sessionId, resource: { kind: "tool-output", itemId: "i", index: "0" } },
            { sessionId, resource: { kind: "tool-output", index: 0 } },
            { sessionId, resource: { kind: "attachment" } },
            { sessionId, resource: file, download: "yes" },
        ];
        for (const payload of bad) {
            await expectRejects(mint(payload), /Invalid media request/);
        }
        const ok = await mint({ sessionId, resource: file, download: true });
        expect(ok.url).toEndWith("/shot.png");
    });
});

describe("ATTACHMENT_UPLOAD_CREATE and ATTACHMENT_DISCARD", () => {
    let h: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let router: TestRouter;
    let attachments: AttachmentStore;
    let mediaAccess: MediaAccess;
    let task: Task;

    beforeEach(async () => {
        h = await createSdkSessionHarness("taskflow-session-attachments-", {
            claimAttachments: (sessionId, ids) => attachments.claim(sessionId, ids),
        });
        // Uploads are only offered to agents that take images.
        h.driver.configureHandle = (handle) => {
            handle.imageInput = true;
        };
        const mediaStore = createMediaStore(join(h.tempDir, "data"), "test");
        await mediaStore.init();
        const signer = createPayloadSigner("session-attachments-test-key");
        const hooks = mediaSessionHooks({
            lifecycle: h.lifecycle,
            isMobileSessionActive: (mobileSessionId) => h.activeMobileSessions.has(mobileSessionId),
            isMobileEnabled: () => true,
        });
        attachments = createAttachmentStore({
            signer,
            store: mediaStore,
            now: () => Date.now(),
            inSessionQueue: (sessionId, step) => h.queue.run(sessionId, step),
            uploadTarget: (sessionId, principal) =>
                h.sdkManager.uploadGeneration(sessionId, principal),
            liveGeneration: (sessionId) => h.sdkManager.liveGeneration(sessionId),
            mobileEligible: hooks.mobileEligible,
            mobileEligibleSync: (sessionId) => h.sdkManager.mobileEligibleSync(sessionId),
            mobilePairingActive: hooks.mobilePairingActive,
            freeDiskBytes: async () => Number.POSITIVE_INFINITY,
        });
        await attachments.init();
        mediaAccess = createMediaAccess({
            signer,
            store: mediaStore,
            now: () => Date.now(),
            forbiddenRoots: [join(h.tempDir, "data")],
            ...hooks,
            toolOutputImage: toolOutputImageLookup(mediaStore),
            attachment: (sessionId, attachmentId) => attachments.lookup(sessionId, attachmentId),
        });
        router = new TestRouter();
        registerSessionHandlers({
            systemShellPath: null,
            router,
            ptyManager: h.ptyManager as unknown as PtyManager,
            terminalViewers: h.terminalViewers,
            taskStore: h.store,
            sessionLifecycle: h.lifecycle,
            sdkSessionManager: h.sdkManager,
            mediaAccess,
            attachments,
        });
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        task = await h.store.createTask({ projectId: project.id, title: "T", description: "" });
    });

    afterEach(async () => {
        await h.sdkManager.stopAllSessions();
        await rm(h.tempDir, { recursive: true, force: true });
    });

    async function liveSdkSession(): Promise<string> {
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        return created.sessionId;
    }

    function createUpload(payload: unknown, ctx?: ClientContext) {
        return router.handle(
            MSG.ATTACHMENT_UPLOAD_CREATE,
            payload,
            ctx,
        ) as Promise<AttachmentUploadCreateResponse>;
    }

    test("an upload for a live session is received, claimed and minted as an attachment", async () => {
        const sessionId = await liveSdkSession();
        const bytes = png(6, 2);
        const created = await createUpload({
            sessionId,
            name: "pic.png",
            mimeType: "image/png",
            sizeBytes: bytes.byteLength,
        });
        const token = created.url.slice("/api/media/upload/".length);
        const body = new Response(bytes).body;
        expect(await attachments.receive(token, body, bytes.byteLength)).toBe(204);
        const [claimed] = await attachments.claim(sessionId, [created.attachmentId]);
        const minted = await mediaAccess.mint({ kind: "local" }, sessionId, {
            kind: "attachment",
            attachmentId: claimed.id,
        });
        expect(minted.url).toEndWith("/pic.png");
        expect(minted.width).toBe(6);
    });

    test("SDK_SESSION_PROMPT claims its attachments and hands the images to the agent", async () => {
        const sessionId = await liveSdkSession();
        const bytes = png(6, 2);
        const created = await createUpload({
            sessionId,
            name: "pic.png",
            mimeType: "image/png",
            sizeBytes: bytes.byteLength,
        });
        const token = created.url.slice("/api/media/upload/".length);
        expect(await attachments.receive(token, new Response(bytes).body, bytes.byteLength)).toBe(
            204,
        );
        await router.handle(MSG.SDK_SESSION_PROMPT, {
            sessionId,
            text: "",
            attachments: [created.attachmentId],
        });
        const handle = h.driver.last().handle;
        expect(handle.prompts).toEqual([""]);
        const [image] = handle.promptImages[0] ?? [];
        expect(image?.name).toBe("pic.png");
        expect(image?.mimeType).toBe("image/png");
        expect(image?.file).toStartWith(h.tempDir);
    });

    test("SDK_SESSION_PROMPT refuses malformed attachments without dispatching", async () => {
        const sessionId = await liveSdkSession();
        const handle = h.driver.last().handle;
        for (const attachments of [
            "pending-1",
            [1],
            [""],
            Array.from({ length: MEDIA_LIMITS.maxAttachments + 1 }, (_, i) => `pending-${i}`),
        ]) {
            await expectRejects(
                router.handle(MSG.SDK_SESSION_PROMPT, { sessionId, text: "hi", attachments }),
                'Field "attachments"',
            );
        }
        await expectRejects(
            router.handle(MSG.SDK_SESSION_PROMPT, { sessionId, text: "", attachments: [] }),
            "empty",
        );
        expect(handle.prompts).toEqual([]);
    });

    test("an agent that can't take images gets no upload", async () => {
        h.driver.configureHandle = null;
        const sessionId = await liveSdkSession();
        await expectRejects(
            createUpload({ sessionId, name: "a.png", mimeType: "image/png", sizeBytes: 33 }),
        );
    });

    test("an unknown, closing or CLI session and a revoked phone are refused; an eligible phone is not", async () => {
        const input = { name: "a.png", mimeType: "image/png", sizeBytes: 33 };
        await expectRejects(createUpload({ sessionId: "nope", ...input }));
        const cli = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "cli",
        })) as SessionCreateResponse;
        await expectRejects(createUpload({ sessionId: cli.sessionId, ...input }));

        const sessionId = await liveSdkSession();
        await createUpload({ sessionId, ...input }, MOBILE);
        await expectRejects(
            createUpload({ sessionId, ...input }, { ...MOBILE, mobileSessionId: "revoked" }),
        );
        h.sdkManager.markClosing(sessionId);
        expect(h.sdkManager.liveGeneration(sessionId)).toBeNull();
        await expectRejects(createUpload({ sessionId, ...input }));
        h.sdkManager.clearClosing(sessionId);
        expect(h.sdkManager.liveGeneration(sessionId)).not.toBeNull();
        await createUpload({ sessionId, ...input });
    });

    test("malformed payloads are refused; discard frees a slot", async () => {
        const sessionId = await liveSdkSession();
        const input = { name: "a.png", mimeType: "image/png", sizeBytes: 33 };
        for (const bad of [
            null,
            { ...input },
            { sessionId: "", ...input },
            { sessionId, ...input, name: 1 },
            { sessionId, ...input, mimeType: null },
            { sessionId, ...input, sizeBytes: "33" },
        ]) {
            await expectRejects(createUpload(bad), /Invalid attachment request/);
        }
        for (const bad of [
            { sessionId },
            { sessionId, attachmentIds: "x" },
            { sessionId, attachmentIds: [1] },
            { sessionId, attachmentIds: Array.from({ length: 21 }, (_, i) => `id-${i}`) },
        ]) {
            await expectRejects(
                router.handle(MSG.ATTACHMENT_DISCARD, bad),
                /Invalid attachment request/,
            );
        }
        const ids: string[] = [];
        for (let i = 0; i < MEDIA_LIMITS.maxPendingPerSession; i += 1) {
            ids.push((await createUpload({ sessionId, ...input })).attachmentId);
        }
        await expectRejects(createUpload({ sessionId, ...input }), "Too many pending attachments");
        await router.handle(MSG.ATTACHMENT_DISCARD, { sessionId, attachmentIds: ids.slice(0, 1) });
        await createUpload({ sessionId, ...input });
    });
});
