import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "fs/promises";
import { MSG, type SessionCreatePayload, type SessionCreateResponse } from "@taskflow/shared";
import type { ClientContext } from "../../ws/router";
import { expectRejects } from "../../../tests/expect-rejects";
import { createSdkSessionHarness } from "../../../tests/fake-sdk";

type Harness = Awaited<ReturnType<typeof createSdkSessionHarness>>;

const MOBILE: ClientContext = { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" };
/** The same pairing after a reconnect: new socket, same pairing id. */
const MOBILE_RECONNECTED: ClientContext = {
    clientId: "m1-reconnected",
    principal: "mobile",
    mobileSessionId: "mob-1",
};
const OTHER_PHONE: ClientContext = {
    clientId: "m2",
    principal: "mobile",
    mobileSessionId: "mob-2",
};

describe("SESSION_CREATE launchId makes retries idempotent", () => {
    let h: Harness;
    let taskId: string;

    beforeEach(async () => {
        h = await createSdkSessionHarness("taskflow-launch-id-");
        h.activeMobileSessions.add("mob-2");
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        const task = await h.store.createTask({
            projectId: project.id,
            title: "Task",
            description: "",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        taskId = task.id;
    });

    afterEach(async () => {
        await h.sdkManager.stopAllSessions();
        await rm(h.tempDir, { recursive: true, force: true });
    });

    function create(
        ctx: ClientContext,
        overrides: Partial<SessionCreatePayload> = {},
    ): Promise<SessionCreateResponse> {
        return h.router.handle(
            MSG.SESSION_CREATE,
            { taskId, type: "claude", mode: "sdk", launchId: "launch-1", ...overrides },
            ctx,
        ) as Promise<SessionCreateResponse>;
    }

    async function taskSessionIds(): Promise<string[]> {
        const task = await h.store.getTask(taskId);
        return (task?.sessions ?? []).map((s) => s.id);
    }

    test("a retry while the first launch is still starting joins it", async () => {
        let releaseStart: () => void = () => {};
        const startGate = new Promise<void>((resolve) => {
            releaseStart = resolve;
        });
        h.driver.beforeStart = () => startGate;

        const first = create(MOBILE);
        const retry = create(MOBILE_RECONNECTED);
        releaseStart();
        const [a, b] = await Promise.all([first, retry]);

        expect(b.sessionId).toBe(a.sessionId);
        expect(h.driver.instances).toHaveLength(1);
        expect(await taskSessionIds()).toEqual([a.sessionId]);
    });

    test("a retry after the reply was lost returns the session already created", async () => {
        const first = await create(MOBILE);
        const retry = await create(MOBILE_RECONNECTED);

        expect(retry).toEqual(first);
        expect(h.driver.instances).toHaveLength(1);
    });

    test("a retry after a failed launch starts a new session", async () => {
        let failNext = true;
        h.driver.beforeStart = async () => {
            if (failNext) {
                failNext = false;
                throw new Error("driver start failed");
            }
        };

        await expectRejects(create(MOBILE), "driver start failed");
        const retry = await create(MOBILE);

        expect(h.driver.instances).toHaveLength(1);
        expect(await taskSessionIds()).toContain(retry.sessionId);
    });

    test("the same launchId from another pairing or without one starts separate sessions", async () => {
        const mine = await create(MOBILE);
        const theirs = await create(OTHER_PHONE);
        const desktop = await create({ clientId: "desktop" });
        const noLaunchId = await create(MOBILE, { launchId: undefined });

        const ids = new Set([mine, theirs, desktop, noLaunchId].map((r) => r.sessionId));
        expect(ids.size).toBe(4);
        expect(h.driver.instances).toHaveLength(4);
    });

    test("reusing a launchId for a different request is rejected", async () => {
        await create(MOBILE);
        await expectRejects(create(MOBILE, { type: "codex" }), "launchId");
        expect(h.driver.instances).toHaveLength(1);
    });

    test("a malformed launchId is rejected before anything starts", async () => {
        await expectRejects(create(MOBILE, { launchId: "" }), "launchId");
        await expectRejects(create(MOBILE, { launchId: "x".repeat(200) }), "launchId");
        expect(h.driver.instances).toHaveLength(0);
    });
});
