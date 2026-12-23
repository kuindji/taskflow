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
