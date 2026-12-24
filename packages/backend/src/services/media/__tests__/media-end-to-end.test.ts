import { createBrowserSlots } from "../../html-render/browser-slots";
import { TaskStore } from "../../task-store";
import { createHtmlRenderService } from "../../html-render/html-render-service";
import { htmlRenderBaselineTheme } from "../../html-render/baseline-theme";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    MSG,
    type AttachmentUploadCreateResponse,
    type MediaUrlCreateResponse,
    type SdkMediaResource,
    type SdkTurnItem,
    type SessionCreateResponse,
    type Task,
} from "@taskflow/shared";
import { createSdkSessionHarness } from "../../../../tests/fake-sdk";
import { TestRouter } from "../../../../tests/test-router";
import { ApiRouter, type ApiRequestContext } from "../../../api/router";
import { registerMediaRoutes } from "../../../api/routes/media-routes";
import { registerSessionHandlers } from "../../../handlers/session";
import type { PtyManager } from "../../pty-manager";
import { promptImageAttachment, type SdkPromptImage } from "../../sdk/types";
import { createAttachmentStore, type AttachmentStore } from "../attachments";
import { createMediaAccess, mediaSessionHooks } from "../media-access";
import { createMediaStore, type MediaStore } from "../media-store";
import { createPayloadSigner } from "../payload-signer";
import { createToolImageSink, toolOutputImageLookup } from "../tool-images";

const BASE = "http://127.0.0.1";
const MEDIA_CTX: ApiRequestContext = { principal: "media-token" };

/** A PNG header (signature + IHDR of the given size) followed by `fill` bytes, so each image differs. */
function png(width: number, height: number, fill: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(48).fill(fill);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const data = new DataView(bytes.buffer);
    data.setUint32(8, 13);
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    data.setUint32(16, width);
    data.setUint32(20, height);
    return bytes;
}

async function exists(path: string): Promise<boolean> {
    try {
        await stat(path);
        return true;
    } catch {
        return false;
    }
}

/**
 * The chain a client walks for every image in a chat: the session manager publishes the item,
 * MEDIA_URL_CREATE mints a URL for the resource the item names, and GET /api/media serves the
 * bytes. Real TaskStore, lifecycle, manager, media store, attachment store, MediaAccess and media
 * routes; only the agent is the fake SDK driver.
 */
describe("chat media end to end", () => {
    let dataDir: string;
    let h: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let mediaStore: MediaStore;
    let router: TestRouter;
    let apiRouter: ApiRouter;
    let task: Task;

    /**
     * Wires one backend over `dataDir` (media) and `tempDir` (tasks, transcripts); passing the
     * previous `tempDir` is a restart. The signing key is fixed, as index.ts persists it.
     */
    async function boot(tempDir?: string): Promise<void> {
        // The manager claims through the attachment store, which needs the manager first.
        const late: { attachments?: AttachmentStore } = {};
        mediaStore = createMediaStore(dataDir, "test");
        await mediaStore.init();
        const store = mediaStore;
        h = await createSdkSessionHarness("taskflow-media-e2e-", {
            mediaSinkFor: (sessionId) => createToolImageSink(store, sessionId),
            claimAttachments: async (sessionId, ids) => {
                if (!late.attachments) throw new Error("Attachments are not ready");
                return late.attachments.claim(sessionId, ids);
            },
            mediaStore: store,
            tempDir,
        });
        const harness = h;
        harness.driver.configureHandle = (handle) => {
            handle.imageInput = true;
        };
        const signer = createPayloadSigner("media-e2e-test-key");
        const hooks = mediaSessionHooks({
            lifecycle: harness.lifecycle,
            isMobileSessionActive: (mobileSessionId) =>
                harness.activeMobileSessions.has(mobileSessionId),
            isMobileEnabled: () => true,
        });
        const attachmentStore = createAttachmentStore({
            signer,
            store,
            now: () => Date.now(),
            inSessionQueue: (sessionId, step) => harness.queue.run(sessionId, step),
            uploadTarget: (sessionId, principal) =>
                harness.sdkManager.uploadGeneration(sessionId, principal),
            liveGeneration: (sessionId) => harness.sdkManager.liveGeneration(sessionId),
            mobileEligible: hooks.mobileEligible,
            mobileEligibleSync: (sessionId) => harness.sdkManager.mobileEligibleSync(sessionId),
            mobilePairingActive: hooks.mobilePairingActive,
            freeDiskBytes: async () => Number.POSITIVE_INFINITY,
        });
        await attachmentStore.init();
        late.attachments = attachmentStore;
        const mediaAccess = createMediaAccess({
            signer,
            store,
            now: () => Date.now(),
            forbiddenRoots: [dataDir],
            ...hooks,
            toolOutputImage: toolOutputImageLookup(store),
            attachment: (sessionId, attachmentId) =>
                attachmentStore.lookup(sessionId, attachmentId),
        });
        router = new TestRouter();
        registerSessionHandlers({
            systemShellPath: null,
            router,
            ptyManager: harness.ptyManager as unknown as PtyManager,
            terminalViewers: harness.terminalViewers,
            taskStore: harness.store,
            sessionLifecycle: harness.lifecycle,
            sdkSessionManager: harness.sdkManager,
            mediaAccess,
            attachments: attachmentStore,
        });
        apiRouter = new ApiRouter();
        registerMediaRoutes({ apiRouter, mediaAccess, attachments: attachmentStore });
    }

    beforeEach(async () => {
        dataDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-media-e2e-data-")));
        await boot();
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        task = await h.store.createTask({ projectId: project.id, title: "T", description: "" });
    });

    afterEach(async () => {
        await h.sdkManager.stopAllSessions();
        await rm(h.tempDir, { recursive: true, force: true });
        await rm(dataDir, { recursive: true, force: true });
    });

    async function send(path: string, init: RequestInit = {}): Promise<Response> {
        const response = await apiRouter.handle(new Request(`${BASE}${path}`, init), MEDIA_CTX);
        if (!response) throw new Error(`No route matched ${path}`);
        return response;
    }

    function mint(sessionId: string, resource: SdkMediaResource): Promise<MediaUrlCreateResponse> {
        return router.handle(MSG.MEDIA_URL_CREATE, {
            sessionId,
            resource,
        }) as Promise<MediaUrlCreateResponse>;
    }

    async function fetchBytes(url: string): Promise<Uint8Array> {
        const response = await send(url);
        expect(response.status).toBe(200);
        return new Uint8Array(await response.arrayBuffer());
    }

    /** The media resource each image in the items names, the way clients derive them. */
    function resourcesOf(items: SdkTurnItem[]): Map<string, SdkMediaResource> {
        const resources = new Map<string, SdkMediaResource>();
        for (const item of items) {
            if (item.kind === "user_message") {
                for (const attachment of item.attachments ?? []) {
                    resources.set("attachment", {
                        kind: "attachment",
                        attachmentId: attachment.id,
                    });
                }
            } else if (item.kind === "file_read") {
                resources.set("viewed", { kind: "file", path: item.path });
            } else if (item.kind === "tool_call") {
                for (const image of item.outputImages ?? []) {
                    resources.set("tool-output", {
                        kind: "tool-output",
                        itemId: item.id,
                        index: image.index,
                    });
                }
            } else if (item.kind === "assistant_message") {
                for (const image of item.generatedImages ?? []) {
                    resources.set("generated", { kind: "file", path: image.path });
                }
            }
        }
        return resources;
    }

    /**
     * Drives one turn with an uploaded attachment, a viewed file, a tool screenshot and a
     * generated image. Returns the session and the bytes each kind must serve.
     */
    async function sessionWithEveryImageKind(): Promise<{
        sessionId: string;
        expected: Map<string, Uint8Array>;
    }> {
        const created = (await router.handle(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        })) as SessionCreateResponse;
        const sessionId = created.sessionId;
        const expected = new Map<string, Uint8Array>();

        // Attachment: upload through the real POST route, then send it with a prompt.
        const uploaded = png(6, 2, 1);
        const upload = (await router.handle(MSG.ATTACHMENT_UPLOAD_CREATE, {
            sessionId,
            name: "pic.png",
            mimeType: "image/png",
            sizeBytes: uploaded.byteLength,
        })) as AttachmentUploadCreateResponse;
        const posted = await send(upload.url, {
            method: "POST",
            headers: {
                "Content-Type": "image/png",
                "Content-Length": String(uploaded.byteLength),
            },
            body: uploaded,
        });
        expect(posted.status).toBe(204);
        await router.handle(MSG.SDK_SESSION_PROMPT, {
            sessionId,
            text: "Look",
            attachments: [upload.attachmentId],
        });
        const { ctx, callbacks, handle } = h.driver.last();
        const [image]: SdkPromptImage[] = handle.promptImages[0] ?? [];
        expect(image).toBeDefined();
        // The file the agent is handed holds the uploaded bytes.
        expect(new Uint8Array(await readFile(image.file))).toEqual(uploaded);
        expected.set("attachment", uploaded);

        // Viewed file: an image in the project the agent read.
        const viewedPath = join(h.projectPath, "shot.png");
        const viewed = png(4, 3, 2);
        await writeFile(viewedPath, viewed);
        expected.set("viewed", viewed);

        // Tool output: a screenshot the driver stores through its media sink.
        const screenshot = png(5, 6, 3);
        const saved = ctx.media.saveToolImage(
            "tool-shot",
            0,
            Buffer.from(screenshot).toString("base64"),
            "image/png",
        );
        expect(saved).not.toBeNull();
        expected.set("tool-output", screenshot);

        // Generated image: a file the agent wrote outside the project.
        const generatedDir = join(h.tempDir, "codex-home", "generated_images");
        await mkdir(generatedDir, { recursive: true });
        const generatedPath = join(generatedDir, "fox.png");
        const generated = png(8, 8, 4);
        await writeFile(generatedPath, generated);
        expected.set("generated", generated);

        const turnId = "turn-media";
        const createdAt = "2026-12-18T10:00:00.000Z";
        callbacks.onEvent({ type: "turn.started", turnId, startedAt: createdAt });
        const items: SdkTurnItem[] = [
            {
                id: "user-1",
                turnId,
                createdAt,
                kind: "user_message",
                text: "Look",
                attachments: [promptImageAttachment(image)],
            },
            {
                id: "read-1",
                turnId,
                createdAt,
                kind: "file_read",
                path: viewedPath,
                status: "completed",
            },
            {
                id: "tool-shot",
                turnId,
                createdAt,
                kind: "tool_call",
                toolName: "mcp__shots__capture",
                status: "completed",
                output: "captured",
                outputImages: saved ? [saved] : [],
            },
            {
                id: "answer-1",
                turnId,
                createdAt,
                kind: "assistant_message",
                text: "Here is a fox.",
                streaming: false,
                generatedImages: [{ path: generatedPath }],
            },
        ];
        for (const item of items) callbacks.onEvent({ type: "item.upsert", item });
        callbacks.onEvent({
            type: "turn.completed",
            turnId,
            status: "completed",
            finishedAt: "2026-12-18T10:00:01.000Z",
        });
        await h.queue.drain();
        return { sessionId, expected };
    }

    async function expectEveryKindServes(
        sessionId: string,
        items: SdkTurnItem[],
        expected: Map<string, Uint8Array>,
    ): Promise<string[]> {
        const resources = resourcesOf(items);
        expect([...resources.keys()].sort()).toEqual([
            "attachment",
            "generated",
            "tool-output",
            "viewed",
        ]);
        const urls: string[] = [];
        for (const [kind, resource] of resources) {
            const minted = await mint(sessionId, resource);
            expect({ kind, bytes: await fetchBytes(minted.url) }).toEqual({
                kind,
                bytes: expected.get(kind) ?? new Uint8Array(),
            });
            urls.push(minted.url);
        }
        return urls;
    }

    for (const mode of ["kept", "checkpoint", "dropped"] as const)
        test(`html render ${mode} compaction survives restart and pages, then session deletion revokes URL`, async () => {
            const { sessionId } = (await router.handle(MSG.SESSION_CREATE, {
                taskId: task.id,
                type: "codex",
                mode: "sdk",
            })) as SessionCreateResponse;
            const renders = createHtmlRenderService({
                store: mediaStore,
                forbiddenRoots: [dataDir],
                baselineTheme: htmlRenderBaselineTheme,
                browser: {
                    installed: () => null,
                    executable: async () => {
                        throw new Error("No Chrome in this fixture");
                    },
                },
                slots: createBrowserSlots(2),
            });
            const htmlRender = await renders.publish(sessionId, {
                html: "<!doctype html><p>persistent</p>",
                title: "T",
                height: 200,
            });
            const file = mediaStore.path(sessionId, "html", htmlRender.renderId + ".html");
            const bytes = new Uint8Array(await readFile(file));
            const { callbacks } = h.driver.last();
            const now = "2026-12-20T10:00:00Z";
            callbacks.onEvent({ type: "turn.started", turnId: "prefix", startedAt: now });
            callbacks.onEvent({
                type: "item.upsert",
                item: {
                    id: "prefix",
                    turnId: "prefix",
                    kind: "assistant_message",
                    createdAt: now,
                    text: "x".repeat(50000),
                    streaming: false,
                },
            });
            callbacks.onEvent({
                type: "turn.completed",
                turnId: "prefix",
                status: "completed",
                finishedAt: now,
            });
            callbacks.onEvent({ type: "turn.started", turnId: "render-turn", startedAt: now });
            callbacks.onEvent({
                type: "item.upsert",
                item: {
                    id: "render-item",
                    turnId: "render-turn",
                    kind: "tool_call",
                    createdAt: now,
                    toolName: "html_render",
                    status: "completed",
                    htmlRender,
                    output: "done",
                },
            });
            callbacks.onEvent({
                type: "turn.completed",
                turnId: "render-turn",
                status: "completed",
                finishedAt: now,
            });
            for (let i = 0; i < 14; i++) {
                const id = `later-${i}`;
                callbacks.onEvent({ type: "turn.started", turnId: id, startedAt: now });
                callbacks.onEvent({
                    type: "item.upsert",
                    item: {
                        id,
                        turnId: id,
                        kind: "assistant_message",
                        createdAt: now,
                        text: "y".repeat(2048),
                        streaming: false,
                    },
                });
                callbacks.onEvent({
                    type: "turn.completed",
                    turnId: id,
                    status: "completed",
                    finishedAt: now,
                });
            }
            await h.queue.drain();
            const log = join(h.tempDir, "session-logs", `${task.id}--${sessionId}.sdk.jsonl`);
            const raw = await readFile(log);
            // A retained delta references the older item in the checkpoint case.
            const delta =
                mode === "checkpoint"
                    ? JSON.stringify({
                          v: 1,
                          timestamp: now,
                          event: {
                              type: "item.delta",
                              itemId: "render-item",
                              turnId: "render-turn",
                              field: "output",
                              delta: "tail",
                          },
                      }) + "\n"
                    : "";
            const compacted = TaskStore.compactSdkLogBuffer(
                Buffer.concat([raw, Buffer.from(delta)]),
                mode === "kept" ? 40000 : 16000,
            );
            await writeFile(log, compacted);
            await h.lifecycle.prepareForShutdown();
            await boot(h.tempDir);
            const items: SdkTurnItem[] = [];
            let cursor: string | null = "100000";
            while (cursor !== null) {
                const page = await h.sdkManager.getHistoryPage(sessionId, cursor, 4096);
                items.push(...page.items);
                cursor = page.nextCursor;
            }
            const item = items.find((i) => i.id === "render-item");
            expect(await exists(file)).toBe(true);
            const oldUrl = await mint(sessionId, {
                kind: "html-render",
                renderId: htmlRender.renderId,
            });
            if (mode === "dropped") expect(item).toBeUndefined();
            else {
                expect(item?.kind === "tool_call" && item.htmlRender).toEqual(htmlRender);
                const url = await mint(sessionId, {
                    kind: "html-render",
                    renderId: htmlRender.renderId,
                });
                expect(await fetchBytes(url.url)).toEqual(bytes);
            }
            await router.handle(MSG.SESSION_CLOSE, { sessionId });
            expect((await send(oldUrl.url)).status).toBe(404);
            expect(await exists(join(mediaStore.sessionDir(sessionId), "html"))).toBe(false);
        });

    test("every image kind in a history page mints over WS and GET returns its bytes", async () => {
        const { sessionId, expected } = await sessionWithEveryImageKind();
        const page = await h.sdkManager.getHistoryPage(sessionId, "1000");
        await expectEveryKindServes(sessionId, page.items, expected);
    });

    test("after a restart the transcript replays every image and serves it, old URLs included", async () => {
        const { sessionId, expected } = await sessionWithEveryImageKind();
        const page = await h.sdkManager.getHistoryPage(sessionId, "1000");
        const urlsBefore = await expectEveryKindServes(sessionId, page.items, expected);

        await h.lifecycle.prepareForShutdown();
        await boot(h.tempDir);

        expect(h.sdkManager.liveGeneration(sessionId)).toBeNull();
        // Not live: the page is hydrated from the persisted .sdk.jsonl.
        const replayed = await h.sdkManager.getHistoryPage(sessionId, "1000");
        await expectEveryKindServes(sessionId, replayed.items, expected);
        for (const url of urlsBefore) await fetchBytes(url);
    });

    test("closing the session removes its media store and its URLs answer 404", async () => {
        const { sessionId, expected } = await sessionWithEveryImageKind();
        const page = await h.sdkManager.getHistoryPage(sessionId, "1000");
        const urls = await expectEveryKindServes(sessionId, page.items, expected);
        const sessionDir = mediaStore.sessionDir(sessionId);
        expect(await exists(sessionDir)).toBe(true);

        await router.handle(MSG.SESSION_CLOSE, { sessionId });

        expect(await exists(sessionDir)).toBe(false);
        for (const url of urls) expect((await send(url)).status).toBe(404);
    });
});
