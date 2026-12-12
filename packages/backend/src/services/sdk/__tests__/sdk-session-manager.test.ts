import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { MSG, type SdkStreamEnvelope, type SessionOwnerRef, type WsEvent } from "@taskflow/shared";
import { TaskStore } from "../../task-store";
import { TrayStateTracker } from "../../tray-state-tracker";
import { KeyedQueue } from "../../keyed-queue";
import {
    SDK_MAX_FIELD_BYTES,
    SDK_MAX_LIVE_EVENT_BYTES,
    SDK_MAX_SNAPSHOT_BYTES,
    SDK_STOP_HANDLE_TIMEOUT_MS,
    SDK_STOP_KILL_GRACE_MS,
    SDK_STOP_TERM_GRACE_MS,
    SdkSessionManager,
} from "../sdk-session-manager";
import type { SdkDriverHandle } from "../types";
import { ApiRouter } from "../../../api/router";
import { registerApiRoutes } from "../../../api/routes";
import { registerTaskRoutes } from "../../../api/routes/task-routes";
import { Router } from "../../../ws/router";
import { createServer } from "../../../ws/server";
import { parseUiOrigins } from "../../../ws/auth";
import { SettingsStore } from "../../settings-store";
import type { BrowserTabService } from "../../browser-tab-service";
import { DevServerStore } from "../../dev-server-store";
import { createDevServerService } from "../../dev-server-service";
import { expectRejects } from "../../../../tests/expect-rejects";

class FakeHandle implements SdkDriverHandle {
    prompts: string[] = [];
    responses: unknown[] = [];
    configs: unknown[] = [];
    interrupted = 0;
    closed = false;
    closeGate: Promise<void> | null = null;

    async sendPrompt(text: string): Promise<void> {
        this.prompts.push(text);
    }

    async interrupt(): Promise<void> {
        this.interrupted += 1;
    }

    async respondRequest(payload: unknown): Promise<void> {
        this.responses.push(payload);
    }

    async setConfig(payload: unknown): Promise<void> {
        this.configs.push(payload);
    }

    async close(): Promise<void> {
        if (this.closeGate) await this.closeGate;
        this.closed = true;
    }
}

describe("SdkSessionManager", () => {
    let tempDir: string;
    let projectPath: string;
    let store: TaskStore;
    let tray: TrayStateTracker;
    let queue: KeyedQueue;
    let broadcasts: WsEvent[];
    let unicastEvents: Array<{ clientId: string; event: WsEvent }>;
    let owners: Map<string, SessionOwnerRef>;
    let activeMobileSessions: Set<string>;
    let stoppedPids: number[];
    let manager: SdkSessionManager;

    beforeEach(async () => {
        tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-sdk-mgr-")));
        projectPath = join(tempDir, "project");
        await mkdir(projectPath, { recursive: true });
        store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir: join(tempDir, "session-logs"),
            taskLogsDir: join(tempDir, "task-logs"),
            masterSessionsFile: join(tempDir, "master.json"),
        });
        await store.init();
        tray = new TrayStateTracker({ activityTimeoutMs: 15 });
        queue = new KeyedQueue();
        broadcasts = [];
        unicastEvents = [];
        owners = new Map();
        activeMobileSessions = new Set(["mob-1"]);
        stoppedPids = [];
        manager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: (event) => broadcasts.push(event),
            sendToClient: (clientId, event) => {
                unicastEvents.push({ clientId, event });
                return true;
            },
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            isMobileSessionActive: (id) => activeMobileSessions.has(id),
            stopProcess: async (pid) => {
                stoppedPids.push(pid);
                return { status: "stopped" };
            },
            coalesceWindowMs: 25,
        });
    });

    afterEach(async () => {
        await manager.stopAllSessions();
        await rm(tempDir, { recursive: true, force: true });
    });

    test("coalesces deltas, splits chunks <= 64 KiB, flushes before non-deltas, and forces snapshot on generation change", async () => {
        owners.set("s1", { taskId: "t1" });
        const handle = new FakeHandle();
        const reg = manager.registerLiveSession({
            sessionId: "s1",
            agentType: "claude",
            handle,
        });

        const sub1 = await manager.subscribe("c1", "s1");
        expect(sub1.kind).toBe("snapshot");
        if (sub1.kind !== "snapshot") throw new Error("expected snapshot");
        expect(sub1.snapshot.generation).toBe(reg.generation);

        reg.onEvent({
            type: "turn.started",
            turnId: "turn-1",
            startedAt: "2026-12-11T10:00:00.000Z",
        });
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "item-1",
                turnId: "turn-1",
                createdAt: "2026-12-11T10:00:00.000Z",
                kind: "assistant_message",
                text: "",
                streaming: true,
            },
        });

        // Push multiple small deltas plus an oversized > 64 KiB delta
        const big = "x".repeat(80 * 1024);
        reg.onEvent({
            type: "item.delta",
            turnId: "turn-1",
            itemId: "item-1",
            field: "text",
            delta: "hello ",
        });
        reg.onEvent({
            type: "item.delta",
            turnId: "turn-1",
            itemId: "item-1",
            field: "text",
            delta: big,
        });

        // Turn completion flushes coalesced deltas synchronously BEFORE turn.completed
        reg.onEvent({
            type: "turn.completed",
            turnId: "turn-1",
            status: "completed",
            finishedAt: "2026-12-11T10:00:02.000Z",
        });

        const envelopes = unicastEvents
            .filter((e) => e.clientId === "c1" && e.event.type === MSG.SDK_SESSION_EVENT)
            .map((e) => e.event.payload as SdkStreamEnvelope);
        const deltaEvents = envelopes.filter((e) => e.event.type === "item.delta");
        expect(deltaEvents.length).toBeGreaterThanOrEqual(2);
        for (const ev of deltaEvents) {
            if (ev.event.type === "item.delta") {
                expect(Buffer.byteLength(ev.event.delta, "utf-8")).toBeLessThanOrEqual(
                    SDK_MAX_FIELD_BYTES,
                );
            }
        }
        const reassembled = deltaEvents
            .map((e) => (e.event.type === "item.delta" ? e.event.delta : ""))
            .join("");
        expect(reassembled).toBe("hello " + big);
        expect(envelopes.at(-1)?.event.type).toBe("turn.completed");

        // Re-subscribing with matching generation returns delta
        const deltaSub = await manager.subscribe("c1", "s1", {
            afterGeneration: reg.generation,
            afterSequence: 1,
        });
        expect(deltaSub.kind).toBe("delta");
        if (deltaSub.kind !== "delta") throw new Error("expected delta");
        expect(deltaSub.events[0].sequence).toBe(2);

        // Re-subscribing with a stale generation forces a full snapshot
        const staleSub = await manager.subscribe("c1", "s1", {
            afterGeneration: "old-generation-uuid",
            afterSequence: 1,
        });
        expect(staleSub.kind).toBe("snapshot");
    });

    test("enforces whole-frame byte budgets, supports getHistoryPage and paginated getItemDetail", async () => {
        owners.set("s-budget", { taskId: "t1" });
        const handle = new FakeHandle();
        const reg = manager.registerLiveSession({
            sessionId: "s-budget",
            agentType: "claude",
            handle,
        });
        await manager.subscribe("c1", "s-budget");

        const hugeText = "A".repeat(150 * 1024);
        const hugeMarkdown = "# Plan\n" + "M".repeat(140 * 1024);
        const hugeOutput = "O".repeat(160 * 1024);

        // Create 25 large items (> 1 MiB combined after 64 KiB field truncation) to trigger snapshot paging
        for (let i = 0; i < 25; i += 1) {
            reg.onEvent({
                type: "item.upsert",
                item: {
                    id: `msg-${i}`,
                    turnId: "t1",
                    createdAt: "2026-12-11T10:00:00.000Z",
                    kind: "assistant_message",
                    text: i === 24 ? hugeText : `${i}:` + "z".repeat(70 * 1024),
                    streaming: false,
                },
            });
        }
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "plan-1",
                turnId: "t1",
                createdAt: "2026-12-11T10:00:01.000Z",
                kind: "proposed_plan",
                markdown: hugeMarkdown,
                streaming: false,
                status: "proposed",
            },
        });
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "cmd-1",
                turnId: "t1",
                createdAt: "2026-12-11T10:00:02.000Z",
                kind: "command_execution",
                command: "bun test",
                status: "completed",
                output: hugeOutput,
                exitCode: 0,
            },
        });

        // Every live event envelope stayed <= 256 KiB and marked truncated fields
        for (const entry of unicastEvents) {
            const bytes = Buffer.byteLength(JSON.stringify(entry.event.payload), "utf-8");
            expect(bytes).toBeLessThanOrEqual(SDK_MAX_LIVE_EVENT_BYTES);
        }

        const sub = await manager.subscribe("c2", "s-budget");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind !== "snapshot") throw new Error("expected snapshot");
        expect(Buffer.byteLength(JSON.stringify(sub.snapshot), "utf-8")).toBeLessThanOrEqual(
            SDK_MAX_SNAPSHOT_BYTES,
        );
        expect(sub.snapshot.hasMoreHistory).toBe(true);
        expect(sub.snapshot.historyCursor).toBeDefined();

        const planItem = sub.snapshot.items.find((i) => i.id === "plan-1");
        expect(planItem?.kind === "proposed_plan" && planItem.markdownTruncated).toBe(true);
        const cmdItem = sub.snapshot.items.find((i) => i.id === "cmd-1");
        expect(cmdItem?.kind === "command_execution" && cmdItem.outputTruncated).toBe(true);
        const msg24 = sub.snapshot.items.find((i) => i.id === "msg-24");
        expect(msg24?.kind === "assistant_message" && msg24.textTruncated).toBe(true);

        // Page backwards until all 27 items are collected without duplicates
        const seenIds = new Set(sub.snapshot.items.map((i) => i.id));
        let cursor = sub.snapshot.historyCursor ?? null;
        while (cursor !== null) {
            const page = await manager.getHistoryPage("s-budget", cursor, 200 * 1024);
            for (const item of page.items) {
                expect(seenIds.has(item.id)).toBe(false);
                seenIds.add(item.id);
            }
            cursor = page.nextCursor;
            expect(page.hasMore).toBe(cursor !== null);
        }
        expect(seenIds.size).toBe(27);

        // Paginated getItemDetail retrieves the complete un-truncated command output
        let reconstructed = "";
        let offset: number | null = 0;
        let totalBytes = 0;
        while (offset !== null) {
            const detail = await manager.getItemDetail(
                "s-budget",
                "cmd-1",
                "output",
                offset,
                64 * 1024,
            );
            totalBytes = detail.totalBytes;
            reconstructed += detail.chunk;
            offset = detail.nextOffset;
        }
        expect(totalBytes).toBe(Buffer.byteLength(hugeOutput, "utf-8"));
        expect(reconstructed).toBe(hugeOutput);
    });

    test("scoped sdk-agent token works before publication and after move, blocks unauthorized routes/WS, and revokes on stopSession", async () => {
        const project = await store.addProject({ name: "proj", path: projectPath });
        const taskA = await store.createTask({
            projectId: project.id,
            title: "A",
            description: "",
        });
        const taskB = await store.createTask({
            projectId: project.id,
            title: "B",
            description: "",
        });

        const apiRouter = new ApiRouter();
        apiRouter.setTaskProjectResolver(
            async (taskId) => (await store.getTask(taskId))?.projectId ?? null,
        );
        registerApiRoutes({
            apiRouter,
            taskStore: store,
            ptyManager: {
                has: () => false,
                close: () => {},
                getSnapshot: async () => ({}),
            } as never,
            broadcast: () => {},
            settingsStore: new SettingsStore(join(tempDir, "settings.json")),
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            sessionLifecycle: {
                createSession: async () => "",
                resumeSession: async (id) => id,
                removeSessionFromOwner: async () => {},
                moveSession: async () => {},
                renameSession: async () => false,
                getSessionOwner: async () => null,
                getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            },
            schedulerService: {} as never,
            trayStateTracker: tray,
            notificationStore: {} as never,
            devServerService: {
                list: async () => [],
                add: async () => ({
                    id: "d1",
                    pid: 123,
                    label: "web",
                    projectId: project.id,
                    createdAt: "",
                }),
                remove: async () => false,
                removeByPid: async () => false,
                stop: async () => ({ ok: true as const }),
            } as never,
            browserTabService: {
                list: async () => [],
                closeForOwner: async () => {},
            } as unknown as BrowserTabService,
            cdpGateway: {
                open: () => {},
                message: () => {},
                close: () => {},
                versionJson: async () => ({}),
                listJson: async () => [],
            },
            cdpKeyFor: () => "cdp-key",
            scheduleStore: {} as never,
            shells: [],
            systemShellPath: null,
            runtimes: [],
            editors: [],
            generateScheduleName: async () => "sched",
            remoteAgentService: {} as never,
        });

        const wsRouter = new Router();
        const masterToken = "M".repeat(43);
        const server = createServer(
            wsRouter,
            0,
            apiRouter,
            undefined,
            {
                token: masterToken,
                allowedOrigins: parseUiOrigins(undefined),
                verifyAgentToken: (t) => manager.verifyAgentToken(t),
            },
            { instanceId: "main", backendUid: "uid-1" },
        );
        const started = await server.start();
        try {
            // Starting phase (before publication): owner exists only in startup reservation map
            owners.set("sdk-1", { taskId: taskA.id });
            manager.beginSessionLaunch("sdk-1", { mobileSessionId: "mob-1" });
            const agentToken = manager.mintAgentToken("sdk-1");
            const headers = { Authorization: `Bearer ${agentToken}` };

            // Owner lookup returns BOTH taskId and projectId during startup before publication
            const ownerBefore = await fetch(
                `http://127.0.0.1:${started.port}/api/sessions/sdk-1/owner`,
                { headers },
            );
            expect(ownerBefore.status).toBe(200);
            expect(await ownerBefore.json()).toEqual({
                taskId: taskA.id,
                projectId: project.id,
            });

            // Another session's owner lookup is forbidden
            const otherOwner = await fetch(
                `http://127.0.0.1:${started.port}/api/sessions/other-session/owner`,
                { headers },
            );
            expect(otherOwner.status).toBe(403);

            // Own task log route succeeds
            const logA = await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskA.id}/log`, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({ type: "info", message: "hello from sdk-agent" }),
            });
            expect(logA.status).toBe(201);

            // Another task log route is forbidden
            const logB = await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskB.id}/log`, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({ type: "info", message: "wrong task" }),
            });
            expect(logB.status).toBe(403);

            // Disallowed routes: /api/browser/tabs, /api/settings, WS upgrade
            const browserRes = await fetch(`http://127.0.0.1:${started.port}/api/browser/tabs`, {
                headers,
            });
            expect(browserRes.status).toBe(403);
            const settingsRes = await fetch(`http://127.0.0.1:${started.port}/api/settings`, {
                headers,
            });
            expect(settingsRes.status).toBe(403);
            const wsUpgrade = await fetch(`http://127.0.0.1:${started.port}/`, {
                headers: { ...headers, Upgrade: "websocket" },
            });
            expect(wsUpgrade.status).toBe(403);

            // Now register live session and move owner from Task A to Task B
            manager.registerLiveSession({
                sessionId: "sdk-1",
                agentType: "claude",
                handle: new FakeHandle(),
            });
            owners.set("sdk-1", { taskId: taskB.id });

            const ownerAfterMove = await fetch(
                `http://127.0.0.1:${started.port}/api/sessions/sdk-1/owner`,
                { headers },
            );
            expect(ownerAfterMove.status).toBe(200);
            expect(await ownerAfterMove.json()).toEqual({
                taskId: taskB.id,
                projectId: project.id,
            });
            // Old Task A is now rejected; new Task B is accepted
            expect(
                (
                    await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskA.id}/log`, {
                        method: "POST",
                        headers: { ...headers, "Content-Type": "application/json" },
                        body: JSON.stringify({ type: "info", message: "stale task" }),
                    })
                ).status,
            ).toBe(403);
            expect(
                (
                    await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskB.id}/log`, {
                        method: "POST",
                        headers: { ...headers, "Content-Type": "application/json" },
                        body: JSON.stringify({ type: "info", message: "moved task" }),
                    })
                ).status,
            ).toBe(201);

            // stopSession revokes token immediately
            await manager.stopSession("sdk-1");
            const afterStop = await fetch(
                `http://127.0.0.1:${started.port}/api/sessions/sdk-1/owner`,
                { headers },
            );
            expect(afterStop.status).toBe(401);
        } finally {
            started.stop();
        }
    });

    test("stopSession during active turn and pending approval refuses new prompts, cancels approval, and drains writes", async () => {
        owners.set("s-stop", { taskId: "t-stop" });
        tray.registerSession("s-stop", "claude");
        const handle = new FakeHandle();
        let releaseClose!: () => void;
        handle.closeGate = new Promise<void>((resolve) => {
            releaseClose = resolve;
        });

        const reg = manager.registerLiveSession({
            sessionId: "s-stop",
            agentType: "claude",
            handle,
        });
        await manager.subscribe("c1", "s-stop");

        reg.onEvent({
            type: "turn.started",
            turnId: "turn-1",
            startedAt: "2026-12-11T10:00:00.000Z",
        });
        reg.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-1",
                sessionId: "s-stop",
                turnId: "turn-1",
                kind: "approval",
                requestKind: "command",
                title: "Run rm",
                command: "echo hi",
                createdAt: "2026-12-11T10:00:01.000Z",
                options: ["allow_once", "deny"],
            },
        });
        expect(manager.getPendingRequestCounts()).toEqual({ "s-stop": 1 });

        const stopPromise = manager.stopSession("s-stop");
        // While closing, activeSessionCount still counts it and new prompts are refused
        expect(manager.activeSessionCount()).toBe(1);
        await expectRejects(manager.sendPrompt("s-stop", "more work"), "closing");

        // Pending approval was immediately cancelled
        expect(manager.getPendingRequestCounts()).toEqual({});
        expect(
            broadcasts.some(
                (ev) =>
                    ev.type === MSG.SDK_PENDING_REQUESTS_CHANGED &&
                    (ev.payload as { sessionId: string; count: number }).count === 0,
            ),
        ).toBe(true);

        releaseClose();
        await stopPromise;
        expect(handle.closed).toBe(true);
        expect(manager.activeSessionCount()).toBe(0);

        // Persisted .sdk.jsonl writes drained cleanly
        const lines = await store.readSdkSessionEvents("t-stop", "s-stop");
        expect(lines.length).toBeGreaterThanOrEqual(2);
    });

    test("atomic mobile pairing revocation blocks token minting, revokes live/starting tokens, and unsubscribes on move to master", async () => {
        owners.set("s-start", { taskId: "t1" });
        manager.beginSessionLaunch("s-start", { mobileSessionId: "mob-1" });
        activeMobileSessions.delete("mob-1");
        expect(() => manager.mintAgentToken("s-start")).toThrow("revoked");
        manager.endSessionLaunch("s-start", { cleanupToken: true });

        // Desktop-started session later controlled by mobile binds association and revokes on device revocation
        activeMobileSessions.add("mob-2");
        owners.set("s-desk", { taskId: "t1" });
        const handle = new FakeHandle();
        const reg = manager.registerLiveSession({
            sessionId: "s-desk",
            agentType: "claude",
            handle,
        });
        const token = manager.mintAgentToken("s-desk");
        await manager.subscribe("mob-client", "s-desk", {
            callerCtx: { clientId: "mob-client", principal: "mobile", mobileSessionId: "mob-2" },
        });
        await manager.sendPrompt("s-desk", "hi from phone", {
            clientId: "mob-client",
            principal: "mobile",
            mobileSessionId: "mob-2",
        });
        expect(handle.prompts).toEqual(["hi from phone"]);

        // Moving to master unsubscribes mobile client immediately
        owners.set("s-desk", { master: true });
        manager.onSessionOwnerChanged("s-desk", { master: true });
        unicastEvents.length = 0;
        reg.onEvent({
            type: "turn.started",
            turnId: "t-after-move",
            startedAt: "2026-12-11T10:01:00.000Z",
        });
        expect(unicastEvents.filter((e) => e.clientId === "mob-client")).toEqual([]);

        // Revoking mob-2 revokes the desktop session's sdk-agent token because mob-2 controlled it
        owners.set("s-desk", { taskId: "t1" });
        expect(manager.verifyAgentToken(token)).not.toBeNull();
        activeMobileSessions.delete("mob-2");
        manager.revokeAgentTokensForMobileSession("mob-2");
        expect(manager.verifyAgentToken(token)).toBeNull();

        // Attempting mobile prompt after revocation aborts before invoking driver
        await expectRejects(
            manager.sendPrompt("s-desk", "after revoke", {
                clientId: "mob-client",
                principal: "mobile",
                mobileSessionId: "mob-2",
            }),
            "revoked",
        );
        expect(handle.prompts).toEqual(["hi from phone"]);
    });

    test("flushes uncheckpointed delta tails on turn completion, keeps checkpoints O(N), and enforces serialized JSON frame budgets", async () => {
        owners.set("s-replay", { taskId: "t1" });
        const handle = new FakeHandle();
        const reg = manager.registerLiveSession({
            sessionId: "s-replay",
            agentType: "claude",
            handle,
        });

        // 1) Short 5-byte delta followed by turn.completed without final upsert must survive replay
        reg.onEvent({
            type: "turn.started",
            turnId: "turn-short",
            startedAt: "2026-12-11T10:00:00.000Z",
        });
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "short-msg",
                turnId: "turn-short",
                createdAt: "2026-12-11T10:00:00.000Z",
                kind: "assistant_message",
                text: "",
                streaming: true,
            },
        });
        reg.onEvent({
            type: "item.delta",
            turnId: "turn-short",
            itemId: "short-msg",
            field: "text",
            delta: "hello",
        });
        reg.onEvent({
            type: "turn.completed",
            turnId: "turn-short",
            status: "completed",
            finishedAt: "2026-12-11T10:00:01.000Z",
        });

        await queue.drain();
        const persistedLines = await store.readSdkSessionEvents("t1", "s-replay");
        const restored = manager.registerLiveSession({
            sessionId: "s-replay-restored",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: persistedLines,
        });
        expect(restored.generation).toBeTruthy();
        const restoredSub = await manager.subscribe("c-restore", "s-replay-restored");
        expect(restoredSub.kind).toBe("snapshot");
        if (restoredSub.kind === "snapshot") {
            const msg = restoredSub.snapshot.items.find((i) => i.id === "short-msg");
            expect(msg?.kind === "assistant_message" && msg.text).toBe("hello");
        }

        // 2) Incremental checkpoints keep disk writes O(N), not O(N^2)
        owners.set("s-linear", { taskId: "t1" });
        const linearReg = manager.registerLiveSession({
            sessionId: "s-linear",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const chunk4k = "y".repeat(4096);
        for (let i = 0; i < 64; i += 1) {
            linearReg.onEvent({
                type: "item.delta",
                turnId: "t-lin",
                itemId: "lin-1",
                field: "output",
                delta: chunk4k,
            });
        }
        linearReg.onEvent({
            type: "turn.completed",
            turnId: "t-lin",
            status: "completed",
            finishedAt: "2026-12-11T10:00:02.000Z",
        });
        await queue.drain();
        const linearLines = await store.readSdkSessionEvents("t1", "s-linear");
        const totalPersistedBytes = linearLines.reduce(
            (sum, line) => sum + Buffer.byteLength(line, "utf-8"),
            0,
        );
        // 256 KiB of payload must stay well under 512 KiB (O(N^2) would be ~8 MiB)
        expect(totalPersistedBytes).toBeLessThan(512 * 1024);

        // 3) Serialized JSON budget on NUL-heavy 64 KiB delta and huge snapshot metadata
        owners.set("s-json", { taskId: "t1" });
        const jsonReg = manager.registerLiveSession({
            sessionId: "s-json",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        await manager.subscribe("c-json", "s-json");
        unicastEvents.length = 0;

        jsonReg.onEvent({
            type: "item.delta",
            turnId: "t-nul",
            itemId: "nul-1",
            field: "output",
            delta: "\u0000".repeat(64 * 1024),
        });
        jsonReg.onEvent({
            type: "turn.completed",
            turnId: "t-nul",
            status: "completed",
            finishedAt: "2026-12-11T10:00:03.000Z",
        });
        const nulEnvelopes = unicastEvents
            .filter((e) => e.clientId === "c-json")
            .map((e) => e.event.payload as SdkStreamEnvelope);
        expect(nulEnvelopes.length).toBeGreaterThan(2);
        for (const env of nulEnvelopes) {
            expect(Buffer.byteLength(JSON.stringify(env), "utf-8")).toBeLessThanOrEqual(
                SDK_MAX_LIVE_EVENT_BYTES,
            );
        }

        // Huge turn history + large pending requests must stay <= 1 MiB snapshot budget
        for (let i = 0; i < 4000; i += 1) {
            jsonReg.onEvent({
                type: "turn.completed",
                turnId: `bulk-turn-${i}`,
                status: "completed",
                finishedAt: "2026-12-11T10:00:03.000Z",
                error: "E".repeat(200),
            });
        }
        for (let i = 0; i < 10; i += 1) {
            jsonReg.onEvent({
                type: "request.opened",
                request: {
                    requestId: `big-req-${i}`,
                    sessionId: "s-json",
                    turnId: "t-big",
                    kind: "approval",
                    requestKind: "command",
                    title: `Req ${i}`,
                    detail: "D".repeat(50 * 1024),
                    createdAt: "2026-12-11T10:00:04.000Z",
                    options: ["allow_once", "deny"],
                },
            });
        }
        const bigSnap = await manager.subscribe("c-json-snap", "s-json");
        expect(bigSnap.kind).toBe("snapshot");
        if (bigSnap.kind === "snapshot") {
            expect(
                Buffer.byteLength(JSON.stringify(bigSnap.snapshot), "utf-8"),
            ).toBeLessThanOrEqual(SDK_MAX_SNAPSHOT_BYTES);
        }

        // 4) Collection items (file_search with 200 long matches, huge todo_list) stay <= 256 KiB live frame
        unicastEvents.length = 0;
        const longMatches = Array.from({ length: 200 }, (_, i) => ({
            path: `src/very/deep/path/file-${i}.ts`,
            line: i + 1,
            preview: "P".repeat(2000),
        }));
        jsonReg.onEvent({
            type: "item.upsert",
            item: {
                id: "search-huge",
                turnId: "t-search",
                createdAt: "2026-12-11T10:00:05.000Z",
                kind: "file_search",
                query: "needle",
                matches: longMatches,
                totalMatches: 200,
                status: "completed",
            },
        });
        jsonReg.onEvent({
            type: "item.upsert",
            item: {
                id: "todo-huge",
                turnId: "t-search",
                createdAt: "2026-12-11T10:00:06.000Z",
                kind: "todo_list",
                items: Array.from({ length: 200 }, (_, i) => ({
                    id: `todo-${i}`,
                    text: "T".repeat(2500),
                    status: "pending" as const,
                })),
            },
        });
        const collectionFrames = unicastEvents.filter((e) => e.clientId === "c-json");
        expect(collectionFrames.length).toBeGreaterThanOrEqual(2);
        for (const frame of collectionFrames) {
            expect(Buffer.byteLength(JSON.stringify(frame.event), "utf-8")).toBeLessThanOrEqual(
                SDK_MAX_LIVE_EVENT_BYTES,
            );
        }

        // 5) Delta-introduced item followed by upserted item preserves exact order across resume
        owners.set("s-order", { taskId: "t1" });
        const orderReg = manager.registerLiveSession({
            sessionId: "s-order",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        orderReg.onEvent({
            type: "turn.started",
            turnId: "turn-order",
            startedAt: "2026-12-11T10:05:00.000Z",
        });
        orderReg.onEvent({
            type: "item.delta",
            turnId: "turn-order",
            itemId: "msg-first",
            field: "text",
            delta: "hi",
        });
        orderReg.onEvent({
            type: "item.delta",
            turnId: "turn-order",
            itemId: "msg-first",
            field: "text",
            delta: " there",
        });
        orderReg.onEvent({
            type: "item.upsert",
            item: {
                id: "cmd-second",
                turnId: "turn-order",
                createdAt: "2026-12-11T10:05:01.000Z",
                kind: "command_execution",
                command: "echo ok",
                status: "completed",
                output: "ok\n",
                exitCode: 0,
            },
        });
        orderReg.onEvent({
            type: "turn.completed",
            turnId: "turn-order",
            status: "completed",
            finishedAt: "2026-12-11T10:05:02.000Z",
        });
        const liveOrder = await manager.subscribe("c-order-live", "s-order");
        expect(liveOrder.kind).toBe("snapshot");
        await queue.drain();
        const orderLines = await store.readSdkSessionEvents("t1", "s-order");
        manager.registerLiveSession({
            sessionId: "s-order-resumed",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: orderLines,
        });
        const resumedOrder = await manager.subscribe("c-order-resumed", "s-order-resumed");
        expect(resumedOrder.kind).toBe("snapshot");
        if (liveOrder.kind === "snapshot" && resumedOrder.kind === "snapshot") {
            expect(liveOrder.snapshot.items.map((i) => i.id)).toEqual(["msg-first", "cmd-second"]);
            expect(resumedOrder.snapshot.items.map((i) => i.id)).toEqual([
                "msg-first",
                "cmd-second",
            ]);
            const msg = resumedOrder.snapshot.items[0];
            expect(msg?.kind === "assistant_message" && msg.text).toBe("hi there");
        }

        // 6) Driver teardown + escalation timeout budget fits strictly inside Electron's 5s quit deadline
        expect(
            SDK_STOP_HANDLE_TIMEOUT_MS + SDK_STOP_TERM_GRACE_MS + SDK_STOP_KILL_GRACE_MS,
        ).toBeLessThan(5_000);
    });

    test("scoped sdk-agent cannot overwrite or delete another owner's dev-server registration by PID", async () => {
        const project = await store.addProject({ name: "proj", path: projectPath });
        const taskA = await store.createTask({
            projectId: project.id,
            title: "A",
            description: "",
        });
        const taskB = await store.createTask({
            projectId: project.id,
            title: "B",
            description: "",
        });

        const devServerStore = new DevServerStore(join(tempDir, "dev-servers.json"));
        const devServerService = createDevServerService({
            store: devServerStore,
            broadcast: () => {},
        });
        await devServerService.add({
            pid: 9999,
            label: "Task A server",
            projectId: project.id,
            taskId: taskA.id,
            sessionId: "sess-a",
        });

        const apiRouter = new ApiRouter();
        apiRouter.setTaskProjectResolver(
            async (tid) => (await store.getTask(tid))?.projectId ?? null,
        );
        registerApiRoutes({
            apiRouter,
            taskStore: store,
            ptyManager: {
                has: () => false,
                close: () => {},
                getSnapshot: async () => ({}),
            } as never,
            broadcast: () => {},
            settingsStore: new SettingsStore(join(tempDir, "settings.json")),
            flowStore: {} as never,
            flowRunner: {} as never,
            gitService: {} as never,
            agents: [],
            sessionLifecycle: {
                createSession: async () => "",
                resumeSession: async (id) => id,
                removeSessionFromOwner: async () => {},
                moveSession: async () => {},
                renameSession: async () => false,
                getSessionOwner: async () => null,
                getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            },
            schedulerService: {} as never,
            trayStateTracker: tray,
            notificationStore: {} as never,
            devServerService,
            browserTabService: { closeForOwner: async () => {} } as unknown as BrowserTabService,
            cdpGateway: {
                open: () => {},
                message: () => {},
                close: () => {},
                versionJson: async () => ({}),
                listJson: async () => [],
            },
            cdpKeyFor: () => "cdp-key",
            scheduleStore: {} as never,
            shells: [],
            systemShellPath: null,
            runtimes: [],
            editors: [],
            generateScheduleName: async () => "sched",
            remoteAgentService: {} as never,
        });

        const server = createServer(
            new Router(),
            0,
            apiRouter,
            undefined,
            {
                token: "M".repeat(43),
                allowedOrigins: parseUiOrigins(undefined),
                verifyAgentToken: (t) => manager.verifyAgentToken(t),
            },
            { instanceId: "main", backendUid: "uid-dev" },
        );
        const started = await server.start();
        try {
            owners.set("sess-b", { taskId: taskB.id });
            manager.registerLiveSession({
                sessionId: "sess-b",
                agentType: "claude",
                handle: new FakeHandle(),
            });
            const tokenB = manager.mintAgentToken("sess-b");
            const headersB = {
                Authorization: `Bearer ${tokenB}`,
                "Content-Type": "application/json",
            };

            // Task B cannot overwrite Task A's PID 9999 registration
            const overwriteRes = await fetch(`http://127.0.0.1:${started.port}/api/dev-servers`, {
                method: "POST",
                headers: headersB,
                body: JSON.stringify({ pid: 9999, label: "Hijacked" }),
            });
            expect(overwriteRes.status).toBe(403);

            // Task B cannot delete Task A's PID 9999 registration
            const deleteRes = await fetch(
                `http://127.0.0.1:${started.port}/api/dev-servers?pid=9999`,
                { method: "DELETE", headers: headersB },
            );
            expect(deleteRes.status).toBe(403);

            const servers = await devServerService.list();
            expect(servers).toHaveLength(1);
            expect(servers[0].taskId).toBe(taskA.id);
            expect(servers[0].label).toBe("Task A server");
        } finally {
            started.stop();
        }
    });

    test("force interrupt invokes stopProcess even when driver interrupt rejects or hangs", async () => {
        // 1) Driver interrupt rejects
        owners.set("s-force-rej", { taskId: "t1" });
        const rejectHandle = new FakeHandle();
        rejectHandle.interrupt = async () => {
            throw new Error("driver pipe disconnected");
        };
        manager.registerLiveSession({
            sessionId: "s-force-rej",
            agentType: "claude",
            handle: rejectHandle,
            childPid: 42421,
            childStartedAt: "2026-12-11T10:00:00.000Z",
        });

        await manager.interrupt("s-force-rej", { force: true });
        expect(stoppedPids).toContain(42421);

        // 2) Driver interrupt hangs forever
        owners.set("s-force-hang", { taskId: "t1" });
        const hangHandle = new FakeHandle();
        hangHandle.interrupt = () => new Promise<void>(() => {});
        manager.registerLiveSession({
            sessionId: "s-force-hang",
            agentType: "claude",
            handle: hangHandle,
            childPid: 42422,
            childStartedAt: "2026-12-11T10:00:00.000Z",
        });

        await manager.interrupt("s-force-hang", { force: true });
        expect(stoppedPids).toContain(42422);
    });

    test("retains SDK session for retry when process termination fails and revalidates mobile access after async eligibility lookup", async () => {
        // 1) Process termination failure surfaces error, keeps session tracked, and allows retry
        let stopperShouldFail = true;
        let onEligibilityCheck: (() => void) | null = null;
        let releaseEligibility!: () => void;

        const customManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            isMobileSessionActive: (id) => activeMobileSessions.has(id),
            isSessionMobileEligible: async () => {
                if (onEligibilityCheck) {
                    const cb = onEligibilityCheck;
                    onEligibilityCheck = null;
                    const gate = new Promise<void>((r) => (releaseEligibility = r));
                    cb();
                    await gate;
                }
                return true;
            },
            stopProcess: async (pid) => {
                stoppedPids.push(pid);
                if (stopperShouldFail) {
                    return { status: "failed", error: `EPERM stopping ${pid}` };
                }
                return { status: "stopped" };
            },
            stopTimeoutMs: 20,
            coalesceWindowMs: 10,
        });

        owners.set("s-fail-stop", { taskId: "t1" });
        const stubbornHandle = new FakeHandle();
        stubbornHandle.close = () => new Promise<void>(() => {});
        customManager.registerLiveSession({
            sessionId: "s-fail-stop",
            agentType: "claude",
            handle: stubbornHandle,
            childPid: 55111,
            childStartedAt: "2026-12-11T10:00:00.000Z",
        });

        await expectRejects(customManager.stopSession("s-fail-stop"), "EPERM stopping 55111");
        expect(customManager.has("s-fail-stop")).toBe(true);
        expect(customManager.activeSessionCount()).toBe(1);

        // Retry succeeds once stopper can terminate the process
        stopperShouldFail = false;
        await customManager.stopSession("s-fail-stop");
        expect(customManager.has("s-fail-stop")).toBe(false);
        expect(customManager.activeSessionCount()).toBe(0);

        // 2) Mobile read RPCs reject if pairing is revoked or owner moves to master during async lookup
        owners.set("s-mob-race", { taskId: "t1" });
        const raceReg = customManager.registerLiveSession({
            sessionId: "s-mob-race",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        raceReg.onEvent({
            type: "item.upsert",
            item: {
                id: "secret-item",
                turnId: "t-sec",
                createdAt: "2026-12-11T10:00:00.000Z",
                kind: "assistant_message",
                text: "sensitive",
                streaming: false,
            },
        });

        // Case A: owner moves to master while subscribe's async lookup is pending
        onEligibilityCheck = () => {
            owners.set("s-mob-race", { master: true });
            customManager.onSessionOwnerChanged("s-mob-race", { master: true });
            releaseEligibility();
        };
        await expectRejects(
            customManager.subscribe("c-mob-race", "s-mob-race", {
                callerCtx: {
                    clientId: "c-mob-race",
                    principal: "mobile",
                    mobileSessionId: "mob-1",
                },
            }),
            "not accessible from mobile",
        );

        // Case B: pairing is revoked while getItemDetail's async lookup is pending
        owners.set("s-mob-race", { taskId: "t1" });
        activeMobileSessions.add("mob-race");
        onEligibilityCheck = () => {
            activeMobileSessions.delete("mob-race");
            releaseEligibility();
        };
        await expectRejects(
            customManager.getItemDetail("s-mob-race", "secret-item", "text", 0, 1024, {
                clientId: "c-mob-race",
                principal: "mobile",
                mobileSessionId: "mob-race",
            }),
            "revoked",
        );

        // Case C: owner moves to master while getHistoryPage's async lookup is pending
        onEligibilityCheck = () => {
            owners.set("s-mob-race", { master: true });
            releaseEligibility();
        };
        await expectRejects(
            customManager.getHistoryPage("s-mob-race", "1", 4096, {
                clientId: "c-mob-race",
                principal: "mobile",
                mobileSessionId: "mob-1",
            }),
            "not accessible from mobile",
        );

        await customManager.stopAllSessions();
    });

    test("blocks PATCH /api/tasks/:taskId for sdk-agent, surfaces failed force interrupts, and scopes natural exits to generation", async () => {
        // 1) Generation-scoped handleNaturalExit ignores stale exits from an older generation
        owners.set("s-gen-guard", { taskId: "t1" });
        const staleGen = "gen-old";
        const liveHandle = new FakeHandle();
        const liveReg = manager.registerLiveSession({
            sessionId: "s-gen-guard",
            agentType: "claude",
            handle: liveHandle,
        });
        const liveToken = manager.mintAgentToken("s-gen-guard");
        manager.handleNaturalExit("s-gen-guard", staleGen);
        expect(manager.isLive("s-gen-guard")).toBe(true);
        expect(manager.verifyAgentToken(liveToken)).not.toBeNull();
        expect(liveReg.generation).not.toBe(staleGen);

        // 2) Failed force interrupt throws instead of silently succeeding
        const failingManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopProcess: async (pid) => ({ status: "failed", error: `still running ${pid}` }),
            stopTimeoutMs: 20,
        });
        owners.set("s-int-fail", { taskId: "t1" });
        failingManager.registerLiveSession({
            sessionId: "s-int-fail",
            agentType: "claude",
            handle: new FakeHandle(),
            childPid: 77701,
            childStartedAt: "2026-12-11T10:00:00.000Z",
        });
        await expectRejects(
            failingManager.interrupt("s-int-fail", { force: true }),
            "still running 77701",
        );

        // 3) Scoped sdk-agent token can GET own task but is forbidden from PATCH /api/tasks/:taskId
        const project = await store.addProject({ name: "proj-patch", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "Original Title",
            description: "",
        });
        owners.set("s-task-ro", { taskId: task.id });
        manager.registerLiveSession({
            sessionId: "s-task-ro",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const taskToken = manager.mintAgentToken("s-task-ro");

        const apiRouter = new ApiRouter();
        apiRouter.setTaskProjectResolver(
            async (tid) => (await store.getTask(tid))?.projectId ?? null,
        );
        registerTaskRoutes({
            apiRouter,
            taskStore: store,
            ptyManager: { close: () => {} } as never,
            broadcast: () => {},
            gitService: {} as never,
            browserTabService: { closeForOwner: async () => {} },
            flowStore: { getFlowRunsForOwner: async () => [] } as never,
            flowRunner: { failFlowByIds: async () => {} } as never,
        });
        const masterToken = "P".repeat(43);
        const server = createServer(
            new Router(),
            0,
            apiRouter,
            undefined,
            {
                token: masterToken,
                allowedOrigins: parseUiOrigins(undefined),
                verifyAgentToken: (t) => manager.verifyAgentToken(t),
            },
            { instanceId: "main", backendUid: "uid-patch" },
        );
        const started = await server.start();
        try {
            const getRes = await fetch(`http://127.0.0.1:${started.port}/api/tasks/${task.id}`, {
                headers: { Authorization: `Bearer ${taskToken}` },
            });
            expect(getRes.status).toBe(200);

            const patchRes = await fetch(`http://127.0.0.1:${started.port}/api/tasks/${task.id}`, {
                method: "PATCH",
                headers: {
                    Authorization: `Bearer ${taskToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ title: "Hijacked" }),
            });
            expect(patchRes.status).toBe(403);
            expect((await store.getTask(task.id))?.title).toBe("Original Title");

            // 4) Moving session mid-request rejects in-flight POST /api/tasks/:taskId/log before write
            const taskB = await store.createTask({
                projectId: project.id,
                title: "Task B",
                description: "",
            });
            const origGetTask = store.getTask.bind(store);
            let movedDuringRead = false;
            store.getTask = async (id: string) => {
                const res = await origGetTask(id);
                if (id === task.id && !movedDuringRead) {
                    movedDuringRead = true;
                    owners.set("s-task-ro", { taskId: taskB.id });
                }
                return res;
            };
            try {
                const staleLogRes = await fetch(
                    `http://127.0.0.1:${started.port}/api/tasks/${task.id}/log`,
                    {
                        method: "POST",
                        headers: {
                            Authorization: `Bearer ${taskToken}`,
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({ type: "info", message: "stale owner write" }),
                    },
                );
                expect(staleLogRes.status).toBe(403);
                expect(await store.getTaskLog(task.id)).toEqual([]);
            } finally {
                store.getTask = origGetTask;
            }
        } finally {
            started.stop();
        }

        // 5) request.resolved free-text answers and session.config options stay within 256 KiB frame, 512 KiB ring, and 1 MiB snapshot caps
        owners.set("s-all-caps", { taskId: "t1" });
        const capReg = manager.registerLiveSession({
            sessionId: "s-all-caps",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const initialSub = await manager.subscribe("c-caps", "s-all-caps");
        expect(initialSub.kind).toBe("snapshot");
        const initialSeq = initialSub.kind === "snapshot" ? initialSub.snapshot.lastSequence : 0;
        unicastEvents.length = 0;

        capReg.onEvent({
            type: "request.resolved",
            requestId: "req-huge-answer",
            answers: { q1: "A".repeat(600 * 1024) },
        });
        capReg.onEvent({
            type: "session.config",
            config: {
                model: "claude-opus",
                options: {
                    hugeBlob: "X".repeat(1024 * 1024),
                    models: Array.from({ length: 2000 }, (_, i) => `m-${i}-${"Y".repeat(600)}`),
                },
            },
        });

        const capFrames = unicastEvents.filter((e) => e.clientId === "c-caps");
        expect(capFrames).toHaveLength(2);
        for (const frame of capFrames) {
            expect(Buffer.byteLength(JSON.stringify(frame.event), "utf-8")).toBeLessThanOrEqual(
                SDK_MAX_LIVE_EVENT_BYTES,
            );
        }

        const deltaReplay = await manager.subscribe("c-caps-delta", "s-all-caps", {
            afterGeneration: capReg.generation,
            afterSequence: initialSeq,
        });
        if (deltaReplay.kind === "delta") {
            expect(
                Buffer.byteLength(JSON.stringify(deltaReplay.events), "utf-8"),
            ).toBeLessThanOrEqual(512 * 1024);
        }

        const capSnap = await manager.subscribe("c-caps-snap", "s-all-caps");
        expect(capSnap.kind).toBe("snapshot");
        if (capSnap.kind === "snapshot") {
            expect(
                Buffer.byteLength(JSON.stringify(capSnap.snapshot), "utf-8"),
            ).toBeLessThanOrEqual(SDK_MAX_SNAPSHOT_BYTES);
        }

        // 6) Large 5 MiB command output is chunked on disk and preserved in full across resume
        owners.set("s-5mb", { taskId: "t1" });
        const fiveMbReg = manager.registerLiveSession({
            sessionId: "s-5mb",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const fiveMbOutput = "Z".repeat(5 * 1024 * 1024);
        fiveMbReg.onEvent({
            type: "item.upsert",
            item: {
                id: "cmd-5mb",
                turnId: "t-5mb",
                createdAt: "2026-12-11T10:10:00.000Z",
                kind: "command_execution",
                command: "cat big.log",
                status: "completed",
                output: fiveMbOutput,
                exitCode: 0,
            },
        });
        await queue.drain();
        const fiveMbLines = await store.readSdkSessionEvents("t1", "s-5mb");
        expect(fiveMbLines.length).toBeGreaterThanOrEqual(6);
        for (const line of fiveMbLines) {
            expect(Buffer.byteLength(line, "utf-8")).toBeLessThanOrEqual(4 * 1024 * 1024);
        }
        manager.registerLiveSession({
            sessionId: "s-5mb-resumed",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: fiveMbLines,
        });
        const detail5mb = await manager.getItemDetail(
            "s-5mb-resumed",
            "cmd-5mb",
            "output",
            0,
            1024,
        );
        expect(detail5mb.totalBytes).toBe(5 * 1024 * 1024);

        // 7) DevServerStore revalidates scope.assertAuthorized inside the queued mutation
        const dsStore = new DevServerStore(join(tempDir, "dev-servers-reval.json"));
        let authorized = true;
        const firstWrite = dsStore.add({
            pid: 1111,
            label: "first",
            projectId: "p1",
            taskId: "t1",
        });
        const secondWrite = dsStore.add(
            { pid: 2222, label: "second", projectId: "p1", taskId: "t1" },
            {
                projectId: "p1",
                taskId: "t1",
                assertAuthorized: () => {
                    if (!authorized) throw new Error("revoked in queue");
                },
            },
        );
        // Revoke while secondWrite is queued behind firstWrite
        authorized = false;
        await firstWrite;
        await expectRejects(secondWrite, "revoked in queue");
        expect((await dsStore.list()).map((d) => d.pid)).toEqual([1111]);

        // 8) Oversized 5 MiB streamed item.delta splits into <= 1 MiB persisted records and restores in full
        owners.set("s-5mb-delta", { taskId: "t1" });
        const fiveMbDeltaReg = manager.registerLiveSession({
            sessionId: "s-5mb-delta",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        fiveMbDeltaReg.onEvent({
            type: "item.delta",
            turnId: "t-5d",
            itemId: "cmd-5mb-delta",
            field: "output",
            delta: "Q".repeat(5 * 1024 * 1024),
        });
        await queue.drain();
        const deltaLines = await store.readSdkSessionEvents("t1", "s-5mb-delta");
        expect(deltaLines.length).toBeGreaterThanOrEqual(5);
        for (const line of deltaLines) {
            expect(Buffer.byteLength(line, "utf-8")).toBeLessThanOrEqual(4 * 1024 * 1024);
        }
        manager.registerLiveSession({
            sessionId: "s-5mb-delta-resumed",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: deltaLines,
        });
        const deltaDetail = await manager.getItemDetail(
            "s-5mb-delta-resumed",
            "cmd-5mb-delta",
            "output",
            0,
            1024,
        );
        expect(deltaDetail.totalBytes).toBe(5 * 1024 * 1024);

        // 9) requirePublish gates client controls & reads until markPublished() is called
        owners.set("s-unpub", { taskId: "t1" });
        const unpubHandle = new FakeHandle();
        const unpubReg = manager.registerLiveSession({
            sessionId: "s-unpub",
            agentType: "claude",
            handle: unpubHandle,
            requirePublish: true,
        });
        expect(manager.isLive("s-unpub")).toBe(false);
        await expectRejects(manager.sendPrompt("s-unpub", "too early"), "not running");
        await expectRejects(manager.subscribe("c-unpub", "s-unpub"), "not found");
        expect(unpubHandle.prompts).toEqual([]);

        unpubReg.markPublished();
        expect(manager.isLive("s-unpub")).toBe(true);
        await manager.sendPrompt("s-unpub", "after publish");
        expect(unpubHandle.prompts).toEqual(["after publish"]);

        // 10) Startup exit before registerLiveSession revokes that startup generation's token without touching a retry's token
        owners.set("s-start-exit", { taskId: "t1" });
        const startToken1 = manager.mintAgentToken("s-start-exit", "gen-start-1");
        expect(manager.verifyAgentToken(startToken1)).not.toBeNull();
        manager.handleNaturalExit("s-start-exit", "gen-start-1");
        expect(manager.verifyAgentToken(startToken1)).toBeNull();

        const startToken2 = manager.mintAgentToken("s-start-exit", "gen-start-2");
        manager.handleNaturalExit("s-start-exit", "gen-start-1");
        expect(manager.verifyAgentToken(startToken2)).not.toBeNull();

        // 11) Final events emitted during handle.close() are persisted and drained before stopSession resolves
        owners.set("s-close-flush", { taskId: "t1" });
        const flushHandle = new FakeHandle();
        const flushReg = manager.registerLiveSession({
            sessionId: "s-close-flush",
            agentType: "claude",
            handle: flushHandle,
        });
        flushHandle.close = async () => {
            flushReg.onEvent({
                type: "item.delta",
                turnId: "t-close",
                itemId: "msg-close",
                field: "text",
                delta: "final words",
            });
            flushReg.onEvent({
                type: "turn.completed",
                turnId: "t-close",
                status: "completed",
                finishedAt: "2026-12-11T10:20:01.000Z",
            });
        };
        flushReg.onEvent({
            type: "turn.started",
            turnId: "t-close",
            startedAt: "2026-12-11T10:20:00.000Z",
        });

        await manager.stopSession("s-close-flush");
        const closeLines = await store.readSdkSessionEvents("t1", "s-close-flush");
        manager.registerLiveSession({
            sessionId: "s-close-flush-restored",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: closeLines,
        });
        const closeSnap = await manager.subscribe("c-close-restored", "s-close-flush-restored");
        expect(closeSnap.kind).toBe("snapshot");
        if (closeSnap.kind === "snapshot") {
            expect(closeSnap.snapshot.turns[0]?.status).toBe("completed");
            const msg = closeSnap.snapshot.items.find((i) => i.id === "msg-close");
            expect(msg?.kind === "assistant_message" && msg.text).toBe("final words");
        }

        // 12) Truncated approval command marks detailTruncated, offers only deny, and rejects allow decisions
        owners.set("s-trunc-cmd", { taskId: "t1" });
        const truncHandle = new FakeHandle();
        const truncReg = manager.registerLiveSession({
            sessionId: "s-trunc-cmd",
            agentType: "claude",
            handle: truncHandle,
        });
        truncReg.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-70k",
                sessionId: "s-trunc-cmd",
                turnId: "t-70k",
                kind: "approval",
                requestKind: "command",
                title: "Run huge command",
                command: "echo " + "x".repeat(70 * 1024),
                createdAt: "2026-12-11T10:25:00.000Z",
                options: ["allow_once", "deny"],
            },
        });
        const truncSnap = await manager.subscribe("c-trunc", "s-trunc-cmd");
        expect(truncSnap.kind).toBe("snapshot");
        if (truncSnap.kind === "snapshot") {
            const req = truncSnap.snapshot.pendingRequests[0];
            expect(req?.kind).toBe("approval");
            if (req?.kind === "approval") {
                expect(req.detailTruncated).toBe(true);
                expect(req.options).toEqual(["deny"]);
            }
        }
        await expectRejects(
            manager.respondRequest("s-trunc-cmd", {
                requestId: "req-70k",
                decision: "allow_once",
            }),
            "display budget",
        );
        await manager.respondRequest("s-trunc-cmd", { requestId: "req-70k", decision: "deny" });
        expect(truncHandle.responses).toEqual([{ requestId: "req-70k", decision: "deny" }]);

        // 12b) Approval whose `detail` exceeds the display budget is also restricted to "deny"
        truncReg.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-70k-detail",
                sessionId: "s-trunc-cmd",
                turnId: "t-trunc",
                kind: "approval",
                requestKind: "permission",
                title: "Grant tool permission",
                detail: "scope=" + "d".repeat(70 * 1024),
                createdAt: "2026-12-11T10:25:05.000Z",
                options: ["allow_once", "deny"],
            },
        });
        const truncDetailSnap = await manager.subscribe("c-trunc-detail", "s-trunc-cmd");
        expect(truncDetailSnap.kind).toBe("snapshot");
        if (truncDetailSnap.kind === "snapshot") {
            const req = truncDetailSnap.snapshot.pendingRequests.find(
                (r) => r.requestId === "req-70k-detail",
            );
            expect(req?.kind).toBe("approval");
            if (req?.kind === "approval") {
                expect(req.detailTruncated).toBe(true);
                expect(req.options).toEqual(["deny"]);
            }
        }
        await expectRejects(
            manager.respondRequest("s-trunc-cmd", {
                requestId: "req-70k-detail",
                decision: "allow_once",
            }),
            "display budget",
        );
        await manager.respondRequest("s-trunc-cmd", {
            requestId: "req-70k-detail",
            decision: "deny",
        });
        expect(truncHandle.responses).toContainEqual({
            requestId: "req-70k-detail",
            decision: "deny",
        });

        // 13) Delta emitted during subscribe's async eligibility check stays aligned with snapshot lastSequence
        let emitDuringEligibility: (() => void) | null = null;
        const alignEvents: Array<{ clientId: string; event: WsEvent }> = [];
        const alignManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: (cid, ev) => {
                alignEvents.push({ clientId: cid, event: ev });
                return true;
            },
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            isMobileSessionActive: () => true,
            isSessionMobileEligible: async () => {
                emitDuringEligibility?.();
                emitDuringEligibility = null;
                return true;
            },
            coalesceWindowMs: 50,
        });
        owners.set("s-align", { taskId: "t1" });
        const alignReg = alignManager.registerLiveSession({
            sessionId: "s-align",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        alignReg.onEvent({
            type: "item.delta",
            turnId: "t-al",
            itemId: "msg-al",
            field: "text",
            delta: "hello",
        });
        emitDuringEligibility = () => {
            alignReg.onEvent({
                type: "item.delta",
                turnId: "t-al",
                itemId: "msg-al",
                field: "text",
                delta: " world",
            });
        };
        const alignedSub = await alignManager.subscribe("c-al", "s-align", {
            callerCtx: { clientId: "c-al", principal: "mobile", mobileSessionId: "mob-1" },
        });
        await Bun.sleep(70);
        expect(alignedSub.kind).toBe("snapshot");
        if (alignedSub.kind === "snapshot") {
            const msg = alignedSub.snapshot.items.find((i) => i.id === "msg-al");
            expect(msg?.kind === "assistant_message" && msg.text).toBe("hello world");
            // Zero duplicate trailing delta delivered after snapshot!
            expect(alignEvents).toEqual([]);
        }
        await alignManager.stopAllSessions();

        // 14) handleNaturalExit during an active stopSession keeps stopPromise, active count,
        // and event ingestion alive until handle.close() finishes
        const teardownEvents: WsEvent[] = [];
        const teardownManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: (ev) => teardownEvents.push(ev),
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
        });
        owners.set("s-teardown-exit", { taskId: "t-td" });
        let finishTeardownClose!: () => void;
        const teardownHandle = new FakeHandle();
        teardownHandle.close = async () => {
            // Driver reports process exit before close() resolves, then flushes turn.completed
            teardownManager.handleNaturalExit("s-teardown-exit", teardownReg.generation);
            expect(teardownManager.activeSessionCount()).toBe(1);
            teardownReg.onEvent({
                type: "turn.completed",
                turnId: "turn-td",
                status: "interrupted",
                finishedAt: "2026-12-11T10:30:00.000Z",
            });
            await new Promise<void>((resolve) => {
                finishTeardownClose = resolve;
            });
            teardownHandle.closed = true;
        };
        const teardownReg = teardownManager.registerLiveSession({
            sessionId: "s-teardown-exit",
            agentType: "claude",
            handle: teardownHandle,
        });
        teardownReg.onEvent({
            type: "turn.started",
            turnId: "turn-td",
            startedAt: "2026-12-11T10:29:59.000Z",
        });
        const firstStop = teardownManager.stopSession("s-teardown-exit");
        let secondStopDone = false;
        const secondStop = teardownManager.stopSession("s-teardown-exit").then(() => {
            secondStopDone = true;
        });
        await Bun.sleep(10);
        // Second stopSession must still wait for the first teardown rather than returning early
        expect(secondStopDone).toBe(false);
        expect(teardownManager.activeSessionCount()).toBe(1);
        finishTeardownClose();
        await Promise.all([firstStop, secondStop]);
        expect(secondStopDone).toBe(true);
        expect(teardownManager.activeSessionCount()).toBe(0);
        const persistedTd = await store.readSdkSessionEvents("t-td", "s-teardown-exit");
        expect(persistedTd.some((line) => line.includes('"turn.completed"'))).toBe(true);

        // 15) reportSessionError publishes global SESSION_STATUS: "attention" and updates tray
        const errBroadcasts: WsEvent[] = [];
        const errManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: (ev) => errBroadcasts.push(ev),
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
        });
        owners.set("s-err-status", { taskId: "t-err" });
        tray.registerSession("s-err-status", "claude");
        errManager.registerLiveSession({
            sessionId: "s-err-status",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        errManager.reportSessionError("s-err-status", "Initial prompt rejected");
        expect(
            errBroadcasts.some(
                (ev) =>
                    ev.type === MSG.SESSION_STATUS &&
                    (ev.payload as { sessionId?: string; status?: string }).sessionId ===
                        "s-err-status" &&
                    (ev.payload as { status?: string }).status === "attention",
            ),
        ).toBe(true);
        expect(tray.getSessionStatus("s-err-status")).toBe("attention");
        expect(tray.getAggregateState()).toBe("attention");
        await errManager.stopAllSessions();
    });

    test("awaits original driver teardown/interrupt when fallback sees parent as gone", async () => {
        // 1) stopSession: handle.close() times out while waiting on descendants and fallback sees "gone" ->
        // must await original handle.close() (and fail if it still exceeds grace)
        const closeTimeoutManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopProcess: async () => ({ status: "gone" }),
            stopTimeoutMs: 40,
        });
        owners.set("s-close-slow", { taskId: "t-close-slow" });
        let finishSlowClose: (() => void) | undefined;
        const slowCloseHandle = new FakeHandle();
        slowCloseHandle.close = async () => {
            await new Promise<void>((resolve) => {
                finishSlowClose = resolve;
            });
            slowCloseHandle.closed = true;
        };
        closeTimeoutManager.registerLiveSession({
            sessionId: "s-close-slow",
            agentType: "claude",
            handle: slowCloseHandle,
            childPid: 9101,
        });

        let stopSettled = false;
        const stopP = closeTimeoutManager.stopSession("s-close-slow").then(() => {
            stopSettled = true;
        });
        // After the initial 40ms timeout, fallback returns "gone", so stopSession must
        // keep waiting for the original handle.close() instead of resolving early.
        await Bun.sleep(55);
        expect(stopSettled).toBe(false);
        finishSlowClose?.();
        await stopP;
        expect(stopSettled).toBe(true);

        // If the original handle.close() NEVER settles even after grace, stopSession rejects
        owners.set("s-close-hung", { taskId: "t-close-hung" });
        const hungCloseHandle = new FakeHandle();
        hungCloseHandle.close = () => new Promise<void>(() => {});
        closeTimeoutManager.registerLiveSession({
            sessionId: "s-close-hung",
            agentType: "claude",
            handle: hungCloseHandle,
            childPid: 9102,
        });
        await expectRejects(closeTimeoutManager.stopSession("s-close-hung"), /timed out/i);

        // 2) interrupt({ force: true }): driver takes 320ms (>250ms) to stop descendants after parent exits
        // and fallback sees "gone" -> must await driver's original interrupt and succeed cleanly!
        const forceManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopProcess: async () => ({ status: "gone" }),
            stopTimeoutMs: 1000,
        });
        owners.set("s-force-320", { taskId: "t-force-320" });
        const slowForceHandle = new FakeHandle();
        slowForceHandle.interrupt = async () => {
            await Bun.sleep(320);
        };
        forceManager.registerLiveSession({
            sessionId: "s-force-320",
            agentType: "claude",
            handle: slowForceHandle,
            childPid: 9103,
        });
        await forceManager.interrupt("s-force-320", { force: true });
        await forceManager.stopAllSessions();

        // 3) Driver managing its own process tree (managesProcessTree: true):
        // Manager must await the driver's single tree-stop operation rather than racing a
        // fallback stopProcess(pid) that returns "stopped" after the parent exits while descendants live!
        let fallbackCalls = 0;
        const managedManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopProcess: async () => {
                fallbackCalls += 1;
                return { status: "stopped" };
            },
            stopTimeoutMs: 40,
        });
        owners.set("s-managed-tree", { taskId: "t-managed" });
        let releaseDriverStop: () => void = () => {};
        let driverStopSettled = false;
        const managedHandle: SdkDriverHandle = {
            managesProcessTree: true,
            sendPrompt: async () => {},
            interrupt: async () => {
                await new Promise<void>((resolve) => {
                    releaseDriverStop = resolve;
                });
                driverStopSettled = true;
            },
            respondRequest: async () => {},
            close: async () => {
                await new Promise<void>((resolve) => {
                    releaseDriverStop = resolve;
                });
                driverStopSettled = true;
            },
            getPid: () => 9201,
        };
        managedManager.registerLiveSession({
            sessionId: "s-managed-tree",
            agentType: "claude",
            handle: managedHandle,
            childPid: 9201,
        });

        let forceInterruptDone = false;
        const managedForceP = managedManager
            .interrupt("s-managed-tree", { force: true })
            .then(() => {
                forceInterruptDone = true;
            });
        await Bun.sleep(60);
        expect(forceInterruptDone).toBe(false);
        expect(fallbackCalls).toBe(0);
        releaseDriverStop();
        await managedForceP;
        expect(driverStopSettled).toBe(true);

        // Same for stopSession(): must wait for managedHandle.close() without fallback race
        driverStopSettled = false;
        releaseDriverStop = () => {};
        let managedStopDone = false;
        const managedStopP = managedManager.stopSession("s-managed-tree").then(() => {
            managedStopDone = true;
        });
        await Bun.sleep(60);
        expect(managedStopDone).toBe(false);
        expect(fallbackCalls).toBe(0);
        releaseDriverStop();
        await managedStopP;
        expect(driverStopSettled).toBe(true);

        // 4) Resumed command_execution reconciliation preserves original command/cwd/turnId/output,
        //    preserves hydrated non-command Monitor tool_call, and clears session.config.model on "" reset
        owners.set("s-resume-cmd", { taskId: "t-resume-cmd" });
        const priorRecord = JSON.stringify({
            v: 1,
            timestamp: "2026-12-11T10:00:00.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "tu-prior-bash",
                    turnId: "turn-old",
                    createdAt: "2026-12-11T10:00:00.000Z",
                    kind: "command_execution",
                    command: "bun run dev",
                    cwd: "/repo",
                    status: "running",
                    output: "Server starting...",
                    exitCode: null,
                },
            },
        });
        const priorMonitorRecord = JSON.stringify({
            v: 1,
            timestamp: "2026-12-11T10:00:01.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "tu-prior-monitor",
                    turnId: "turn-old",
                    createdAt: "2026-12-11T10:00:01.000Z",
                    kind: "tool_call",
                    toolName: "Monitor",
                    inputSummary: "watch logs",
                    status: "running",
                    output: "Watching...",
                },
            },
        });
        const resumeReg = manager.registerLiveSession({
            sessionId: "s-resume-cmd",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: [priorRecord, priorMonitorRecord],
        });
        resumeReg.onEvent({
            type: "item.upsert",
            item: {
                id: "tu-prior-bash",
                turnId: "resumed",
                createdAt: "2026-12-11T10:05:00.000Z",
                kind: "command_execution",
                command: "",
                status: "failed",
                output: "Stopped after restart",
                exitCode: null,
            },
        });
        resumeReg.onEvent({
            type: "item.upsert",
            item: {
                id: "tu-prior-monitor",
                turnId: "resumed",
                createdAt: "2026-12-11T10:05:01.000Z",
                kind: "command_execution",
                command: "",
                status: "failed",
                output: "Monitor stopped",
                exitCode: null,
            },
        });
        resumeReg.onEvent({
            type: "session.config",
            config: {
                model: "claude-sonnet-5",
                effort: "ultracode",
                permissionMode: "acceptEdits",
            },
        });
        resumeReg.onEvent({
            type: "session.config",
            config: { model: "", effort: "", permissionMode: "" },
        });
        await queue.drain();

        const sub = await manager.subscribe("c-resume-cmd", "s-resume-cmd");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind === "snapshot") {
            const cmd = sub.snapshot.items.find((i) => i.id === "tu-prior-bash");
            expect(cmd?.kind).toBe("command_execution");
            if (cmd?.kind === "command_execution") {
                expect(cmd.command).toBe("bun run dev");
                expect(cmd.cwd).toBe("/repo");
                expect(cmd.turnId).toBe("turn-old");
                expect(cmd.status).toBe("failed");
                expect(cmd.exitCode).toBeNull();
                expect(cmd.output).toBe("Server starting...\nStopped after restart");
            }
            const mon = sub.snapshot.items.find((i) => i.id === "tu-prior-monitor");
            expect(mon?.kind).toBe("tool_call");
            if (mon?.kind === "tool_call") {
                expect(mon.toolName).toBe("Monitor");
                expect(mon.turnId).toBe("turn-old");
                expect(mon.status).toBe("failed");
                expect(mon.output).toBe("Watching...\nMonitor stopped");
            }
            expect(sub.snapshot.config?.model).toBeUndefined();
            expect(sub.snapshot.config?.effort).toBeUndefined();
            expect(sub.snapshot.config?.permissionMode).toBeUndefined();
        }

        // Verify persisted journal replays model, effort, and permissionMode resets cleanly too
        const persistedResetLines = await store.readSdkSessionEvents(
            "t-resume-cmd",
            "s-resume-cmd",
        );
        const replayReg = manager.registerLiveSession({
            sessionId: "s-resume-cmd-replay",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: persistedResetLines,
        });
        expect(replayReg.generation).toBeTruthy();
        const replaySub = await manager.subscribe("c-replay", "s-resume-cmd-replay");
        if (replaySub.kind === "snapshot") {
            expect(replaySub.snapshot.config?.model).toBeUndefined();
            expect(replaySub.snapshot.config?.effort).toBeUndefined();
            expect(replaySub.snapshot.config?.permissionMode).toBeUndefined();
        }

        // 5) Hung managesProcessTree handle.close() / force interrupt times out and retains session for retry
        const hungManagedManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopTimeoutMs: 25,
        });
        owners.set("s-managed-hung", { taskId: "t-managed-hung" });
        let hungCloseCalls = 0;
        const hungManagedHandle: SdkDriverHandle = {
            managesProcessTree: true,
            sendPrompt: async () => {},
            interrupt: async () => await new Promise<void>(() => {}),
            respondRequest: async () => {},
            close: async () => {
                hungCloseCalls += 1;
                if (hungCloseCalls === 1) {
                    await new Promise<void>(() => {});
                }
            },
            getPid: () => 9205,
        };
        hungManagedManager.registerLiveSession({
            sessionId: "s-managed-hung",
            agentType: "claude",
            handle: hungManagedHandle,
            childPid: 9205,
        });

        await expectRejects(
            hungManagedManager.interrupt("s-managed-hung", { force: true }),
            /timed out/i,
        );
        expect(hungManagedManager.has("s-managed-hung")).toBe(true);

        await expectRejects(hungManagedManager.stopSession("s-managed-hung"), /timed out/i);
        // Session MUST remain retained for retry after timeout!
        expect(hungManagedManager.has("s-managed-hung")).toBe(true);

        // Retry succeeds once handle.close() resolves cleanly
        await hungManagedManager.stopSession("s-managed-hung");
        expect(hungManagedManager.has("s-managed-hung")).toBe(false);

        // 6) stopAllSessions() retries retained live managesProcessTree sessions within shutdown budget
        let shutdownCloseAttempts = 0;
        const slowShutdownHandle: SdkDriverHandle = {
            managesProcessTree: true,
            sendPrompt: async () => {},
            interrupt: async () => {},
            respondRequest: async () => {},
            close: async () => {
                shutdownCloseAttempts += 1;
                if (shutdownCloseAttempts === 1) {
                    throw new Error("Process-tree stop timed out after 3500ms");
                }
            },
            getPid: () => 9206,
        };
        owners.set("s-shutdown-retry", { taskId: "t-shutdown-retry" });
        hungManagedManager.registerLiveSession({
            sessionId: "s-shutdown-retry",
            agentType: "claude",
            handle: slowShutdownHandle,
            childPid: 9206,
        });
        await hungManagedManager.stopAllSessions(1_000);
        expect(shutdownCloseAttempts).toBe(2);
        expect(hungManagedManager.has("s-shutdown-retry")).toBe(false);

        // 7) stopAllSessions(budgetMs) caps total wait strictly within budgetMs
        const budgetManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopTimeoutMs: 500,
            managedStopTimeoutMs: 500,
        });
        owners.set("s-budget-cap", { taskId: "t-budget-cap" });
        budgetManager.registerLiveSession({
            sessionId: "s-budget-cap",
            agentType: "claude",
            handle: {
                managesProcessTree: true,
                sendPrompt: async () => {},
                interrupt: async () => {},
                respondRequest: async () => {},
                close: async () => {
                    await Bun.sleep(400);
                    throw new Error("still stopping");
                },
                getPid: () => 9207,
            },
            childPid: 9207,
        });
        const budgetStart = Date.now();
        await budgetManager.stopAllSessions(120);
        expect(Date.now() - budgetStart).toBeLessThan(320);

        // 8) stopAllSessions(budgetMs) finishes signaling all captured descendants even if
        //    budgetMs expires mid-signal, while skipping remaining exit-verification waits
        let allDescendantsSignaled = false;
        let releaseSignals: () => void = () => {};
        const signalDonePromise = new Promise<void>((resolve) => {
            releaseSignals = () => {
                allDescendantsSignaled = true;
                resolve();
            };
        });
        const signalBudgetManager = new SdkSessionManager({
            taskStore: store,
            trayStateTracker: tray,
            broadcast: () => {},
            sendToClient: () => true,
            sessionQueue: queue,
            getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            stopTimeoutMs: 500,
            managedStopTimeoutMs: 500,
        });
        owners.set("s-finish-signals", { taskId: "t-finish-signals" });
        signalBudgetManager.registerLiveSession({
            sessionId: "s-finish-signals",
            agentType: "claude",
            handle: {
                managesProcessTree: true,
                sendPrompt: async () => {},
                interrupt: async () => {},
                respondRequest: async () => {},
                close: async () => {
                    // Simulate signaling finishing at 80ms, followed by slow exit verification
                    setTimeout(() => releaseSignals(), 80);
                    await signalDonePromise;
                    await Bun.sleep(400);
                },
                waitForPendingSignals: () => signalDonePromise,
                getPid: () => 9208,
            },
            childPid: 9208,
        });
        await signalBudgetManager.stopAllSessions(30);
        expect(allDescendantsSignaled).toBe(true);
    });
});
