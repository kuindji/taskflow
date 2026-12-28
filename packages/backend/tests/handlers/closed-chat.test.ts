import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { ClosedChatListPayload, SessionOwnerRef, SessionRef } from "@taskflow/shared";
import { rm } from "fs/promises";
import { config } from "../../src/config";
import { registerClosedChatHandlers } from "../../src/handlers/closed-chat";
import { expectRejects } from "../expect-rejects";
import { createSdkSessionHarness } from "../fake-sdk";

describe("closed chat requests", () => {
    let harness: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let projectId: string;
    let taskId: string;

    const list = (payload: ClosedChatListPayload) =>
        harness.router.handle(MSG.CLOSED_CHAT_LIST, payload);

    async function addEntry(
        id: string,
        owner: SessionOwnerRef,
        closedAt: string,
        ref: Partial<SessionRef> = {},
        restoreError?: string,
    ) {
        await harness.closedChats.put({
            version: 1,
            owner,
            closedAt,
            ref: {
                id,
                type: "claude",
                mode: "sdk",
                label: `Chat ${id}`,
                createdAt: "2026-12-01T10:00:00.000Z",
                instance: config.instanceId,
                nativeSessionId: `native-${id}`,
                cwd: harness.projectPath,
                agentHomeDir: harness.tempDir,
                agentOptions: { type: "claude" },
                ...ref,
            },
            ...(restoreError && { restoreError }),
        });
    }

    beforeEach(async () => {
        harness = await createSdkSessionHarness("taskflow-closed-chat-", { history: true });
        registerClosedChatHandlers({
            router: harness.router,
            closedChats: harness.closedChats,
            sessionLifecycle: harness.lifecycle,
            terminalViewers: harness.terminalViewers,
        });
        const project = await harness.store.addProject({ name: "P", path: harness.projectPath });
        projectId = project.id;
        taskId = (await harness.store.createTask({ projectId, title: "T", description: "" })).id;
    });
    afterEach(async () => {
        await harness.sdkManager.stopAllSessions();
        await rm(harness.tempDir, { recursive: true, force: true });
    });

    it("lists the chats of one task or project, newest first, and nothing private", async () => {
        await addEntry("old", { taskId }, "2026-12-10T10:00:00.000Z", { mode: undefined }, "Gone.");
        await addEntry("new", { taskId }, "2026-12-20T10:00:00.000Z");
        await addEntry("project", { projectId }, "2026-12-15T10:00:00.000Z");
        const createdAt = "2026-12-01T10:00:00.000Z";
        expect(await list({ taskId })).toEqual({
            chats: [
                {
                    id: "new",
                    type: "claude",
                    mode: "sdk",
                    label: "Chat new",
                    createdAt,
                    closedAt: "2026-12-20T10:00:00.000Z",
                    restorable: true,
                },
                {
                    id: "old",
                    type: "claude",
                    mode: "cli",
                    label: "Chat old",
                    createdAt,
                    closedAt: "2026-12-10T10:00:00.000Z",
                    restorable: false,
                    reason: "Gone.",
                },
            ],
        });
        expect(await list({ projectId })).toMatchObject({ chats: [{ id: "project" }] });
    });

    it("offers unique opening texts from open and closed chats in this workspace only", async () => {
        const { store, router } = harness;
        const start = async () =>
            (
                (await router.handle(MSG.SESSION_CREATE, {
                    taskId,
                    type: "claude",
                    mode: "sdk",
                })) as { sessionId: string }
            ).sessionId;
        const message = (text: string, extra = {}) =>
            JSON.stringify({
                v: 1,
                event: { type: "item.upsert", item: { kind: "user_message", text, ...extra } },
            });
        const old = await start();
        await store.appendSdkSessionEvents(taskId, old, [
            message("Open chat"),
            message("Follow-up"),
        ]);
        const closedAt = "2026-12-12T10:00:00.000Z";
        for (const [id, line] of Object.entries({
            first: message("Review\nthis change", { attachments: [{ id: "old" }] }),
            duplicate: message("Open chat"),
            command: message("/compact"),
            agent: message("From agent", { sender: { sessionId: "agent" } }),
            truncated: message("Part", { textTruncated: true }),
            huge: message("x".repeat(70000)),
            internal: message("Automation"),
            automated: message("Closed step"),
            legacy: message("Old step"),
            elsewhere: message("Project chat"),
        })) {
            const elsewhere = id === "elsewhere";
            await store.appendSdkSessionEvents(elsewhere ? projectId : taskId, id, [
                line,
                message("Second"),
            ]);
            await addEntry(
                id,
                elsewhere ? { projectId } : { taskId },
                closedAt,
                id === "internal"
                    ? { internal: true }
                    : id === "automated"
                      ? { automatedOpening: true }
                      : id === "legacy"
                        ? { labelSource: "fixed" }
                        : {},
            );
        }
        const sessionId = await start();
        await store.appendSdkSessionEvents(taskId, sessionId, [message("Self")]);
        const payload = { sessionId, projectId };
        expect(await router.handle(MSG.SDK_SESSION_STARTERS, payload)).toEqual({
            starters: ["Open chat", "Review\nthis change"],
        });
        expect(
            await router.handle(MSG.SDK_SESSION_STARTERS, payload, {
                principal: "mobile",
                clientId: "phone",
                mobileSessionId: "revoked",
            }),
        ).toEqual({ starters: [] });
    });

    it("needs exactly one owner", async () => {
        await expectRejects(list({}), "Either 'taskId' or 'projectId' is required");
        await expectRejects(list({ taskId, projectId }), "Either 'taskId' or 'projectId'");
    });

    it("restores a terminal chat at the size of its tab", async () => {
        await addEntry("cli", { taskId }, "2026-12-20T10:00:00.000Z", { mode: "cli" });
        expect(
            await harness.router.handle(MSG.CLOSED_CHAT_RESTORE, {
                sessionId: "cli",
                cols: 91,
                rows: 33,
            }),
        ).toEqual({ sessionId: "cli", outcome: "resumed" });
        expect(harness.ptyManager.spawns[0]).toMatchObject({ cols: 91, rows: 33 });
    });

    it("deletes a chat and says so", async () => {
        await addEntry("one", { taskId }, "2026-12-20T10:00:00.000Z");
        harness.broadcasts.length = 0;
        await harness.router.handle(MSG.CLOSED_CHAT_DELETE, { sessionId: "one" });
        expect(harness.closedChats.all()).toEqual([]);
        expect(harness.broadcasts).toEqual([
            { type: MSG.CLOSED_CHATS_CHANGED, payload: { taskId } },
        ]);
    });
});
