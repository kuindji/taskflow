import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    MSG,
    type SdkBackgroundWork,
    type SdkCommand,
    type SdkPendingApprovalRequest,
    type SdkPendingRequest,
    type SdkPendingRequestsChangedEvent,
    type SdkStreamEnvelope,
    type SessionOwnerRef,
    type WsEvent,
    type SdkTurnItem,
} from "@taskflow/shared";
import { createBranchService } from "../../../services/branch-service";
import { TaskStore } from "../../task-store";
import { TrayStateTracker } from "../../tray-state-tracker";
import { KeyedQueue } from "../../keyed-queue";
import {
    SDK_ITEM_WINDOW_BYTES,
    SDK_MAX_FIELD_BYTES,
    SDK_MAX_LIVE_EVENT_BYTES,
    SDK_MAX_SNAPSHOT_BYTES,
    SDK_OUTPUT_PREVIEW_BYTES,
    SDK_STOP_HANDLE_TIMEOUT_MS,
    SDK_STOP_KILL_GRACE_MS,
    SDK_STOP_TERM_GRACE_MS,
    SdkSessionManager,
    type SdkSessionManagerDeps,
} from "../sdk-session-manager";
import type { SdkDriverHandle, SdkPromptImage } from "../types";
import { ApiRouter } from "../../../api/router";
import { registerApiRoutes } from "../../../api/routes";
import { registerTaskRoutes } from "../../../api/routes/task-routes";
import { Router, type ClientContext } from "../../../ws/router";
import { createServer } from "../../../ws/server";
import { parseUiOrigins } from "../../../ws/auth";
import { SettingsStore } from "../../settings-store";
import type { BrowserTabService } from "../../browser-tab-service";
import { expectRejects } from "../../../../tests/expect-rejects";
import { FakeSdkHandle } from "../../../../tests/fake-sdk";

class FakeHandle implements SdkDriverHandle {
    prompts: string[] = [];
    promptImages: Array<SdkPromptImage[] | undefined> = [];
    imageInput?: boolean;
    responses: unknown[] = [];
    configs: unknown[] = [];
    interrupted = 0;
    closed = false;
    closeGate: Promise<void> | null = null;
    work: SdkBackgroundWork = { commands: 0, other: 0 };

    backgroundWork(): SdkBackgroundWork {
        return this.work;
    }

    async sendPrompt(text: string, images?: SdkPromptImage[]): Promise<void> {
        this.prompts.push(text);
        this.promptImages.push(images);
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

const WAKE_GRACE_MS = 30;

describe("SdkSessionManager", () => {
    let devServerCount: number;
    let chosenConfigs: unknown[];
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
    let claimCalls: Array<{ sessionId: string; ids: string[] }>;
    let claimImpl: (sessionId: string, ids: string[]) => Promise<SdkPromptImage[]>;
    let manager: SdkSessionManager;
    let openedRequests: Array<{ sessionId: string; requestId: string; kind: string }>;
    let onUnseenOutcome: NonNullable<SdkSessionManagerDeps["onUnseenOutcome"]>;
    let onRequestOpened: NonNullable<SdkSessionManagerDeps["onRequestOpened"]>;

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
        devServerCount = 0;
        openedRequests = [];
        onRequestOpened = (sessionId, request) => openedRequests.push({ sessionId, ...request });
        onUnseenOutcome = () => {};
        chosenConfigs = [];
        claimCalls = [];
        claimImpl = async (_sessionId, ids) =>
            ids.map((id) => ({
                id,
                name: `${id}.png`,
                mimeType: "image/png",
                sizeBytes: 10,
                file: `/media/${id}.png`,
            }));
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
            wakeGraceMs: WAKE_GRACE_MS,
            countDevServers: () => devServerCount,
            onRequestOpened: (...args) => onRequestOpened(...args),
            onUnseenOutcome: (...args) => onUnseenOutcome(...args),
            onConfigChosen: (_sessionId, choice) => chosenConfigs.push(choice),
            claimAttachments: (sessionId, ids) => {
                claimCalls.push({ sessionId, ids });
                return claimImpl(sessionId, ids);
            },
        });
    });

    afterEach(async () => {
        await manager.stopAllSessions();
        await rm(tempDir, { recursive: true, force: true });
    });

    test("reports options chosen in a chat, and a plan mode that Claude itself leaves", async () => {
        owners.set("s1", { taskId: "t1" });
        const handle = new FakeHandle();
        const reg = manager.registerLiveSession({ sessionId: "s1", agentType: "claude", handle });
        const configure = (permissionMode: string) =>
            reg.onEvent({ type: "session.config", config: { permissionMode } });
        configure("default");
        expect(chosenConfigs).toEqual([]);

        await manager.setConfig("s1", { model: "sonnet" });
        expect(chosenConfigs).toEqual([{ model: "sonnet" }]);

        configure("plan");
        configure("acceptEdits");
        expect(chosenConfigs.slice(1)).toEqual([
            { permissionMode: "plan" },
            { permissionMode: "acceptEdits" },
        ]);

        handle.setConfig = () => Promise.reject(new Error("refused"));
        await expectRejects(manager.setConfig("s1", { model: "opus" }), /refused/);
        expect(chosenConfigs).toHaveLength(3);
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

    test("gallery pages skip unrelated rows, retain transcript cursors, and leave tool content behind", async () => {
        owners.set("gallery", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "gallery",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const base = { turnId: "t1", createdAt: "2026-12-11T10:00:00.000Z" };
        for (const [id, text] of [
            "plain",
            "![first](first.png)" + "z".repeat(750),
            "plain",
            "[second](second.jpg)" + "z".repeat(750),
        ].entries()) {
            reg.onEvent({
                type: "item.upsert",
                item: {
                    ...base,
                    id: String(id),
                    kind: "assistant_message",
                    text,
                    streaming: false,
                },
            });
        }
        reg.onEvent({
            type: "item.upsert",
            item: {
                ...base,
                id: "read",
                kind: "file_read",
                status: "completed",
                path: "/tmp/photo.png",
                content: "long".repeat(3000),
            },
        });
        let cursor: string | null = "5";
        const ids: string[] = [];
        while (cursor !== null) {
            const page = await manager.getHistoryPage("gallery", cursor, 1024, undefined, true);
            expect(page.nextCursor).not.toBe(cursor);
            for (const item of page.items) {
                ids.push(item.id);
                if (item.kind === "file_read") expect(item.content).toBeUndefined();
            }
            cursor = page.nextCursor;
        }
        expect(ids).toHaveLength(3);
        expect(ids.sort()).toEqual(["1", "3", "read"]);
        expect((await manager.getHistoryPage("gallery", "5")).items).toHaveLength(5);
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

    test("sdk-agent token reaches the whole HTTP API before publication and after move, but no WS, and is revoked on stopSession", async () => {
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
        registerApiRoutes({
            branches: createBranchService({ taskStore: store }),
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
                moveSession: async () => {},
                renameSession: async () => false,
                isSdkSession: async () => false,
                closeClientSession: async () => {},
                getSessionOwner: async () => null,
                getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
            },
            schedulerService: {} as never,
            trayStateTracker: tray,
            notificationStore: {} as never,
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
            scheduleStore: { getAll: async () => [] } as never,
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
            manager.beginSessionLaunch("sdk-1", { mobileSessionIds: ["mob-1"] });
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

            // Own task log route succeeds
            const logA = await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskA.id}/log`, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({ type: "info", message: "hello from sdk-agent" }),
            });
            expect(logA.status).toBe(201);

            // So does another task's
            const logB = await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskB.id}/log`, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({ type: "info", message: "other task" }),
            });
            expect(logB.status).toBe(201);

            // Same HTTP routes as a CLI session. taskflow-cli needs no WebSocket.
            for (const path of ["/api/settings", "/api/schedules", "/api/tasks", "/api/projects"]) {
                const res = await fetch(`http://127.0.0.1:${started.port}${path}`, { headers });
                expect(res.status).toBe(200);
            }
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
            // Both tasks stay open to it
            expect(
                (
                    await fetch(`http://127.0.0.1:${started.port}/api/tasks/${taskA.id}/log`, {
                        method: "POST",
                        headers: { ...headers, "Content-Type": "application/json" },
                        body: JSON.stringify({ type: "info", message: "old task" }),
                    })
                ).status,
            ).toBe(201);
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

    describe("SDK status and unseen outcome", () => {
        const at = "2026-12-18T10:00:00.000Z";
        type StatusPayload = {
            sessionId: string;
            status: string | null;
            outcome?: string | null;
            outcomeAt?: string | null;
        };

        function statusEvents(sessionId: string, events: WsEvent[] = broadcasts): StatusPayload[] {
            return events
                .filter((ev) => ev.type === MSG.SESSION_STATUS)
                .map((ev) => ev.payload as StatusPayload)
                .filter((p) => p.sessionId === sessionId);
        }

        function unicastStatus(clientId: string, sessionId: string): StatusPayload[] {
            return statusEvents(
                sessionId,
                unicastEvents.filter((u) => u.clientId === clientId).map((u) => u.event),
            );
        }

        function start(
            sessionId: string,
            opts: { requirePublish?: boolean; handle?: FakeHandle } = {},
        ) {
            owners.set(sessionId, { taskId: "t-status" });
            tray.registerSession(sessionId, "claude");
            return manager.registerLiveSession({
                sessionId,
                agentType: "claude",
                handle: opts.handle ?? new FakeHandle(),
                requirePublish: opts.requirePublish,
            });
        }

        function approval(sessionId: string, requestId: string): SdkPendingApprovalRequest {
            return {
                requestId,
                sessionId,
                turnId: "turn-1",
                kind: "approval",
                requestKind: "command",
                title: "Approve",
                createdAt: at,
                options: ["allow_once", "deny"],
            };
        }

        function runTurn(
            reg: ReturnType<typeof start>,
            turnId: string,
            status: "completed" | "failed" | "interrupted" = "completed",
        ) {
            reg.onEvent({ type: "turn.started", turnId, startedAt: at });
            reg.onEvent({ type: "turn.completed", turnId, status, finishedAt: at });
        }

        test("a finished turn is unseen attention; each turn gets its own outcome", () => {
            const reg = start("s-o1");
            runTurn(reg, "turn-1");
            const first = statusEvents("s-o1").at(-1);
            expect(first?.status).toBe("attention");
            expect(typeof first?.outcome).toBe("string");
            expect(manager.getUnseenOutcomeId("s-o1")).toBe(first?.outcome ?? null);
            expect(tray.getSessionStatus("s-o1")).toBe("attention");

            runTurn(reg, "turn-2");
            const second = statusEvents("s-o1").at(-1);
            expect(second?.status).toBe("attention");
            expect(second?.outcome).not.toBe(first?.outcome);
        });

        test("an outcome says when it was recorded, until it is viewed", async () => {
            const reg = start("s-at");
            const before = Date.now();
            runTurn(reg, "turn-1");
            const first = statusEvents("s-at").at(-1);
            const recordedAt = Date.parse(first?.outcomeAt ?? "");
            expect(recordedAt).toBeGreaterThanOrEqual(before);
            expect(recordedAt).toBeLessThanOrEqual(Date.now());
            expect(manager.getUnseenOutcomeTimes()).toEqual({ "s-at": first?.outcomeAt ?? "" });

            await Bun.sleep(5);
            runTurn(reg, "turn-2");
            const second = statusEvents("s-at").at(-1);
            expect(Date.parse(second?.outcomeAt ?? "")).toBeGreaterThan(recordedAt);

            await manager.visit("s-at", second?.outcome ?? "", { clientId: "c1" });
            expect(statusEvents("s-at").at(-1)).toMatchObject({ outcome: null, outcomeAt: null });
            expect(manager.getUnseenOutcomeTimes()).toEqual({});
        });

        describe("background work", () => {
            function startWithWork(sessionId: string) {
                const handle = new FakeHandle();
                const reg = start(sessionId, { handle });
                const report = (commands: number) => {
                    handle.work = { commands, other: 0 };
                    reg.onEvent({ type: "session.background", work: handle.work });
                };
                return { reg, report };
            }

            test("a turn that leaves work running is still working, until its last turn ends", async () => {
                const { reg, report } = startWithWork("s-bg1");
                reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
                report(1);
                reg.onEvent({
                    type: "turn.completed",
                    turnId: "turn-1",
                    status: "completed",
                    finishedAt: at,
                });
                expect(statusEvents("s-bg1").map((e) => e.status)).not.toContain("attention");
                expect(tray.getSessionStatus("s-bg1")).toBe("working");
                const joined = await manager.subscribe("c-bg", "s-bg1");
                expect(joined).toMatchObject({
                    snapshot: { backgroundWork: { commands: 1, other: 0 } },
                });

                // The work ends, which wakes the agent for one more turn.
                report(0);
                expect(tray.getSessionStatus("s-bg1")).toBe("working");
                runTurn(reg, "turn-2");
                expect(tray.getSessionStatus("s-bg1")).toBe("attention");
            });

            test("work that ends without waking the agent leaves the unseen outcome", async () => {
                const { reg, report } = startWithWork("s-bg2");
                report(1);
                runTurn(reg, "turn-1");
                report(0);
                expect(tray.getSessionStatus("s-bg2")).toBe("working");
                const { "s-bg2": finishedAt } = manager.getUnseenOutcomeTimes();
                expect(finishedAt).toBeDefined();
                await Bun.sleep(WAKE_GRACE_MS + 30);
                expect(tray.getSessionStatus("s-bg2")).toBe("attention");
                expect(statusEvents("s-bg2").at(-1)).toMatchObject({
                    status: "attention",
                    outcomeAt: finishedAt,
                });
            });

            test("a dev server is not waited for, even when found after its command", () => {
                const { reg, report } = startWithWork("s-bg3");
                reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
                report(1);
                devServerCount = 1;
                reg.onEvent({
                    type: "turn.completed",
                    turnId: "turn-1",
                    status: "completed",
                    finishedAt: at,
                });
                expect(tray.getSessionStatus("s-bg3")).toBe("attention");
            });

            test("a dev server found after the turn ends the wait", () => {
                const { reg, report } = startWithWork("s-bg5");
                report(1);
                runTurn(reg, "turn-1");
                expect(tray.getSessionStatus("s-bg5")).toBe("working");
                devServerCount = 1;
                manager.devServersChanged();
                expect(tray.getSessionStatus("s-bg5")).toBe("attention");
            });

            test("tells whether any agent has a background command, a hidden chat's included", () => {
                const { report } = startWithWork("s-bg6");
                expect(manager.hasBackgroundCommands()).toBe(false);
                devServerCount = 1;
                report(1);
                expect(manager.hasBackgroundCommands()).toBe(true);
                report(0);
                expect(manager.hasBackgroundCommands()).toBe(false);

                manager.beginSessionLaunch("s-bg7", { internal: true });
                startWithWork("s-bg7").report(1);
                expect(manager.listActivity().map((chat) => chat.sessionId)).toEqual(["s-bg6"]);
                expect(manager.hasBackgroundCommands()).toBe(true);
            });

            test("a failed turn needs the owner whatever still runs", () => {
                const { reg, report } = startWithWork("s-bg4");
                report(1);
                runTurn(reg, "turn-1", "failed");
                expect(tray.getSessionStatus("s-bg4")).toBe("attention");
            });
        });

        describe("reports for notifications", () => {
            let reported: string[];
            const opened = (reg: ReturnType<typeof start>, sessionId: string, id = "r1") =>
                reg.onEvent({ type: "request.opened", request: approval(sessionId, id) });
            const resolved = (reg: ReturnType<typeof start>, id = "r1") =>
                reg.onEvent({ type: "request.resolved", requestId: id, decision: "allow_once" });
            const started = (reg: ReturnType<typeof start>, turnId = "turn-1") =>
                reg.onEvent({ type: "turn.started", turnId, startedAt: at });
            const completed = (reg: ReturnType<typeof start>, turnId = "turn-1") =>
                reg.onEvent({
                    type: "turn.completed",
                    turnId,
                    status: "completed",
                    finishedAt: at,
                });
            const outcomeOf = (sessionId: string) => {
                const outcome = manager.getUnseenOutcomeId(sessionId);
                if (outcome === null) throw new Error("expected an outcome");
                return outcome;
            };

            function startWithWork(sessionId: string) {
                const handle = new FakeHandle();
                const reg = start(sessionId, { handle });
                const report = (commands: number) => {
                    handle.work = { commands, other: 0 };
                    reg.onEvent({ type: "session.background", work: handle.work });
                };
                return { reg, report };
            }

            beforeEach(() => {
                reported = [];
                onUnseenOutcome = (_sessionId, outcome) => reported.push(outcome);
            });

            test("each opened request once, with its kind", () => {
                const reg = start("s-req");
                started(reg);
                opened(reg, "s-req", "r1");
                opened(reg, "s-req", "r2");
                expect(openedRequests).toEqual([
                    { sessionId: "s-req", requestId: "r1", kind: "approval" },
                    { sessionId: "s-req", requestId: "r2", kind: "approval" },
                ]);
                expect(manager.hasPendingRequest("s-req", "r1")).toBe(true);
                resolved(reg, "r1");
                expect(manager.hasPendingRequest("s-req", "r1")).toBe(false);
                expect(manager.hasPendingRequest("s-req", "r2")).toBe(true);
                expect(manager.hasPendingRequest("s-none", "r2")).toBe(false);
                expect(openedRequests).toHaveLength(2);
            });

            test("which open requests a notification can answer", () => {
                const reg = start("s-btn");
                started(reg);
                const request = (id: string, values: Partial<SdkPendingApprovalRequest>) =>
                    reg.onEvent({
                        type: "request.opened",
                        request: { ...approval("s-btn", id), ...values },
                    });
                request("command", {});
                request("plan", { requestKind: "plan", options: ["allow_once", "deny"] });
                request("grant", { requestKind: "permission" });
                request("deny-only", { options: ["deny"] });
                request("always", { options: ["allow_always", "deny"] });
                request("long", { command: "x".repeat(70 * 1024) });
                reg.onEvent({
                    type: "request.opened",
                    request: {
                        requestId: "question",
                        sessionId: "s-btn",
                        turnId: "turn-1",
                        kind: "user_input",
                        createdAt: at,
                        questions: [],
                    },
                });
                const answerable = (id: string) => manager.isAnswerableByButton("s-btn", id);
                expect(["command", "plan"].map(answerable)).toEqual([true, true]);
                for (const id of ["grant", "deny-only", "always", "long", "question", "none"]) {
                    expect([id, answerable(id)]).toEqual([id, false]);
                }
                resolved(reg, "command");
                expect(answerable("command")).toBe(false);
                expect(manager.isAnswerableByButton("s-none", "plan")).toBe(false);
            });

            test("only an answer that is taken ties the chat to the phone", async () => {
                const handle = new FakeHandle();
                const reg = start("s-late", { handle });
                manager.mintAgentToken("s-late");
                started(reg);
                opened(reg, "s-late", "r1");
                opened(reg, "s-late", "r2");
                resolved(reg, "r1");
                const phone: ClientContext = {
                    clientId: "push:mob-1",
                    principal: "mobile",
                    mobileSessionId: "mob-1",
                };
                const answer = (requestId: string) =>
                    manager.respondRequest("s-late", { requestId, decision: "allow_once" }, phone);
                await expectRejects(answer("r1"), "not found");
                expect(manager.getLinkedPhones("s-late")).toEqual([]);
                await answer("r2");
                expect(manager.getLinkedPhones("s-late")).toEqual(["mob-1"]);
                expect(handle.responses).toEqual([{ requestId: "r2", decision: "allow_once" }]);
            });

            test("a finished turn once, until it is seen", async () => {
                const reg = start("s-fin");
                runTurn(reg, "turn-1");
                const outcome = outcomeOf("s-fin");
                expect(reported).toEqual([outcome]);
                expect(manager.isWaitingUnseen("s-fin", outcome)).toBe(true);
                expect(manager.isWaitingUnseen("s-fin", "another")).toBe(false);
                manager.publishCurrentStatus("s-fin", "all");
                expect(reported).toEqual([outcome]);
                await manager.visit("s-fin", outcome, { clientId: "c1", principal: "local" });
                expect(manager.isWaitingUnseen("s-fin", outcome)).toBe(false);
                expect(reported).toEqual([outcome]);
            });

            test("nothing for a turn the owner stopped", () => {
                runTurn(start("s-stopped"), "turn-1", "interrupted");
                expect(reported).toEqual([]);
            });

            test("a turn that left work running, once that ends without waking the agent", async () => {
                const { reg, report } = startWithWork("s-work");
                report(1);
                runTurn(reg, "turn-1");
                report(0);
                expect(reported).toEqual([]);
                expect(manager.isWaitingUnseen("s-work", outcomeOf("s-work"))).toBe(false);
                await Bun.sleep(WAKE_GRACE_MS + 30);
                expect(reported).toEqual([outcomeOf("s-work")]);
            });

            test("only the last turn when the work wakes the agent", async () => {
                const { reg, report } = startWithWork("s-woken");
                report(1);
                runTurn(reg, "turn-1");
                report(0);
                started(reg, "turn-2");
                await Bun.sleep(WAKE_GRACE_MS + 30);
                expect(reported).toEqual([]);
                completed(reg, "turn-2");
                expect(reported).toEqual([outcomeOf("s-woken")]);
            });

            test("an outcome again after a request that came on top of it", () => {
                const reg = start("s-again");
                runTurn(reg, "turn-1");
                const outcome = outcomeOf("s-again");
                opened(reg, "s-again");
                expect(manager.isWaitingUnseen("s-again", outcome)).toBe(false);
                expect(reported).toEqual([outcome]);
                resolved(reg);
                expect(reported).toEqual([outcome, outcome]);
            });

            test("an outcome whose status looks unchanged when it starts to count", async () => {
                const { reg, report } = startWithWork("s-hidden");
                report(1);
                runTurn(reg, "turn-1");
                opened(reg, "s-hidden");
                report(0);
                await Bun.sleep(WAKE_GRACE_MS + 30);
                expect(reported).toEqual([]);
                const statuses = statusEvents("s-hidden").length;
                resolved(reg);
                expect(statusEvents("s-hidden")).toHaveLength(statuses);
                expect(reported).toEqual([outcomeOf("s-hidden")]);
            });

            test("an outcome again when its dev server became work and then ended", async () => {
                const { reg, report } = startWithWork("s-dev");
                devServerCount = 1;
                report(1);
                runTurn(reg, "turn-1");
                const outcome = outcomeOf("s-dev");
                expect(reported).toEqual([outcome]);
                devServerCount = 0;
                manager.devServersChanged();
                expect(manager.isWaitingUnseen("s-dev", outcome)).toBe(false);
                report(0);
                await Bun.sleep(WAKE_GRACE_MS + 30);
                expect(reported).toEqual([outcome, outcome]);
            });

            test("a first turn that ended before the chat was published", () => {
                const reg = start("s-early", { requirePublish: true });
                runTurn(reg, "turn-1");
                expect(reported).toEqual([]);
                reg.markPublished();
                manager.publishCurrentStatus("s-early", "all");
                expect(reported).toEqual([outcomeOf("s-early")]);
            });

            test("never an outcome restored after a restart", async () => {
                const reg = start("s-restored");
                await manager.continueAfterRestart("s-restored", {
                    message: null,
                    releaseQueue: false,
                    unread: true,
                    unreadSince: null,
                    mayHandOff: () => true,
                });
                expect(outcomeOf("s-restored")).toBeString();
                opened(reg, "s-restored");
                resolved(reg);
                expect(reported).toEqual([]);
                runTurn(reg, "turn-2");
                expect(reported).toEqual([outcomeOf("s-restored")]);
            });

            test("nothing is pending or waiting in a chat that is closing", async () => {
                const handle = new FakeHandle();
                let release = () => {};
                handle.closeGate = new Promise((resolve) => (release = resolve));
                const reg = start("s-closing", { handle });
                runTurn(reg, "turn-1");
                const outcome = outcomeOf("s-closing");
                opened(reg, "s-closing");
                const stopping = manager.stopSession("s-closing");
                expect(manager.hasPendingRequest("s-closing", "r1")).toBe(false);
                expect(manager.isWaitingUnseen("s-closing", outcome)).toBe(false);
                release();
                await stopping;
                expect(reported).toEqual([outcome]);
            });

            test("a callback that throws changes nothing", () => {
                const error = spyOn(console, "error").mockImplementation(() => {});
                try {
                    onRequestOpened = onUnseenOutcome = () => {
                        throw new Error("push is broken");
                    };
                    const reg = start("s-throws");
                    started(reg);
                    opened(reg, "s-throws");
                    expect(statusEvents("s-throws").at(-1)?.status).toBe("attention");
                    resolved(reg);
                    completed(reg);
                    expect(statusEvents("s-throws").at(-1)?.outcome).toBe(outcomeOf("s-throws"));
                    expect(error).toHaveBeenCalledTimes(2);
                } finally {
                    error.mockRestore();
                }
            });
        });

        test("a repeated error gets a new outcome even though the status stays attention", () => {
            start("s-err2");
            manager.reportSessionError("s-err2", "boom");
            manager.reportSessionError("s-err2", "boom again");
            const events = statusEvents("s-err2");
            expect(events).toHaveLength(2);
            expect(events.map((e) => e.status)).toEqual(["attention", "attention"]);
            expect(events[0]?.outcome).not.toBe(events[1]?.outcome);
        });

        test("a completion under a pending request publishes its outcome", () => {
            const reg = start("s-under");
            reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
            reg.onEvent({ type: "request.opened", request: approval("s-under", "r1") });
            expect(statusEvents("s-under").at(-1)).toEqual({
                sessionId: "s-under",
                status: "attention",
                mode: "sdk",
                outcome: null,
                outcomeAt: null,
            } as StatusPayload);
            reg.onEvent({
                type: "turn.completed",
                turnId: "turn-1",
                status: "completed",
                finishedAt: at,
            });
            const afterCompletion = statusEvents("s-under").at(-1);
            expect(afterCompletion?.status).toBe("attention");
            expect(typeof afterCompletion?.outcome).toBe("string");

            reg.onEvent({ type: "request.resolved", requestId: "r1", decision: "allow_once" });
            expect(manager.getGlobalSessionStatus("s-under")).toBe("attention");
            expect(manager.getUnseenOutcomeId("s-under")).toBe(afterCompletion?.outcome ?? null);
        });

        test("an interrupted turn leaves nothing unseen", () => {
            const reg = start("s-int");
            runTurn(reg, "turn-1", "interrupted");
            expect(statusEvents("s-int").at(-1)).toMatchObject({ status: null, outcome: null });
            expect(manager.getGlobalSessionStatus("s-int")).toBeNull();
            expect(tray.getSessionStatus("s-int")).toBe("idle");
        });

        test("deltas during a turn do not repeat the working broadcast", () => {
            const reg = start("s-delta");
            reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
            for (const delta of ["a", "b"]) {
                reg.onEvent({
                    type: "item.delta",
                    turnId: "turn-1",
                    itemId: "msg-1",
                    field: "text",
                    delta,
                });
            }
            reg.onEvent({ type: "session.config", config: { model: "m" } });
            expect(statusEvents("s-delta").map((e) => e.status)).toEqual(["working"]);
        });

        test("a resumed session starts with nothing unseen", async () => {
            const line = (event: unknown) => JSON.stringify({ v: 1, timestamp: at, event });
            owners.set("s-resumed", { taskId: "t-status" });
            const reg = manager.registerLiveSession({
                sessionId: "s-resumed",
                agentType: "claude",
                handle: new FakeHandle(),
                initialRecords: [
                    line({ type: "turn.started", turnId: "turn-old", startedAt: at }),
                    line({
                        type: "turn.completed",
                        turnId: "turn-old",
                        status: "completed",
                        finishedAt: at,
                    }),
                ],
            });
            expect(reg.generation).toBeTruthy();
            expect(manager.getGlobalSessionStatus("s-resumed")).toBeNull();
            expect(manager.getGlobalSessionStatuses()).not.toHaveProperty("s-resumed");
            expect(manager.getUnseenOutcomes()).not.toHaveProperty("s-resumed");
            manager.publishCurrentStatus("s-resumed", "all");
            expect(statusEvents("s-resumed").at(-1)).toMatchObject({
                status: null,
                outcome: null,
            });
        });

        test("closing clears pending input and later events stay quiet", () => {
            const reg = start("s-close");
            reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
            reg.onEvent({ type: "request.opened", request: approval("s-close", "r1") });
            manager.markClosing("s-close");
            expect(statusEvents("s-close").at(-1)).toMatchObject({ status: null, outcome: null });
            expect(tray.getSessionStatus("s-close")).toBe("idle");
            const count = statusEvents("s-close").length;
            reg.onEvent({
                type: "turn.completed",
                turnId: "turn-1",
                status: "completed",
                finishedAt: at,
            });
            manager.publishCurrentStatus("s-close", "all");
            expect(statusEvents("s-close")).toHaveLength(count);
            manager.clearClosing("s-close");
        });

        test("a failed teardown still clears the status and stays quiet", async () => {
            owners.set("s-drain", { taskId: "t-status" });
            tray.registerSession("s-drain", "claude");
            const handle = new FakeHandle();
            let failures = 1;
            handle.close = async () => {
                if (failures-- > 0) throw new Error("close failed");
            };
            const reg = manager.registerLiveSession({
                sessionId: "s-drain",
                agentType: "claude",
                handle,
            });
            reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
            reg.onEvent({ type: "request.opened", request: approval("s-drain", "r1") });
            await expectRejects(manager.stopSession("s-drain"));
            expect(statusEvents("s-drain").at(-1)).toMatchObject({ status: null, outcome: null });
            const count = statusEvents("s-drain").length;
            reg.onEvent({
                type: "turn.completed",
                turnId: "turn-1",
                status: "completed",
                finishedAt: at,
            });
            expect(statusEvents("s-drain")).toHaveLength(count);
        });

        test("closing an unpublished session broadcasts nothing", () => {
            start("s-unpub-close", { requirePublish: true });
            manager.markClosing("s-unpub-close");
            expect(statusEvents("s-unpub-close")).toHaveLength(0);
            manager.clearClosing("s-unpub-close");
        });

        test("a visit to the current outcome clears it for everyone", async () => {
            const reg = start("s-visit");
            runTurn(reg, "turn-1");
            const outcome = manager.getUnseenOutcomeId("s-visit");
            if (!outcome) throw new Error("expected an outcome");
            await manager.visit("s-visit", outcome, { clientId: "c1" });
            expect(statusEvents("s-visit").at(-1)).toMatchObject({ status: null, outcome: null });
            expect(unicastStatus("c1", "s-visit").at(-1)).toMatchObject({
                status: null,
                outcome: null,
            });
            expect(tray.getSessionStatus("s-visit")).toBe("idle");
            expect(manager.getGlobalSessionStatuses()).not.toHaveProperty("s-visit");
        });

        test("a stale visit changes nothing and sends the visitor a fresh snapshot", async () => {
            const reg = start("s-stale");
            runTurn(reg, "turn-1");
            const old = manager.getUnseenOutcomeId("s-stale");
            runTurn(reg, "turn-2");
            const current = manager.getUnseenOutcomeId("s-stale");
            if (!old) throw new Error("expected an outcome");
            const before = statusEvents("s-stale").length;
            await manager.visit("s-stale", old, { clientId: "c1" });
            expect(statusEvents("s-stale")).toHaveLength(before);
            expect(unicastStatus("c1", "s-stale").at(-1)).toMatchObject({
                status: "attention",
                outcome: current,
            });
        });

        test("an outcome from an earlier generation never matches the resumed one", async () => {
            const first = start("s-gen");
            runTurn(first, "turn-1");
            const old = manager.getUnseenOutcomeId("s-gen");
            await manager.stopSession("s-gen");
            const second = start("s-gen");
            runTurn(second, "turn-2");
            const current = manager.getUnseenOutcomeId("s-gen");
            if (!old) throw new Error("expected an outcome");
            await manager.visit("s-gen", old, { clientId: "c1" });
            expect(manager.getUnseenOutcomeId("s-gen")).toBe(current);
        });

        test("a session replaced while a mobile visit awaits eligibility rejects the visit", async () => {
            let release = () => {};
            const held = new Promise<boolean>((resolve) => {
                release = () => resolve(true);
            });
            const mobileManager = new SdkSessionManager({
                taskStore: store,
                trayStateTracker: tray,
                broadcast: (event) => broadcasts.push(event),
                sendToClient: () => true,
                sessionQueue: queue,
                getLiveOrStartingOwner: (id) => owners.get(id) ?? null,
                isMobileSessionActive: (id) => activeMobileSessions.has(id),
                isSessionMobileEligible: () => held,
            });
            owners.set("s-await", { taskId: "t-status" });
            const reg = mobileManager.registerLiveSession({
                sessionId: "s-await",
                agentType: "claude",
                handle: new FakeHandle(),
            });
            runTurn(reg, "turn-1");
            const outcome = mobileManager.getUnseenOutcomeId("s-await");
            if (!outcome) throw new Error("expected an outcome");
            const visit = mobileManager.visit("s-await", outcome, {
                clientId: "m1",
                principal: "mobile",
                mobileSessionId: "mob-1",
            });
            await mobileManager.stopSession("s-await");
            mobileManager.registerLiveSession({
                sessionId: "s-await",
                agentType: "claude",
                handle: new FakeHandle(),
            });
            release();
            await expectRejects(visit);
            await mobileManager.stopAllSessions();
        });

        test("visiting under a pending request acknowledges the completion and keeps input", async () => {
            const reg = start("s-vin");
            reg.onEvent({ type: "turn.started", turnId: "turn-1", startedAt: at });
            reg.onEvent({ type: "request.opened", request: approval("s-vin", "r1") });
            reg.onEvent({
                type: "turn.completed",
                turnId: "turn-1",
                status: "completed",
                finishedAt: at,
            });
            const outcome = manager.getUnseenOutcomeId("s-vin");
            if (!outcome) throw new Error("expected an outcome");
            await manager.visit("s-vin", outcome, { clientId: "c1" });
            expect(statusEvents("s-vin").at(-1)).toMatchObject({
                status: "attention",
                outcome: null,
            });
            reg.onEvent({ type: "request.resolved", requestId: "r1", decision: "allow_once" });
            expect(statusEvents("s-vin").at(-1)).toMatchObject({ status: null, outcome: null });
        });

        test("a visit to an unknown or closing session throws", async () => {
            await expectRejects(manager.visit("s-missing", "x", { clientId: "c1" }));
            const reg = start("s-closing-visit");
            runTurn(reg, "turn-1");
            manager.markClosing("s-closing-visit");
            await expectRejects(manager.visit("s-closing-visit", "x", { clientId: "c1" }));
            manager.clearClosing("s-closing-visit");
        });
    });

    describe("pending request kinds", () => {
        const openedAt = "2026-12-16T10:00:01.000Z";
        const laterOpenedAt = "2026-12-16T10:05:00.000Z";
        function approvalRequest(
            requestId: string,
            requestKind: "command" | "plan",
        ): SdkPendingApprovalRequest {
            return {
                requestId,
                sessionId: "s-kind",
                turnId: "turn-1",
                kind: "approval",
                requestKind,
                title: "Approve",
                createdAt: openedAt,
                options: ["allow_once", "deny"],
            };
        }
        const questionRequest: SdkPendingRequest = {
            requestId: "q-1",
            sessionId: "s-kind",
            turnId: "turn-1",
            kind: "user_input",
            createdAt: laterOpenedAt,
            questions: [],
        };

        function pendingBroadcasts(): SdkPendingRequestsChangedEvent[] {
            return broadcasts
                .filter((ev) => ev.type === MSG.SDK_PENDING_REQUESTS_CHANGED)
                .map((ev) => ev.payload as SdkPendingRequestsChangedEvent);
        }

        async function startSession(owner: { taskId?: string; master?: true }) {
            owners.set("s-kind", owner);
            tray.registerSession("s-kind", "claude");
            const reg = manager.registerLiveSession({
                sessionId: "s-kind",
                agentType: "claude",
                handle: new FakeHandle(),
            });
            reg.onEvent({
                type: "turn.started",
                turnId: "turn-1",
                startedAt: "2026-12-16T10:00:00.000Z",
            });
            return reg;
        }

        test("opening a plan approval says so, with the opened request", async () => {
            const reg = await startSession({ taskId: "t-kind" });
            reg.onEvent({ type: "request.opened", request: approvalRequest("plan-1", "plan") });
            expect(pendingBroadcasts().at(-1)).toEqual({
                sessionId: "s-kind",
                count: 1,
                kind: "plan",
                since: openedAt,
                openedKind: "plan",
                openedRequestId: "plan-1",
            });
        });

        test("the oldest open request names the kind and the time; the opened one rides along", async () => {
            const reg = await startSession({ taskId: "t-kind" });
            reg.onEvent({ type: "request.opened", request: approvalRequest("a-1", "command") });
            reg.onEvent({ type: "request.opened", request: questionRequest });
            expect(pendingBroadcasts().at(-1)).toEqual({
                sessionId: "s-kind",
                count: 2,
                kind: "approval",
                since: openedAt,
                approval: approvalRequest("a-1", "command"),
                openedKind: "question",
                openedRequestId: "q-1",
            });
        });

        test("the oldest approval rides along in full, on both the event and the list", async () => {
            const reg = await startSession({ taskId: "t-kind" });
            const [first, second] = [
                approvalRequest("a-1", "command"),
                approvalRequest("a-2", "command"),
            ];
            reg.onEvent({ type: "request.opened", request: first });
            reg.onEvent({ type: "request.opened", request: second });
            expect(pendingBroadcasts().at(-1)?.approval).toEqual(first);
            expect(manager.getPendingApprovals()).toEqual({ "s-kind": first });
            expect(manager.getPendingApprovals("mobile")).toEqual({ "s-kind": first });
            reg.onEvent({ type: "request.resolved", requestId: "a-1", decision: "deny" });
            expect(pendingBroadcasts().at(-1)?.approval).toEqual(second);
            reg.onEvent({ type: "request.resolved", requestId: "a-2", decision: "deny" });
            expect(manager.getPendingApprovals()).toEqual({});
        });

        test("a plan, a cut-off and a very long approval are answered in the chat only", async () => {
            const reg = await startSession({ taskId: "t-kind" });
            const requests = [
                approvalRequest("plan-1", "plan"),
                { ...approvalRequest("cut-1", "command"), detailTruncated: true },
                { ...approvalRequest("long-1", "command"), command: "x".repeat(9 * 1024) },
            ];
            for (const request of requests) {
                reg.onEvent({ type: "request.opened", request });
                expect(pendingBroadcasts().at(-1)?.count).toBe(1);
                expect(pendingBroadcasts().at(-1)?.approval).toBeUndefined();
                expect(manager.getPendingApprovals()).toEqual({});
                const { requestId } = request;
                reg.onEvent({ type: "request.resolved", requestId, decision: "deny" });
            }
        });

        test("resolving reports the new count, kind and time without an opened kind", async () => {
            const reg = await startSession({ taskId: "t-kind" });
            reg.onEvent({ type: "request.opened", request: approvalRequest("a-1", "command") });
            reg.onEvent({ type: "request.opened", request: questionRequest });
            reg.onEvent({ type: "request.resolved", requestId: "a-1", decision: "allow_once" });
            expect(pendingBroadcasts().at(-1)).toEqual({
                sessionId: "s-kind",
                count: 1,
                kind: "question",
                since: laterOpenedAt,
            });
            reg.onEvent({ type: "request.resolved", requestId: "q-1", decision: "allow_once" });
            expect(pendingBroadcasts().at(-1)).toEqual({ sessionId: "s-kind", count: 0 });
        });

        test("stopping a chat with an open request reports 0 without a time", async () => {
            const reg = await startSession({ taskId: "t-kind" });
            reg.onEvent({ type: "request.opened", request: questionRequest });
            await manager.stopSession("s-kind");
            expect(pendingBroadcasts().at(-1)).toEqual({ sessionId: "s-kind", count: 0 });
        });

        test("a background chat is on none of the lists, times included", async () => {
            manager.beginSessionLaunch("s-kind", { internal: true });
            const reg = await startSession({ taskId: "t-kind" });
            reg.onEvent({ type: "request.opened", request: questionRequest });
            manager.reportSessionError("s-kind", "boom");
            expect(manager.getUnseenOutcomeId("s-kind")).not.toBeNull();
            expect([
                manager.getPendingRequestCounts(),
                manager.getPendingRequestKinds(),
                manager.getPendingRequestTimes(),
                manager.getPendingApprovals(),
                manager.getGlobalSessionStatuses(),
                manager.getUnseenOutcomes(),
                manager.getUnseenOutcomeTimes(),
            ]).toEqual([{}, {}, {}, {}, {}, {}, {}]);
        });

        for (const owner of [{ taskId: "t-kind" }, { master: true }] as const) {
            test(`mobile sees the requests of a session owned by ${JSON.stringify(owner)}`, async () => {
                const reg = await startSession(owner);
                reg.onEvent({ type: "request.opened", request: questionRequest });
                expect(manager.getPendingRequestCounts("mobile")).toEqual({ "s-kind": 1 });
                expect(manager.getPendingRequestKinds("mobile")).toEqual({ "s-kind": "question" });
                expect(manager.getPendingRequestTimes("mobile")).toEqual({
                    "s-kind": laterOpenedAt,
                });
                owners.delete("s-kind");
                expect(manager.getPendingRequestCounts("mobile")).toEqual({});
                expect(manager.getPendingRequestKinds("mobile")).toEqual({});
                expect(manager.getPendingRequestTimes("mobile")).toEqual({});
                expect(manager.getPendingRequestKinds()).toEqual({ "s-kind": "question" });
                manager.reportSessionError("s-kind", "boom");
                expect(Object.keys(manager.getUnseenOutcomeTimes())).toEqual(["s-kind"]);
                expect(manager.getUnseenOutcomeTimes("mobile")).toEqual({});
            });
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

    test("atomic mobile pairing revocation blocks token minting, revokes live/starting tokens, and keeps a phone subscribed on a move to master", async () => {
        owners.set("s-start", { taskId: "t1" });
        manager.beginSessionLaunch("s-start", { mobileSessionIds: ["mob-1"] });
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

        owners.set("s-desk", { master: true });
        unicastEvents.length = 0;
        reg.onEvent({
            type: "turn.started",
            turnId: "t-after-move",
            startedAt: "2026-12-11T10:01:00.000Z",
        });
        expect(unicastEvents.filter((e) => e.clientId === "mob-client")).not.toEqual([]);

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

    test("a tool_call's outputImages survive .sdk.jsonl replay", async () => {
        owners.set("s-images", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-images",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const outputImages = [{ index: 0, mimeType: "image/png", sizeBytes: 80 }];
        reg.onEvent({
            type: "turn.started",
            turnId: "turn-img",
            startedAt: "2026-12-18T10:00:00.000Z",
        });
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "tool-img",
                turnId: "turn-img",
                createdAt: "2026-12-18T10:00:00.000Z",
                kind: "tool_call",
                toolName: "mcp__shots__capture",
                status: "completed",
                output: "captured",
                outputImages,
            },
        });
        reg.onEvent({
            type: "turn.completed",
            turnId: "turn-img",
            status: "completed",
            finishedAt: "2026-12-18T10:00:01.000Z",
        });

        await queue.drain();
        const persistedLines = await store.readSdkSessionEvents("t1", "s-images");
        manager.registerLiveSession({
            sessionId: "s-images-restored",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: persistedLines,
        });
        const sub = await manager.subscribe("c-images", "s-images-restored");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind === "snapshot") {
            const item = sub.snapshot.items.find((i) => i.id === "tool-img");
            expect(item?.kind === "tool_call" && item.outputImages).toEqual(outputImages);
        }
    });

    test("an answer over the field cap keeps generatedImages live, in a history page and after replay", async () => {
        owners.set("s-gen", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-gen",
            agentType: "codex",
            handle: new FakeHandle(),
        });
        await manager.subscribe("c-gen", "s-gen");
        const generatedImages = [{ path: "/tmp/fox.png" }, { path: "/tmp/fox-2.png" }];
        reg.onEvent({
            type: "turn.started",
            turnId: "turn-gen",
            startedAt: "2026-12-18T10:00:00.000Z",
        });
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "msg-gen",
                turnId: "turn-gen",
                createdAt: "2026-12-18T10:00:00.000Z",
                kind: "assistant_message",
                text: "F".repeat(SDK_MAX_FIELD_BYTES + 1024),
                streaming: false,
                generatedImages,
            },
        });
        reg.onEvent({
            type: "turn.completed",
            turnId: "turn-gen",
            status: "completed",
            finishedAt: "2026-12-18T10:00:01.000Z",
        });

        const live = unicastEvents
            .filter((e) => e.clientId === "c-gen" && e.event.type === MSG.SDK_SESSION_EVENT)
            .map((e) => (e.event.payload as SdkStreamEnvelope).event)
            .find((event) => event.type === "item.upsert" && event.item.id === "msg-gen");
        expect(live?.type === "item.upsert" && live.item).toMatchObject({
            textTruncated: true,
            generatedImages,
        });

        const page = await manager.getHistoryPage("s-gen", "1", 16 * 1024);
        const paged = page.items.find((item) => item.id === "msg-gen");
        expect(paged).toMatchObject({ textTruncated: true, generatedImages });

        await queue.drain();
        const persistedLines = await store.readSdkSessionEvents("t1", "s-gen");
        manager.registerLiveSession({
            sessionId: "s-gen-restored",
            agentType: "codex",
            handle: new FakeHandle(),
            initialRecords: persistedLines,
        });
        const sub = await manager.subscribe("c-gen-2", "s-gen-restored");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind === "snapshot") {
            const item = sub.snapshot.items.find((i) => i.id === "msg-gen");
            expect(item?.kind === "assistant_message" && item.generatedImages).toEqual(
                generatedImages,
            );
        }
    });

    test("htmlRender survives a tight history page and persisted replay", async () => {
        owners.set("s-html", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-html",
            agentType: "codex",
            handle: new FakeHandle(),
        });
        const htmlRender = { renderId: "abc", title: "T", height: 200 };
        reg.onEvent({ type: "turn.started", turnId: "t-html", startedAt: "2026-12-18T10:00:00Z" });
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "html-tool",
                turnId: "t-html",
                createdAt: "2026-12-18T10:00:00Z",
                kind: "tool_call",
                toolName: "html_render",
                status: "completed",
                output: "x".repeat(SDK_MAX_FIELD_BYTES + 1024),
                htmlRender,
            },
        });
        reg.onEvent({
            type: "turn.completed",
            turnId: "t-html",
            status: "completed",
            finishedAt: "2026-12-18T10:00:01Z",
        });
        expect(
            (await manager.getHistoryPage("s-html", "1", 16 * 1024)).items.find(
                (i) => i.id === "html-tool",
            ),
        ).toMatchObject({ htmlRender });
        await queue.drain();
        const lines = await store.readSdkSessionEvents("t1", "s-html");
        manager.registerLiveSession({
            sessionId: "s-html-replay",
            agentType: "codex",
            handle: new FakeHandle(),
            initialRecords: lines,
        });
        const sub = await manager.subscribe("c-html", "s-html-replay");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind === "snapshot")
            expect(sub.snapshot.items.find((i) => i.id === "html-tool")).toMatchObject({
                htmlRender,
            });
    });
    test("compaction keeps every key request that isn't settled, whole", () => {
        const now = "2026-12-23T10:00:00.000Z";
        const upsert = (item: object) =>
            JSON.stringify({ v: 1, timestamp: now, event: { type: "item.upsert", item } });
        const request = (id: string, state: object) =>
            upsert({
                id,
                turnId: "t1",
                createdAt: now,
                kind: "secret_request",
                label: "TEST_KEY",
                reason: "why ".repeat(50),
                ...state,
            });
        const answer = (delivery: string) => ({
            status: "saved",
            files: { value: "/tmp/made-up/file" },
            delivery,
        });
        const filler = (count: number, prefix: string) =>
            Array.from({ length: count }, (_, i) =>
                upsert({
                    id: `${prefix}${i}`,
                    turnId: "t1",
                    createdAt: now,
                    kind: "assistant_message",
                    text: "a".repeat(400),
                    streaming: false,
                }),
            );
        const kept = {
            queued: request("queued", answer("queued")),
            pending: request("pending", { status: "pending" }),
            sending: request("sending", answer("sending")),
            unconfirmed: request("unconfirmed", answer("unconfirmed")),
        };
        const settledLater = request("later", answer("sent"));
        const lines = [
            request("queued", { status: "pending" }),
            ...Object.values(kept),
            request("later", { status: "pending" }),
            request("settled", { status: "pending" }),
            request("settled", answer("sent")),
            ...filler(40, "old"),
            ...filler(20, "new"),
            settledLater,
        ];
        const keepBytes = 12_000;
        const compacted = TaskStore.compactSdkLogBuffer(
            Buffer.from(lines.join("\n") + "\n"),
            keepBytes,
        );
        expect(compacted.byteLength).toBeLessThanOrEqual(keepBytes);
        const requests = compacted
            .toString("utf-8")
            .split("\n")
            .filter((line) => line.includes('"secret_request"'));
        expect(requests).toEqual([...Object.values(kept), settledLater]);
    });

    test("compaction keeps a key request whose line only the pinned state pushes out", () => {
        const now = "2026-12-23T10:00:00.000Z";
        const upsert = (item: object) =>
            JSON.stringify({ v: 1, timestamp: now, event: { type: "item.upsert", item } });
        const request = upsert({
            id: "r1",
            turnId: "t1",
            createdAt: now,
            kind: "secret_request",
            label: "TEST_KEY",
            reason: "For the test.",
            status: "pending",
        });
        const message = (i: number) =>
            upsert({
                id: `m${i}`,
                turnId: "t1",
                createdAt: now,
                kind: "assistant_message",
                text: "a".repeat(200),
                streaming: false,
            });
        const config = JSON.stringify({
            v: 1,
            timestamp: now,
            event: { type: "session.config", config: { model: "m".repeat(200) } },
        });
        const kept = [request, ...Array.from({ length: 6 }, (_, i) => message(i))];
        // Exactly what fits without the pinned config.
        const keepBytes = Buffer.byteLength(kept.join("\n") + "\n");
        const compacted = TaskStore.compactSdkLogBuffer(
            Buffer.from([config, message(99), ...kept].join("\n") + "\n"),
            keepBytes,
        );
        const lines = compacted.toString("utf-8").split("\n").filter(Boolean);
        expect(compacted.byteLength).toBeLessThanOrEqual(keepBytes);
        expect(lines.some((line) => line.includes('"session.config"'))).toBe(true);
        expect(lines.filter((line) => line === request)).toHaveLength(1);
    });

    test("invalid htmlRender is excluded from compaction metadata", () => {
        const line = (event: unknown) =>
            JSON.stringify({ v: 1, event, timestamp: "2026-12-18T10:00:00Z" });
        const lines = [
            line({
                type: "item.upsert",
                item: {
                    id: "bad-html",
                    turnId: "t",
                    createdAt: "2026-12-18T10:00:00Z",
                    kind: "tool_call",
                    toolName: "html_render",
                    status: "completed",
                    htmlRender: { renderId: "../x", title: "T", height: 200 },
                },
            }),
            ...Array.from({ length: 20 }, () =>
                line({
                    type: "item.delta",
                    itemId: "bad-html",
                    turnId: "t",
                    field: "output",
                    delta: "x".repeat(4096),
                }),
            ),
        ];
        const compacted = TaskStore.compactSdkLogBuffer(
            Buffer.from(lines.join("\n") + "\n"),
            16 * 1024,
        ).toString();
        expect(compacted).not.toContain('"htmlRender"');
    });

    test("outputImages and generatedImages survive log compaction into metadata checkpoints", async () => {
        const htmlRender = { renderId: "abc", title: "T", height: 200 };
        const outputImages = [{ index: 0, mimeType: "image/png", sizeBytes: 80 }];
        const generatedImages = [{ path: "/Users/me/.codex/generated_images/fox.png" }];
        const line = (event: Record<string, unknown>) =>
            JSON.stringify({ v: 1, timestamp: "2026-12-18T10:00:00.000Z", event });
        const lines = [
            line({ type: "turn.started", turnId: "turn-m", startedAt: "2026-12-18T10:00:00.000Z" }),
            line({
                type: "item.upsert",
                item: {
                    id: "tool-m",
                    turnId: "turn-m",
                    createdAt: "2026-12-18T10:00:00.000Z",
                    kind: "tool_call",
                    toolName: "mcp__shots__capture",
                    status: "running",
                    outputImages,
                    htmlRender,
                },
            }),
            line({
                type: "item.upsert",
                item: {
                    id: "answer-m",
                    turnId: "turn-m",
                    createdAt: "2026-12-18T10:00:00.000Z",
                    kind: "assistant_message",
                    text: "",
                    streaming: true,
                    generatedImages,
                },
            }),
        ];
        // Padding that pushes both upserts out of the kept suffix, so only deltas remain.
        for (let i = 0; i < 10; i += 1) {
            lines.push(
                line({
                    type: "item.delta",
                    turnId: "turn-m",
                    itemId: "tool-m",
                    field: "output",
                    delta: "x".repeat(4 * 1024),
                }),
            );
        }
        for (let i = 0; i < 4; i += 1) {
            lines.push(
                line({
                    type: "item.delta",
                    turnId: "turn-m",
                    itemId: "tool-m",
                    field: "output",
                    delta: `out ${i} ${"o".repeat(1024)}\n`,
                }),
                line({
                    type: "item.delta",
                    turnId: "turn-m",
                    itemId: "answer-m",
                    field: "text",
                    delta: `text ${i} `,
                }),
            );
        }
        const compacted = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${lines.join("\n")}\n`, "utf-8"),
            16 * 1024,
        )
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        // The original upserts were dropped: both items come back from metadata checkpoints.
        const upserts = compacted.filter((l) => l.includes('"item.upsert"'));
        expect(upserts.length).toBe(2);
        expect(upserts.every((l) => l.startsWith('{"seq":'))).toBe(true);

        owners.set("s-media-compacted", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-media-compacted",
            agentType: "codex",
            handle: new FakeHandle(),
            initialRecords: compacted,
        });
        const sub = await manager.subscribe("c-media-compacted", "s-media-compacted");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind === "snapshot") {
            const tool = sub.snapshot.items.find((i) => i.id === "tool-m");
            expect(tool?.kind === "tool_call" && tool.outputImages).toEqual(outputImages);
            expect(tool?.kind === "tool_call" && tool.htmlRender).toEqual(htmlRender);
            const answer = sub.snapshot.items.find((i) => i.id === "answer-m");
            expect(answer?.kind === "assistant_message" && answer.generatedImages).toEqual(
                generatedImages,
            );
        }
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

    test("sdk-agent reads and logs to another owner's task, and its entries name its own session", async () => {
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
        registerTaskRoutes({
            branches: createBranchService({ taskStore: store }),
            apiRouter,
            taskStore: store,
            ptyManager: { close: () => {} } as never,
            broadcast: () => {},
            gitService: {} as never,
            browserTabService: { closeForOwner: async () => {} },
            flowStore: {
                getFlowRunsForOwner: async () => [],
                getAllActiveRuns: async () => [],
            } as never,
            flowRunner: { failFlowByIds: async () => {} } as never,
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
            { instanceId: "main", backendUid: "uid-cross" },
        );
        const started = await server.start();
        try {
            owners.set("sess-b", { taskId: taskB.id });
            manager.registerLiveSession({
                sessionId: "sess-b",
                agentType: "claude",
                handle: new FakeHandle(),
            });
            const headersB = {
                Authorization: `Bearer ${manager.mintAgentToken("sess-b")}`,
                "Content-Type": "application/json",
            };

            const url = `http://127.0.0.1:${started.port}/api/tasks/${taskA.id}`;
            const read = await fetch(url, { headers: headersB });
            expect(read.status).toBe(200);
            expect(((await read.json()) as { task: { id: string } }).task.id).toBe(taskA.id);

            const logged = await fetch(`${url}/log`, {
                method: "POST",
                headers: { ...headersB, "x-taskflow-session-id": "someone-else" },
                body: JSON.stringify({
                    type: "info",
                    message: "from B",
                    sessionId: "someone-else",
                }),
            });
            expect(logged.status).toBe(201);
            const log = await store.getTaskLog(taskA.id);
            expect(log.map((entry) => [entry.message, entry.sessionId])).toEqual([
                ["from B", "sess-b"],
            ]);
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

    test("ignores interrupt when expected turnId does not match the active turn", async () => {
        owners.set("s-turn-guard", { taskId: "t1" });
        const handle = new FakeHandle();
        let interrupts = 0;
        handle.interrupt = async () => {
            interrupts += 1;
        };
        const cb = manager.registerLiveSession({
            sessionId: "s-turn-guard",
            agentType: "claude",
            handle,
        });
        cb.onEvent({
            type: "turn.started",
            turnId: "turn-2",
            startedAt: "2026-12-22T10:00:00.000Z",
        });

        await manager.interrupt("s-turn-guard", { force: false, turnId: "turn-1" });
        expect(interrupts).toBe(0);

        await manager.interrupt("s-turn-guard", { force: false, turnId: "turn-2" });
        expect(interrupts).toBe(1);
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

        // 2) Mobile read RPCs reject if pairing is revoked or the owner goes during async lookup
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

        // Case A: the owner goes while subscribe's async lookup is pending
        onEligibilityCheck = () => {
            owners.delete("s-mob-race");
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

        // Case C: the owner goes while getHistoryPage's async lookup is pending
        onEligibilityCheck = () => {
            owners.delete("s-mob-race");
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

    test("lets sdk-agent PATCH /api/tasks/:taskId until its token is revoked, surfaces failed force interrupts, and scopes natural exits to generation", async () => {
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

        // 3) sdk-agent token can GET and PATCH a task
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
        registerTaskRoutes({
            branches: createBranchService({ taskStore: store }),
            apiRouter,
            taskStore: store,
            ptyManager: { close: () => {} } as never,
            broadcast: () => {},
            gitService: {} as never,
            browserTabService: { closeForOwner: async () => {} },
            flowStore: {
                getFlowRunsForOwner: async () => [],
                getAllActiveRuns: async () => [],
            } as never,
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
                body: JSON.stringify({ title: "Renamed" }),
            });
            expect(patchRes.status).toBe(200);
            expect((await store.getTask(task.id))?.title).toBe("Renamed");

            // 4) Revoking the token mid-request rejects in-flight POST /api/tasks/:taskId/log before write
            const origGetTask = store.getTask.bind(store);
            let revokedDuringRead = false;
            store.getTask = async (id: string) => {
                const res = await origGetTask(id);
                if (id === task.id && !revokedDuringRead) {
                    revokedDuringRead = true;
                    manager.revokeAgentToken("s-task-ro");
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
                        body: JSON.stringify({ type: "info", message: "revoked write" }),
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

        // 7) TaskStore runs assertAuthorized inside the queued mutation
        let authorized = true;
        const firstWrite = store.appendTaskLog("t-reval", "s1", "info", "first");
        const secondWrite = store.appendTaskLog(
            "t-reval",
            "s1",
            "info",
            "second",
            undefined,
            () => {
                if (!authorized) throw new Error("revoked in queue");
            },
        );
        // Revoke while secondWrite is queued behind firstWrite
        authorized = false;
        await firstWrite;
        await expectRejects(secondWrite, "revoked in queue");
        expect((await store.getTaskLog("t-reval")).map((entry) => entry.message)).toEqual([
            "first",
        ]);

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

    test("snapshots and history pages carry previews of finished outputs, and running ones whole", async () => {
        owners.set("s-preview", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-preview",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        const base = { turnId: "t1", createdAt: "2026-12-29T10:00:00.000Z" };
        const command = { ...base, kind: "command_execution", command: "bun test" } as const;
        const medium = "m".repeat(20 * 1024);
        const items: SdkTurnItem[] = [
            { ...command, id: "short", status: "completed", output: "ok" },
            { ...command, id: "medium", status: "completed", output: medium },
            { ...command, id: "huge", status: "failed", output: "h".repeat(200 * 1024) },
            {
                ...base,
                kind: "tool_call",
                toolName: "search",
                id: "tool",
                status: "completed",
                output: medium,
            },
            { ...command, id: "running", status: "running", output: medium },
        ];
        for (const item of items) reg.onEvent({ type: "item.upsert", item });

        const sub = await manager.subscribe("c-preview", "s-preview");
        if (sub.kind !== "snapshot") throw new Error("expected snapshot");
        const page = await manager.getHistoryPage("s-preview", String(items.length));
        for (const sent of [sub.snapshot.items, page.items]) {
            const outputs = sent.map((item) =>
                item.kind === "command_execution" || item.kind === "tool_call"
                    ? [
                          item.id,
                          (item.output ?? "").length <= SDK_OUTPUT_PREVIEW_BYTES,
                          item.outputTruncated,
                          item.outputDeferred,
                      ]
                    : [],
            );
            expect(outputs).toEqual([
                ["short", true, undefined, undefined],
                ["medium", true, true, true],
                ["huge", true, true, undefined],
                ["tool", true, true, true],
                ["running", false, undefined, undefined],
            ]);
        }
        const detail = await manager.getItemDetail("s-preview", "medium", "output");
        expect(detail.chunk).toBe(medium);
    });

    test("a snapshot's items stay within the item window however long the chat is", async () => {
        owners.set("s-window", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-window",
            agentType: "claude",
            handle: new FakeHandle(),
        });
        for (let i = 0; i < 2000; i += 1) {
            reg.onEvent({
                type: "item.upsert",
                item: {
                    id: `cmd-${i}`,
                    turnId: "t1",
                    createdAt: "2026-12-29T10:00:00.000Z",
                    kind: "command_execution",
                    command: "ls",
                    status: "completed",
                    output: "x".repeat(5000),
                },
            });
        }
        const sub = await manager.subscribe("c-window", "s-window");
        if (sub.kind !== "snapshot") throw new Error("expected snapshot");
        expect(sub.snapshot.hasMoreHistory).toBe(true);
        expect(sub.snapshot.items.at(-1)?.id).toBe("cmd-1999");
        expect(Buffer.byteLength(JSON.stringify(sub.snapshot.items))).toBeLessThanOrEqual(
            SDK_ITEM_WINDOW_BYTES + 2,
        );
    });

    test("getItemDetail retrieves full file_search matches even when snapshot budget truncates them", async () => {
        owners.set("s-search-detail", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-search-detail",
            agentType: "opencode",
            handle: new FakeHandle(),
        });
        const matches = Array.from({ length: 180 }, (_, idx) => ({
            path: `src/module-${idx + 1}/file.ts`,
            line: idx + 1,
            preview: `match-${idx + 1}-${"p".repeat(180)}`,
        }));
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "search-180",
                turnId: "turn-1",
                createdAt: "2026-12-12T10:00:00.000Z",
                kind: "file_search",
                query: "match-",
                matches,
                totalMatches: 180,
                status: "completed",
            },
        });
        // Append large assistant messages (~237 KiB combined) so the reconnect snapshot only has
        // ~18 KiB of its item window left for `search-180` (~45 KiB), truncating its match list.
        for (let i = 0; i < 3; i += 1) {
            reg.onEvent({
                type: "item.upsert",
                item: {
                    id: `filler-${i}`,
                    turnId: "turn-1",
                    createdAt: "2026-12-12T10:00:01.000Z",
                    kind: "assistant_message",
                    text: "F".repeat(64 * 1024),
                    streaming: false,
                },
            });
        }
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "filler-tail",
                turnId: "turn-1",
                createdAt: "2026-12-12T10:00:02.000Z",
                kind: "assistant_message",
                text: "F".repeat(45 * 1024),
                streaming: false,
            },
        });
        const sub = await manager.subscribe("c-search-snap", "s-search-detail");
        expect(sub.kind).toBe("snapshot");
        if (sub.kind === "snapshot") {
            const snapSearch = sub.snapshot.items.find((i) => i.id === "search-180");
            expect(snapSearch?.kind).toBe("file_search");
            if (snapSearch?.kind === "file_search") {
                expect(snapSearch.totalMatches).toBe(180);
                expect((snapSearch.matches ?? []).length).toBeLessThan(180);
            }
        }
        let fullOutput = "";
        let offset: number | null = 0;
        while (offset !== null) {
            const detail = await manager.getItemDetail(
                "s-search-detail",
                "search-180",
                "output",
                offset,
                8192,
            );
            fullOutput += detail.chunk;
            offset = detail.nextOffset;
        }
        const lines = fullOutput.split("\n");
        expect(lines).toHaveLength(180);
        expect(lines[0]).toContain("src/module-1/file.ts:1:match-1-");
        expect(lines[179]).toContain("src/module-180/file.ts:180:match-180-");
    });

    test("persists turn.completed(interrupted) on resume publish for turns left running before a crash", async () => {
        owners.set("s-crashed-turn", { taskId: "t1" });
        const crashedLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:00:00.000Z",
            event: {
                type: "turn.started",
                turnId: "turn-crashed",
                startedAt: "2026-12-12T10:00:00.000Z",
            },
        });
        const reg = manager.registerLiveSession({
            sessionId: "s-crashed-turn",
            agentType: "antigravity",
            handle: new FakeHandle(),
            initialRecords: [crashedLine],
            requirePublish: true,
        });
        await queue.drain();
        // Pre-publish must leave durable journal untouched
        expect(await store.readSdkSessionEvents("t1", "s-crashed-turn")).toEqual([]);

        reg.markPublished();
        await queue.drain();
        const persisted = await store.readSdkSessionEvents("t1", "s-crashed-turn");
        expect(persisted).toHaveLength(1);
        const parsed = JSON.parse(persisted[0]) as {
            event?: { type?: string; turnId?: string; status?: string };
        };
        expect(parsed.event?.type).toBe("turn.completed");
        expect(parsed.event?.turnId).toBe("turn-crashed");
        expect(parsed.event?.status).toBe("interrupted");
    });

    test("splits oversized >4 MiB file_search items for persistence and restores full getItemDetail output after resume", async () => {
        owners.set("s-huge-search", { taskId: "t1" });
        const reg = manager.registerLiveSession({
            sessionId: "s-huge-search",
            agentType: "opencode",
            handle: new FakeHandle(),
        });
        // 25,000 structured matches (~5.3 MiB serialized JSON, > 4 MiB single-record cap)
        const hugeMatches = Array.from({ length: 25_000 }, (_, idx) => ({
            path: `src/pkg-${idx % 50}/file-${idx + 1}.ts`,
            line: idx + 1,
            preview: `const hit_${idx + 1} = "${"v".repeat(120)}";`,
        }));
        reg.onEvent({
            type: "item.upsert",
            item: {
                id: "search-25k",
                turnId: "turn-1",
                createdAt: "2026-12-12T10:00:00.000Z",
                kind: "file_search",
                query: "hit_",
                matches: hugeMatches,
                totalMatches: 25_000,
                status: "completed",
            },
        });
        await queue.drain();
        const persistedLines = await store.readSdkSessionEvents("t1", "s-huge-search");
        expect(persistedLines.length).toBeGreaterThanOrEqual(4);
        for (const line of persistedLines) {
            expect(Buffer.byteLength(line, "utf-8")).toBeLessThanOrEqual(4 * 1024 * 1024);
        }

        owners.set("s-huge-search-resumed", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-huge-search-resumed",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: persistedLines,
        });
        let reconstructed = "";
        let offset: number | null = 0;
        while (offset !== null) {
            const detail = await manager.getItemDetail(
                "s-huge-search-resumed",
                "search-25k",
                "output",
                offset,
                128 * 1024,
            );
            reconstructed += detail.chunk;
            offset = detail.nextOffset;
        }
        const lines = reconstructed.split("\n");
        expect(lines).toHaveLength(25_000);
        expect(lines[0]).toContain("file-1.ts:1:const hit_1 =");
        expect(lines[24_999]).toContain("file-25000.ts:25000:const hit_25000 =");
    });

    test("restores bounded match previews for checkpointed search streams and preserves existing matches before append-only deltas", async () => {
        // 1. Streamed `file_search` with 257 matches (>4 KiB) crashes before final upsert ->
        // resumed snapshot displays bounded 200-match preview + totalMatches while getItemDetail
        // serves all checkpointed output.
        owners.set("s-search-crash", { taskId: "t1" });
        const crashReg = manager.registerLiveSession({
            sessionId: "s-search-crash",
            agentType: "opencode",
            handle: new FakeHandle(),
        });
        crashReg.onEvent({
            type: "turn.started",
            turnId: "turn-1",
            startedAt: "2026-12-12T10:00:00.000Z",
        });
        crashReg.onEvent({
            type: "item.upsert",
            item: {
                id: "search-stream",
                turnId: "turn-1",
                createdAt: "2026-12-12T10:00:00.000Z",
                kind: "file_search",
                query: "needle",
                status: "running",
            },
        });
        for (let i = 1; i <= 257; i += 1) {
            crashReg.onEvent({
                type: "item.delta",
                turnId: "turn-1",
                itemId: "search-stream",
                field: "output",
                delta: `src/f-${i}.ts:${i}:match_${i}_${"x".repeat(32)}\n`,
            });
        }
        await queue.drain();
        const crashPersisted = await store.readSdkSessionEvents("t1", "s-search-crash");
        expect(crashPersisted.length).toBeGreaterThanOrEqual(4);

        owners.set("s-search-crash-resumed", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-crash-resumed",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: crashPersisted,
        });
        const crashSub = await manager.subscribe("c-crash-sub", "s-search-crash-resumed");
        expect(crashSub.kind).toBe("snapshot");
        if (crashSub.kind === "snapshot") {
            const restored = crashSub.snapshot.items.find((i) => i.id === "search-stream");
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.matches?.length).toBe(200);
                expect(restored.totalMatches).toBeGreaterThan(200);
                expect(restored.matches?.[0]).toEqual({
                    path: "src/f-1.ts",
                    line: 1,
                    preview: `match_1_${"x".repeat(32)}`,
                });
            }
        }
        const crashDetail = await manager.getItemDetail(
            "s-search-crash-resumed",
            "search-stream",
            "output",
        );
        expect(crashDetail.chunk).toContain("src/f-1.ts:1:match_1_");

        // 2. Append-only delta after an initial `file_search` upsert preserves the upsert's
        // matches in both live and resumed `getItemDetail` and in the resumed snapshot preview.
        owners.set("s-search-prefix", { taskId: "t1" });
        const prefixReg = manager.registerLiveSession({
            sessionId: "s-search-prefix",
            agentType: "opencode",
            handle: new FakeHandle(),
        });
        prefixReg.onEvent({
            type: "turn.started",
            turnId: "turn-2",
            startedAt: "2026-12-12T10:05:00.000Z",
        });
        prefixReg.onEvent({
            type: "item.upsert",
            item: {
                id: "search-prefixed",
                turnId: "turn-2",
                createdAt: "2026-12-12T10:05:00.000Z",
                kind: "file_search",
                query: "hit",
                matches: [{ path: "src/first.ts", line: 10, preview: "first hit" }],
                totalMatches: 1,
                status: "running",
            },
        });
        prefixReg.onEvent({
            type: "item.delta",
            turnId: "turn-2",
            itemId: "search-prefixed",
            field: "output",
            delta: `src/second.ts:20:second hit ${"y".repeat(4200)}\n`,
        });
        const liveDetail = await manager.getItemDetail(
            "s-search-prefix",
            "search-prefixed",
            "output",
        );
        expect(liveDetail.chunk).toContain("src/first.ts:10:first hit");
        expect(liveDetail.chunk).toContain("src/second.ts:20:second hit");

        await queue.drain();
        const prefixPersisted = await store.readSdkSessionEvents("t1", "s-search-prefix");
        owners.set("s-search-prefix-resumed", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-prefix-resumed",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: prefixPersisted,
        });
        const resumedDetail = await manager.getItemDetail(
            "s-search-prefix-resumed",
            "search-prefixed",
            "output",
        );
        expect(resumedDetail.chunk).toContain("src/first.ts:10:first hit");
        expect(resumedDetail.chunk).toContain("src/second.ts:20:second hit");

        const prefixSub = await manager.subscribe("c-prefix-sub", "s-search-prefix-resumed");
        expect(prefixSub.kind).toBe("snapshot");
        if (prefixSub.kind === "snapshot") {
            const restored = prefixSub.snapshot.items.find((i) => i.id === "search-prefixed");
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.totalMatches).toBe(2);
                expect(restored.matches?.map((m) => m.path)).toEqual([
                    "src/first.ts",
                    "src/second.ts",
                ]);
            }
        }

        // 3. Grouped grep continuation lines (`Line N: ...`) streamed after an upsert with the
        // first match for a file inherit the file path on crash-restart snapshot recovery.
        owners.set("s-search-grouped", { taskId: "t1" });
        const groupedReg = manager.registerLiveSession({
            sessionId: "s-search-grouped",
            agentType: "opencode",
            handle: new FakeHandle(),
        });
        groupedReg.onEvent({
            type: "turn.started",
            turnId: "turn-3",
            startedAt: "2026-12-12T10:10:00.000Z",
        });
        groupedReg.onEvent({
            type: "item.upsert",
            item: {
                id: "search-grouped",
                turnId: "turn-3",
                createdAt: "2026-12-12T10:10:00.000Z",
                kind: "file_search",
                query: "token",
                matches: [{ path: "src/grouped.ts", line: 10 }],
                totalMatches: 1,
                status: "running",
            },
        });
        groupedReg.onEvent({
            type: "item.delta",
            turnId: "turn-3",
            itemId: "search-grouped",
            field: "output",
            delta: `  Line 20: second token ${"z".repeat(4200)}\n`,
        });
        await queue.drain();
        const groupedPersisted = await store.readSdkSessionEvents("t1", "s-search-grouped");
        owners.set("s-search-grouped-resumed", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-grouped-resumed",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: groupedPersisted,
        });
        const groupedSub = await manager.subscribe("c-grouped-sub", "s-search-grouped-resumed");
        expect(groupedSub.kind).toBe("snapshot");
        if (groupedSub.kind === "snapshot") {
            const restored = groupedSub.snapshot.items.find((i) => i.id === "search-grouped");
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.totalMatches).toBe(2);
                expect(restored.matches?.map((m) => [m.path, m.line])).toEqual([
                    ["src/grouped.ts", 10],
                    ["src/grouped.ts", 20],
                ]);
                expect(restored.matches?.[0]?.preview).toBeUndefined();
            }
        }

        // 4. Compacted oversized `file_search` metadata checkpoint (omitting `matches` while
        // keeping `totalMatches: 8000`) followed by retained `replaceFileSearchOutput: true`
        // chunks rebuilds a bounded 200-match preview while preserving `totalMatches: 8000`.
        const compactedOutputChunk = Array.from(
            { length: 240 },
            (_, idx) => `src/compacted-${idx + 1}.ts:${idx + 1}:match_${idx + 1}`,
        ).join("\n");
        const compactedRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:15:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-compacted",
                        turnId: "turn-4",
                        createdAt: "2026-12-12T10:15:00.000Z",
                        kind: "file_search",
                        query: "match_",
                        totalMatches: 8000,
                        status: "completed",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:15:00.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-4",
                    itemId: "search-compacted",
                    field: "output",
                    delta: compactedOutputChunk,
                },
                replaceFileSearchOutput: true,
            }),
        ];
        owners.set("s-search-compacted", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-compacted",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: compactedRecords,
        });
        const compactedSub = await manager.subscribe("c-compacted-sub", "s-search-compacted");
        expect(compactedSub.kind).toBe("snapshot");
        if (compactedSub.kind === "snapshot") {
            const restored = compactedSub.snapshot.items.find((i) => i.id === "search-compacted");
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.totalMatches).toBe(8000);
                expect(restored.matches?.length).toBe(200);
                expect(restored.matches?.[0]).toEqual({
                    path: "src/compacted-1.ts",
                    line: 1,
                    preview: "match_1",
                });
            }
        }

        // 5. Transition from oversized `replaceFileSearchOutput: true` chunks to a subsequent
        // appended streaming delta preserves the line break so the two matches never fuse.
        const splitFollowedByAppendRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:20:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-split-then-append",
                        turnId: "turn-5",
                        createdAt: "2026-12-12T10:20:00.000Z",
                        kind: "file_search",
                        query: "hit",
                        matches: [{ path: "src/prev.ts", line: 10, preview: "prev hit" }],
                        totalMatches: 1,
                        status: "running",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:20:00.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-5",
                    itemId: "search-split-then-append",
                    field: "output",
                    delta: "src/prev.ts:10:prev hit",
                },
                replaceFileSearchOutput: true,
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:20:01.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-5",
                    itemId: "search-split-then-append",
                    field: "output",
                    delta: "src/appended.ts:20:appended hit\n",
                },
            }),
        ];
        owners.set("s-search-split-append", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-split-append",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: splitFollowedByAppendRecords,
        });
        const splitAppendDetail = await manager.getItemDetail(
            "s-search-split-append",
            "search-split-then-append",
            "output",
        );
        expect(splitAppendDetail.chunk).toBe(
            "src/prev.ts:10:prev hit\nsrc/appended.ts:20:appended hit\n",
        );
        const splitAppendSub = await manager.subscribe("c-split-append", "s-search-split-append");
        expect(splitAppendSub.kind).toBe("snapshot");
        if (splitAppendSub.kind === "snapshot") {
            const restored = splitAppendSub.snapshot.items.find(
                (i) => i.id === "search-split-then-append",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.totalMatches).toBe(2);
                expect(restored.matches).toEqual([
                    { path: "src/prev.ts", line: 10, preview: "prev hit" },
                    { path: "src/appended.ts", line: 20, preview: "appended hit" },
                ]);
            }
        }

        // 6. Log compaction cutting into the middle of a streamed grouped-grep file section
        // preserves the active file header right before retained `Line N:` deltas so restart
        // recovery restores structured matches instead of an empty search card.
        const rawGroupedLines: string[] = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:30:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-6",
                    startedAt: "2026-12-12T10:30:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:30:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-compacted-group",
                        turnId: "turn-6",
                        createdAt: "2026-12-12T10:30:00.000Z",
                        kind: "file_search",
                        query: "needle",
                        status: "running",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:30:00.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-6",
                    itemId: "search-compacted-group",
                    field: "output",
                    delta: `Found 50 matches\nsrc/large-group.ts:\n  Line 1: first ${"a".repeat(2048)}\n`,
                },
            }),
        ];
        for (let i = 2; i <= 50; i += 1) {
            rawGroupedLines.push(
                JSON.stringify({
                    v: 1,
                    timestamp: "2026-12-12T10:30:01.000Z",
                    event: {
                        type: "item.delta",
                        turnId: "turn-6",
                        itemId: "search-compacted-group",
                        field: "output",
                        delta: `  Line ${i}: hit ${i} ${"b".repeat(2048)}\n`,
                    },
                }),
            );
        }
        const compactedGroupedBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${rawGroupedLines.join("\n")}\n`, "utf-8"),
            32 * 1024,
        );
        const compactedGroupedRecords = compactedGroupedBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-compacted-group", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-compacted-group",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: compactedGroupedRecords,
        });
        const compactedGroupedSub = await manager.subscribe(
            "c-compacted-group",
            "s-search-compacted-group",
        );
        expect(compactedGroupedSub.kind).toBe("snapshot");
        if (compactedGroupedSub.kind === "snapshot") {
            const restored = compactedGroupedSub.snapshot.items.find(
                (i) => i.id === "search-compacted-group",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect((restored.matches ?? []).length).toBeGreaterThan(5);
                expect(restored.totalMatches).toBeGreaterThan(5);
                expect((restored.matches ?? []).every((m) => m.path === "src/large-group.ts")).toBe(
                    true,
                );
            }
        }

        // 7. Log compaction cutting through 4 KiB checkpoints that split grouped-grep `Line N:`
        // rows across deltas carries the partial line across discarded checkpoints and skips the
        // leading orphaned partial fragment so retained `Line N:` matches restore cleanly.
        const splitGroupedLines: string[] = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:35:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-7",
                    startedAt: "2026-12-12T10:35:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:35:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-split-checkpoints",
                        turnId: "turn-7",
                        createdAt: "2026-12-12T10:35:00.000Z",
                        kind: "file_search",
                        query: "needle",
                        status: "running",
                    },
                },
            }),
        ];
        // Build a single stream of 60 long grouped-grep lines (~2.5 KiB each), then slice into
        // exact 4 KiB chunks so almost every checkpoint boundary splits mid-`Line N:` row!
        const fullGroupedStream =
            "Found 60 matches\nsrc/split-group.ts:\n" +
            Array.from(
                { length: 60 },
                (_, idx) => `  Line ${idx + 1}: match_${idx + 1}_${"q".repeat(2500)}\n`,
            ).join("");
        for (let off = 0; off < fullGroupedStream.length; off += 4096) {
            splitGroupedLines.push(
                JSON.stringify({
                    v: 1,
                    timestamp: "2026-12-12T10:35:01.000Z",
                    event: {
                        type: "item.delta",
                        turnId: "turn-7",
                        itemId: "search-split-checkpoints",
                        field: "output",
                        delta: fullGroupedStream.slice(off, off + 4096),
                    },
                }),
            );
        }
        const compactedSplitBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${splitGroupedLines.join("\n")}\n`, "utf-8"),
            40 * 1024,
        );
        const compactedSplitRecords = compactedSplitBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-split-checkpoints", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-split-checkpoints",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: compactedSplitRecords,
        });
        const compactedSplitSub = await manager.subscribe(
            "c-split-checkpoints",
            "s-search-split-checkpoints",
        );
        expect(compactedSplitSub.kind).toBe("snapshot");
        if (compactedSplitSub.kind === "snapshot") {
            const restored = compactedSplitSub.snapshot.items.find(
                (i) => i.id === "search-split-checkpoints",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect((restored.matches ?? []).length).toBeGreaterThan(5);
                expect(restored.totalMatches).toBeGreaterThan(5);
                expect((restored.matches ?? []).every((m) => m.path === "src/split-group.ts")).toBe(
                    true,
                );
            }
        }

        // 8. Compaction boundary falling right inside a filename header (`src/ne` + `w.ts:\n`)
        // reassembles the split header and updates the checkpoint header to `src/new.ts` rather
        // than attributing `src/new.ts` matches to `src/old.ts`.
        const splitHeaderLines: string[] = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:40:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-8",
                    startedAt: "2026-12-12T10:40:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:40:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-split-header",
                        turnId: "turn-8",
                        createdAt: "2026-12-12T10:40:00.000Z",
                        kind: "file_search",
                        query: "hit",
                        status: "running",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:40:00.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-8",
                    itemId: "search-split-header",
                    field: "output",
                    delta: `Found 4 matches\nsrc/old.ts:\n  Line 1: old ${"o".repeat(5000)}\nsrc/ne`,
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:40:01.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-8",
                    itemId: "search-split-header",
                    field: "output",
                    delta: `w.ts:\n  Line 10: new first ${"n".repeat(4000)}\n  Line 20: new second ${"m".repeat(4000)}\n`,
                },
            }),
        ];
        // Keep ~10 KiB so the first delta (ending mid-header `src/ne`) is discarded while the
        // second delta (`w.ts:\n  Line 10...`) is retained.
        const compactedSplitHeaderBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${splitHeaderLines.join("\n")}\n`, "utf-8"),
            10 * 1024,
        );
        const compactedSplitHeaderRecords = compactedSplitHeaderBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-split-header", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-split-header",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: compactedSplitHeaderRecords,
        });
        const splitHeaderSub = await manager.subscribe("c-split-header", "s-search-split-header");
        expect(splitHeaderSub.kind).toBe("snapshot");
        if (splitHeaderSub.kind === "snapshot") {
            const restored = splitHeaderSub.snapshot.items.find(
                (i) => i.id === "search-split-header",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.totalMatches).toBe(2);
                expect(restored.matches?.map((m) => [m.path, m.line])).toEqual([
                    ["src/new.ts", 10],
                    ["src/new.ts", 20],
                ]);
            }
        }

        // 9. Compaction boundary falling inside the VERY FIRST filename header (no prior active
        // group: `Found 2 matches\nsrc/ne` + `w.ts:\n  Line 10...`) still reassembles the split
        // header so matches restore under `src/new.ts` rather than `w.ts`.
        const splitFirstHeaderLines: string[] = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:45:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-9",
                    startedAt: "2026-12-12T10:45:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:45:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-split-first-header",
                        turnId: "turn-9",
                        createdAt: "2026-12-12T10:45:00.000Z",
                        kind: "file_search",
                        query: "hit",
                        status: "running",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:45:00.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-9",
                    itemId: "search-split-first-header",
                    field: "output",
                    delta: `${" ".repeat(5000)}\nFound 2 matches\nsrc/ne`,
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:45:01.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-9",
                    itemId: "search-split-first-header",
                    field: "output",
                    delta: `w.ts:\n  Line 10: first ${"f".repeat(4000)}\n  Line 20: second ${"s".repeat(4000)}\n`,
                },
            }),
        ];
        const compactedFirstHeaderBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${splitFirstHeaderLines.join("\n")}\n`, "utf-8"),
            10 * 1024,
        );
        const compactedFirstHeaderRecords = compactedFirstHeaderBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-split-first-header", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-split-first-header",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: compactedFirstHeaderRecords,
        });
        const firstHeaderSub = await manager.subscribe(
            "c-split-first-header",
            "s-search-split-first-header",
        );
        expect(firstHeaderSub.kind).toBe("snapshot");
        if (firstHeaderSub.kind === "snapshot") {
            const restored = firstHeaderSub.snapshot.items.find(
                (i) => i.id === "search-split-first-header",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.totalMatches).toBe(2);
                expect(restored.matches?.map((m) => [m.path, m.line])).toEqual([
                    ["src/new.ts", 10],
                    ["src/new.ts", 20],
                ]);
            }
        }

        // 10. When pinned `session.config` pushes an already-compact running `file_search` shell
        // upsert out of the retained tail during compaction, its metadata checkpoint is still
        // preserved so surviving output deltas restore as a `file_search` card (not `command_execution`).
        const searchShellLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:50:00.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "search-pushed-by-pinned",
                    turnId: "turn-10",
                    createdAt: "2026-12-12T10:50:00.000Z",
                    kind: "file_search",
                    query: "findme",
                    status: "running",
                },
            },
        });
        const searchDelta1 = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:50:01.000Z",
            event: {
                type: "item.delta",
                turnId: "turn-10",
                itemId: "search-pushed-by-pinned",
                field: "output",
                delta: `src/a.ts:1:findme ${"a".repeat(2000)}\n`,
            },
        });
        const searchDelta2 = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:50:02.000Z",
            event: {
                type: "item.delta",
                turnId: "turn-10",
                itemId: "search-pushed-by-pinned",
                field: "output",
                delta: `src/b.ts:2:findme ${"b".repeat(2000)}\n`,
            },
        });
        const pinnedConfigLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:49:00.000Z",
            event: {
                type: "session.config",
                config: { mode: "plan", permissionMode: "manual", model: "model-x" },
            },
        });
        const fillerLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:49:30.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "old-filler",
                    turnId: "turn-old",
                    createdAt: "2026-12-12T10:49:30.000Z",
                    kind: "assistant_message",
                    text: "x".repeat(4000),
                    streaming: false,
                },
            },
        });
        const pushedTailBudget =
            Buffer.byteLength(searchShellLine, "utf-8") +
            1 +
            Buffer.byteLength(searchDelta1, "utf-8") +
            1 +
            Buffer.byteLength(searchDelta2, "utf-8") +
            1;
        // Exact budget fits `[searchShellLine, searchDelta1, searchDelta2]` initially, so
        // prepending `pinnedConfigLine` forces the tail loop to drop `searchShellLine`!
        const pushedCompactedBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(
                `${[pinnedConfigLine, fillerLine, searchShellLine, searchDelta1, searchDelta2].join("\n")}\n`,
                "utf-8",
            ),
            pushedTailBudget,
        );
        const pushedCompactedRecords = pushedCompactedBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-pushed", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-pushed",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: pushedCompactedRecords,
        });
        const pushedSub = await manager.subscribe("c-pushed", "s-search-pushed");
        expect(pushedSub.kind).toBe("snapshot");
        if (pushedSub.kind === "snapshot") {
            const restored = pushedSub.snapshot.items.find(
                (i) => i.id === "search-pushed-by-pinned",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.query).toBe("findme");
                expect(restored.status).toBe("failed");
                expect(restored.totalMatches).toBeGreaterThanOrEqual(1);
                expect(restored.matches?.some((m) => m.path === "src/b.ts")).toBe(true);
            }
        }

        // 11. Interrupted turns settle running `file_search` (and other running tool) cards to
        // `failed` during hydration while preserving recovered matches and `totalMatches`.
        const interruptedSearchRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:55:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-11",
                    startedAt: "2026-12-12T10:55:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:55:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "search-interrupted",
                        turnId: "turn-11",
                        createdAt: "2026-12-12T10:55:00.000Z",
                        kind: "file_search",
                        query: "FROM",
                        status: "running",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:55:01.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-11",
                    itemId: "search-interrupted",
                    field: "output",
                    delta: "Dockerfile:\n  Line 1: FROM node:22\n  Line 2: RUN bun install\n",
                },
            }),
        ];
        owners.set("s-search-interrupted", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-interrupted",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: interruptedSearchRecords,
        });
        const interruptedSub = await manager.subscribe("c-interrupted", "s-search-interrupted");
        expect(interruptedSub.kind).toBe("snapshot");
        if (interruptedSub.kind === "snapshot") {
            expect(interruptedSub.snapshot.turns[0]?.status).toBe("interrupted");
            const restored = interruptedSub.snapshot.items.find(
                (i) => i.id === "search-interrupted",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.status).toBe("failed");
                expect(restored.totalMatches).toBe(2);
                expect(restored.matches?.map((m) => [m.path, m.line])).toEqual([
                    ["Dockerfile", 1],
                    ["Dockerfile", 2],
                ]);
            }
        }

        // 12. Extensionless grouped-grep headers (`Dockerfile:`) survive compaction splits whether
        // the cut lands (a) mid-`Line N:` after `Dockerfile:\n`, (b) cleanly after `Dockerfile:\n`,
        // or (c) mid-`Dockerfile:` (`Dock` + `erfile:\n`), while non-match `Summary:\n` headers
        // are not emitted spuriously.
        const extlessCases: Array<{
            id: string;
            discardedDelta: string;
            retainedDelta: string;
            expectedMatches: Array<[string, number]>;
        }> = [
            {
                id: "extless-mid-line",
                discardedDelta: `Found 4 matches\nsrc/old.ts:\n  Line 1: old ${"o".repeat(5000)}\nDockerfile:\n  Lin`,
                retainedDelta: `e 1: FROM node ${"f".repeat(4000)}\n  Line 2: RUN bun ${"r".repeat(4000)}\n`,
                expectedMatches: [["Dockerfile", 2]],
            },
            {
                id: "extless-after-header",
                discardedDelta: `Found 4 matches\nsrc/old.ts:\n  Line 1: old ${"o".repeat(5000)}\nDockerfile:\n`,
                retainedDelta: `  Line 1: FROM node ${"f".repeat(4000)}\nsrc/app.ts:\n  Line 5: ok ${"a".repeat(4000)}\n`,
                expectedMatches: [
                    ["Dockerfile", 1],
                    ["src/app.ts", 5],
                ],
            },
            {
                id: "extless-mid-header",
                discardedDelta: `Found 4 matches\nsrc/old.ts:\n  Line 1: old ${"o".repeat(5000)}\nDock`,
                retainedDelta: `erfile:\n  Line 1: FROM node ${"f".repeat(4000)}\n  Line 2: RUN bun ${"r".repeat(4000)}\n`,
                expectedMatches: [
                    ["Dockerfile", 1],
                    ["Dockerfile", 2],
                ],
            },
            {
                id: "extless-non-match-rejected",
                discardedDelta: `Found 4 matches\nSummary: ${"o".repeat(5000)}\nNotes:\n`,
                retainedDelta: `src/app.ts:\n  Line 5: ok ${"a".repeat(4000)}\n`,
                expectedMatches: [["src/app.ts", 5]],
            },
        ];
        for (const tc of extlessCases) {
            const rawCaseLines = [
                JSON.stringify({
                    v: 1,
                    timestamp: "2026-12-12T11:00:00.000Z",
                    event: {
                        type: "turn.started",
                        turnId: `turn-${tc.id}`,
                        startedAt: "2026-12-12T11:00:00.000Z",
                    },
                }),
                JSON.stringify({
                    v: 1,
                    timestamp: "2026-12-12T11:00:00.000Z",
                    event: {
                        type: "item.upsert",
                        item: {
                            id: `search-${tc.id}`,
                            turnId: `turn-${tc.id}`,
                            createdAt: "2026-12-12T11:00:00.000Z",
                            kind: "file_search",
                            query: "FROM",
                            status: "running",
                        },
                    },
                }),
                JSON.stringify({
                    v: 1,
                    timestamp: "2026-12-12T11:00:00.000Z",
                    event: {
                        type: "item.delta",
                        turnId: `turn-${tc.id}`,
                        itemId: `search-${tc.id}`,
                        field: "output",
                        delta: tc.discardedDelta,
                    },
                }),
                JSON.stringify({
                    v: 1,
                    timestamp: "2026-12-12T11:00:01.000Z",
                    event: {
                        type: "item.delta",
                        turnId: `turn-${tc.id}`,
                        itemId: `search-${tc.id}`,
                        field: "output",
                        delta: tc.retainedDelta,
                    },
                }),
            ];
            const budget = Buffer.byteLength(rawCaseLines[3], "utf-8") + 3500;
            const compacted = TaskStore.compactSdkLogBuffer(
                Buffer.from(`${rawCaseLines.join("\n")}\n`, "utf-8"),
                budget,
            );
            expect(compacted.byteLength).toBeLessThanOrEqual(budget);
            const records = compacted
                .toString("utf-8")
                .split("\n")
                .filter((l) => l.length > 0);
            if (tc.id === "extless-non-match-rejected") {
                expect(records.some((r) => r.includes('"Notes:\\n"'))).toBe(false);
            }
            const sid = `s-${tc.id}`;
            owners.set(sid, { taskId: "t1" });
            manager.registerLiveSession({
                sessionId: sid,
                agentType: "opencode",
                handle: new FakeHandle(),
                initialRecords: records,
            });
            const sub = await manager.subscribe(`c-${tc.id}`, sid);
            expect(sub.kind).toBe("snapshot");
            if (sub.kind === "snapshot") {
                const restored = sub.snapshot.items.find((i) => i.id === `search-${tc.id}`);
                expect(restored?.kind).toBe("file_search");
                if (restored?.kind === "file_search") {
                    expect(restored.status).toBe("failed");
                    expect(restored.matches?.map((m) => [m.path, m.line])).toEqual(
                        tc.expectedMatches,
                    );
                }
            }
        }

        // 13. When a streamed grep starts as a generic `tool_call` (already checkpointed from the
        // discarded prefix because an early delta survived initially) and finishes as an oversized
        // `file_search` upsert whose replacement output deltas survive after the tail loop drops
        // the `file_search` upsert, compaction MUST replace the stale `tool_call` checkpoint with
        // the latest `file_search` metadata checkpoint so structured matches still hydrate.
        const staleToolCallUpsert = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:10:00.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "search-upgrade-kind",
                    turnId: "turn-13",
                    createdAt: "2026-12-12T11:10:00.000Z",
                    kind: "tool_call",
                    toolName: "Grep",
                    status: "running",
                    output: "",
                },
            },
        });
        const upgradeConfigLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:09:59.000Z",
            event: {
                type: "session.config",
                config: { mode: "default", permissionMode: "manual", model: "model-upgrade" },
            },
        });
        const upgradeFillerLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:10:01.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "upgrade-filler",
                    turnId: "turn-old-13",
                    createdAt: "2026-12-12T11:10:01.000Z",
                    kind: "assistant_message",
                    text: "f".repeat(4000),
                    streaming: false,
                },
            },
        });
        const earlyToolDelta = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:10:02.000Z",
            event: {
                type: "item.delta",
                turnId: "turn-13",
                itemId: "search-upgrade-kind",
                field: "output",
                delta: "preliminary\n",
            },
        });
        const finalSearchUpsert = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:10:03.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "search-upgrade-kind",
                    turnId: "turn-13",
                    createdAt: "2026-12-12T11:10:00.000Z",
                    kind: "file_search",
                    query: "needle",
                    totalMatches: 50,
                    status: "completed",
                },
            },
        });
        const replaceChunk1 = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:10:03.000Z",
            replaceFileSearchOutput: true,
            event: {
                type: "item.delta",
                turnId: "turn-13",
                itemId: "search-upgrade-kind",
                field: "output",
                delta: `src/one.ts:10:needle ${"a".repeat(2000)}\n`,
            },
        });
        const replaceChunk2 = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:10:03.000Z",
            replaceFileSearchOutput: true,
            event: {
                type: "item.delta",
                turnId: "turn-13",
                itemId: "search-upgrade-kind",
                field: "output",
                delta: `src/two.ts:20:needle ${"b".repeat(2000)}\n`,
            },
        });
        // Budget fits `[earlyToolDelta, finalSearchUpsert, replaceChunk1, replaceChunk2]` initially
        // (so `search-upgrade-kind` is marked orphaned and gets the stale `tool_call` checkpoint),
        // then prepending `upgradeConfigLine` + the checkpoint pushes `earlyToolDelta` AND
        // `finalSearchUpsert` out of the tail while `replaceChunk1` + `replaceChunk2` survive.
        const upgradeBudget =
            Buffer.byteLength(earlyToolDelta, "utf-8") +
            1 +
            Buffer.byteLength(finalSearchUpsert, "utf-8") +
            1 +
            Buffer.byteLength(replaceChunk1, "utf-8") +
            1 +
            Buffer.byteLength(replaceChunk2, "utf-8") +
            1 +
            100;
        const upgradedBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(
                `${[
                    upgradeConfigLine,
                    staleToolCallUpsert,
                    upgradeFillerLine,
                    earlyToolDelta,
                    finalSearchUpsert,
                    replaceChunk1,
                    replaceChunk2,
                ].join("\n")}\n`,
                "utf-8",
            ),
            upgradeBudget,
        );
        expect(upgradedBuf.byteLength).toBeLessThanOrEqual(upgradeBudget);
        const upgradedRecords = upgradedBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-upgrade-kind", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-upgrade-kind",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: upgradedRecords,
        });
        const upgradedSub = await manager.subscribe("c-upgrade-kind", "s-search-upgrade-kind");
        expect(upgradedSub.kind).toBe("snapshot");
        if (upgradedSub.kind === "snapshot") {
            const restored = upgradedSub.snapshot.items.find((i) => i.id === "search-upgrade-kind");
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.query).toBe("needle");
                expect(restored.status).toBe("completed");
                expect(restored.totalMatches).toBe(50);
                expect(restored.matches?.map((m) => [m.path, m.line])).toEqual([
                    ["src/one.ts", 10],
                    ["src/two.ts", 20],
                ]);
            }
        }

        // 14. When compaction trims a grouped grep header delta while the tail still fills the
        // byte budget and the next trimmed line belongs to a different item, the grouped grep
        // header MUST still be emitted once trimming finishes so surviving `Line N:` rows hydrate.
        const deferredConfigLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:20:00.000Z",
            event: {
                type: "session.config",
                config: { mode: "default", permissionMode: "manual", model: "model-deferred" },
            },
        });
        const deferredFillerLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:20:00.500Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "deferred-filler",
                    turnId: "turn-old-14",
                    createdAt: "2026-12-12T11:20:00.500Z",
                    kind: "assistant_message",
                    text: "z".repeat(4000),
                    streaming: false,
                },
            },
        });
        const deferredSearchShell = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:20:01.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "search-deferred-header",
                    turnId: "turn-14",
                    createdAt: "2026-12-12T11:20:01.000Z",
                    kind: "file_search",
                    query: "token",
                    status: "running",
                },
            },
        });
        const deferredHeaderDelta = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:20:02.000Z",
            event: {
                type: "item.delta",
                turnId: "turn-14",
                itemId: "search-deferred-header",
                field: "output",
                delta: "src/deferred.ts:\n",
            },
        });
        const otherItemInterleaved = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:20:02.500Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "other-item-14",
                    turnId: "turn-14",
                    createdAt: "2026-12-12T11:20:02.500Z",
                    kind: "assistant_message",
                    text: "m".repeat(1200),
                    streaming: false,
                },
            },
        });
        const deferredLinesDelta = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T11:20:03.000Z",
            event: {
                type: "item.delta",
                turnId: "turn-14",
                itemId: "search-deferred-header",
                field: "output",
                delta: `  Line 42: token ${"t".repeat(1500)}\n  Line 43: token ${"u".repeat(1500)}\n`,
            },
        });
        const deferredBudget =
            Buffer.byteLength(deferredSearchShell, "utf-8") +
            1 +
            Buffer.byteLength(deferredHeaderDelta, "utf-8") +
            1 +
            Buffer.byteLength(otherItemInterleaved, "utf-8") +
            1 +
            Buffer.byteLength(deferredLinesDelta, "utf-8") +
            1;
        const deferredBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(
                `${[
                    deferredConfigLine,
                    deferredFillerLine,
                    deferredSearchShell,
                    deferredHeaderDelta,
                    otherItemInterleaved,
                    deferredLinesDelta,
                ].join("\n")}\n`,
                "utf-8",
            ),
            deferredBudget,
        );
        expect(deferredBuf.byteLength).toBeLessThanOrEqual(deferredBudget);
        const deferredRecords = deferredBuf
            .toString("utf-8")
            .split("\n")
            .filter((l) => l.length > 0);
        owners.set("s-search-deferred-header", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-search-deferred-header",
            agentType: "opencode",
            handle: new FakeHandle(),
            initialRecords: deferredRecords,
        });
        const deferredSub = await manager.subscribe(
            "c-deferred-header",
            "s-search-deferred-header",
        );
        expect(deferredSub.kind).toBe("snapshot");
        if (deferredSub.kind === "snapshot") {
            const restored = deferredSub.snapshot.items.find(
                (i) => i.id === "search-deferred-header",
            );
            expect(restored?.kind).toBe("file_search");
            if (restored?.kind === "file_search") {
                expect(restored.matches?.map((m) => [m.path, m.line])).toEqual([
                    ["src/deferred.ts", 42],
                    ["src/deferred.ts", 43],
                ]);
            }
        }

        // 15. An unresolved Claude background command whose parent turn already completed MUST
        // stay `running` on restore until Claude reconciles its actual outcome via task_notification.
        const claudeBgRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T11:30:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-15",
                    startedAt: "2026-12-12T11:30:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T11:30:01.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "bg-cmd-15",
                        turnId: "turn-15",
                        createdAt: "2026-12-12T11:30:01.000Z",
                        kind: "command_execution",
                        command: "bun test --watch",
                        status: "running",
                        output: "starting...",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T11:30:02.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-15",
                    status: "completed",
                    finishedAt: "2026-12-12T11:30:02.000Z",
                },
            }),
        ];
        owners.set("s-claude-bg-restore", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-claude-bg-restore",
            agentType: "claude",
            handle: new FakeHandle(),
            initialRecords: claudeBgRecords,
        });
        const claudeBgSub = await manager.subscribe("c-claude-bg", "s-claude-bg-restore");
        expect(claudeBgSub.kind).toBe("snapshot");
        if (claudeBgSub.kind === "snapshot") {
            expect(claudeBgSub.snapshot.turns[0]?.status).toBe("completed");
            const cmd = claudeBgSub.snapshot.items.find((i) => i.id === "bg-cmd-15");
            expect(cmd?.kind).toBe("command_execution");
            if (cmd?.kind === "command_execution") {
                expect(cmd.status).toBe("running");
            }
        }

        // 16. Stopping while Kimi is awaiting an `ExitPlanMode` decision settles the abandoned
        // `proposed_plan` card to `rejected` on resume (since its pending request is cleared and
        // cannot be answered) while preserving the plan markdown.
        const kimiPlanCrashRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T11:35:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-16",
                    startedAt: "2026-12-12T11:35:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T11:35:01.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-16:plan:tc-exit-plan",
                        turnId: "turn-16",
                        createdAt: "2026-12-12T11:35:01.000Z",
                        kind: "proposed_plan",
                        markdown: "# Rollout Plan\n1. Ship safely",
                        streaming: false,
                        status: "proposed",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T11:35:01.500Z",
                event: {
                    type: "request.opened",
                    request: {
                        requestId: "req-plan-16",
                        sessionId: "s-kimi-plan-crash",
                        turnId: "turn-16",
                        kind: "user_input",
                        createdAt: "2026-12-12T11:35:01.500Z",
                        questions: [
                            {
                                id: "decision",
                                question: "Approve plan?",
                                options: [
                                    { label: "Approve", value: "approve" },
                                    { label: "Reject", value: "reject" },
                                ],
                            },
                        ],
                    },
                },
            }),
        ];
        owners.set("s-kimi-plan-crash", { taskId: "t1" });
        manager.registerLiveSession({
            sessionId: "s-kimi-plan-crash",
            agentType: "kimi",
            handle: new FakeHandle(),
            initialRecords: kimiPlanCrashRecords,
        });
        const kimiPlanSub = await manager.subscribe("c-kimi-plan", "s-kimi-plan-crash");
        expect(kimiPlanSub.kind).toBe("snapshot");
        if (kimiPlanSub.kind === "snapshot") {
            expect(kimiPlanSub.snapshot.turns[0]?.status).toBe("interrupted");
            expect(kimiPlanSub.snapshot.pendingRequests).toHaveLength(0);
            const plan = kimiPlanSub.snapshot.items.find(
                (i) => i.id === "turn-16:plan:tc-exit-plan",
            );
            expect(plan?.kind).toBe("proposed_plan");
            if (plan?.kind === "proposed_plan") {
                expect(plan.status).toBe("rejected");
                expect(plan.markdown).toBe("# Rollout Plan\n1. Ship safely");
            }
        }
    });

    test("getGlobalSessionStatuses returns published live session statuses scoped by principal and skips closing sessions", async () => {
        owners.set("s-pub-work", { taskId: "t1" });
        owners.set("s-pub-master", { master: true });
        owners.set("s-unpub", { taskId: "t1" });

        let releaseClose = () => {};
        const workHandle = new FakeHandle();
        workHandle.close = () =>
            new Promise<void>((resolve) => {
                releaseClose = resolve;
            });
        const regWork = manager.registerLiveSession({
            sessionId: "s-pub-work",
            agentType: "claude",
            handle: workHandle,
        });
        regWork.onEvent({
            type: "turn.started",
            turnId: "turn-w1",
            startedAt: "2026-12-13T00:00:00.000Z",
        });

        const regMaster = manager.registerLiveSession({
            sessionId: "s-pub-master",
            agentType: "codex",
            handle: new FakeHandle(),
        });
        regMaster.onEvent({
            type: "session.status",
            status: "attention",
        });

        manager.registerLiveSession({
            sessionId: "s-unpub",
            agentType: "claude",
            handle: new FakeHandle(),
            requirePublish: true,
        });

        expect(manager.getGlobalSessionStatuses("local")).toEqual({
            "s-pub-work": "working",
            "s-pub-master": "attention",
        });
        expect(manager.getGlobalSessionStatuses("mobile")).toEqual({
            "s-pub-work": "working",
            "s-pub-master": "attention",
        });

        // Once stopSession marks session.closed = true, getGlobalSessionStatuses omits it even while draining.
        const stopPromise = manager.stopSession("s-pub-work");
        expect(manager.getGlobalSessionStatuses("local")).toEqual({
            "s-pub-master": "attention",
        });
        expect(manager.getGlobalSessionStatuses("mobile")).toEqual({
            "s-pub-master": "attention",
        });

        releaseClose();
        await stopPromise;
    });
    describe("agent commands", () => {
        const COMPACT: SdkCommand = {
            name: "compact",
            description: "Free up context",
            kind: "command",
        };
        const MOBILE: ClientContext = {
            clientId: "m1",
            principal: "mobile",
            mobileSessionId: "mob-1",
        };

        function startSession(handle: SdkDriverHandle) {
            owners.set("s-cmd", { taskId: "t1" });
            return manager.registerLiveSession({
                sessionId: "s-cmd",
                agentType: "claude",
                handle,
            });
        }

        /** A handle whose answer waits for `release()`; `asked` resolves once it was called. */
        function heldBackHandle() {
            const handle = new FakeSdkHandle();
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            const asked = new Promise<void>((resolve) => {
                handle.listCommands = async () => {
                    resolve();
                    await gate;
                    return [COMPACT];
                };
            });
            return { handle, asked, release };
        }

        test("a live session returns what its agent offers", async () => {
            const handle = new FakeSdkHandle();
            handle.commands = [COMPACT];
            startSession(handle);
            expect(await manager.listCommands("s-cmd")).toEqual({ commands: [COMPACT] });
            expect(await manager.listCommands("s-cmd", MOBILE)).toEqual({ commands: [COMPACT] });
        });

        test("an agent that can't list commands returns none", async () => {
            startSession(new FakeHandle());
            expect(await manager.listCommands("s-cmd")).toEqual({ commands: [] });
        });

        test("a session that is not live is not found", async () => {
            await expectRejects(manager.listCommands("s-cmd"), "SDK session not found");
        });

        test("an answer that arrives after the session closed is dropped", async () => {
            const { handle, asked, release } = heldBackHandle();
            startSession(handle);
            const rejected = expectRejects(manager.listCommands("s-cmd"), "SDK session not found");
            await asked;
            await manager.stopSession("s-cmd");
            release();
            await rejected;
        });

        test("a session that is still closing is not found", async () => {
            const { handle, asked, release } = heldBackHandle();
            let releaseClose!: () => void;
            handle.closeGate = new Promise<void>((resolve) => (releaseClose = resolve));
            startSession(handle);
            const rejected = expectRejects(manager.listCommands("s-cmd"), "SDK session not found");
            await asked;
            const stopping = manager.stopSession("s-cmd");
            release();
            await rejected;
            await expectRejects(manager.listCommands("s-cmd"), "SDK session not found");
            releaseClose();
            await stopping;
        });

        test("an answer from a replaced generation is dropped", async () => {
            const { handle, asked, release } = heldBackHandle();
            startSession(handle);
            const rejected = expectRejects(manager.listCommands("s-cmd"), "SDK session not found");
            await asked;
            startSession(new FakeSdkHandle());
            release();
            await rejected;
        });

        test("a phone can't list the commands of a session without an owner", async () => {
            const handle = new FakeSdkHandle();
            let calls = 0;
            handle.listCommands = async () => {
                calls += 1;
                return [COMPACT];
            };
            startSession(handle);
            owners.delete("s-cmd");
            await expectRejects(
                manager.listCommands("s-cmd", MOBILE),
                "Session is not accessible from mobile",
            );
            expect(calls).toBe(0);
        });

        test("a phone gets nothing when the owner goes meanwhile", async () => {
            const { handle, asked, release } = heldBackHandle();
            startSession(handle);
            const rejected = expectRejects(
                manager.listCommands("s-cmd", MOBILE),
                "Session is not accessible from mobile",
            );
            await asked;
            owners.delete("s-cmd");
            release();
            await rejected;
        });
    });

    describe("prompt images", () => {
        function startImageSession(sessionId: string, imageInput: boolean) {
            owners.set(sessionId, { taskId: "t1" });
            const handle = new FakeHandle();
            if (imageInput) handle.imageInput = true;
            manager.registerLiveSession({ sessionId, agentType: "claude", handle });
            return handle;
        }

        test("claims the attachments, then dispatches the text with the images", async () => {
            const handle = startImageSession("s-img", true);
            await manager.sendPrompt("s-img", "look", undefined, { attachments: ["pending-a"] });
            expect(claimCalls).toEqual([{ sessionId: "s-img", ids: ["pending-a"] }]);
            expect(handle.prompts).toEqual(["look"]);
            expect(handle.promptImages).toEqual([
                [
                    {
                        id: "pending-a",
                        name: "pending-a.png",
                        mimeType: "image/png",
                        sizeBytes: 10,
                        file: "/media/pending-a.png",
                    },
                ],
            ]);
        });

        test("an image-only prompt is accepted", async () => {
            const handle = startImageSession("s-img", true);
            await manager.sendPrompt("s-img", "", undefined, { attachments: ["pending-a"] });
            expect(handle.prompts).toEqual([""]);
            expect(handle.promptImages[0]?.map((image) => image.id)).toEqual(["pending-a"]);
        });

        test("an empty prompt without attachments is rejected", async () => {
            const handle = startImageSession("s-img", true);
            await expectRejects(manager.sendPrompt("s-img", ""), "empty");
            await expectRejects(
                manager.sendPrompt("s-img", "  ", undefined, { attachments: [] }),
                "empty",
            );
            expect(handle.prompts).toEqual([]);
        });

        test("a prompt without attachments passes no images", async () => {
            const handle = startImageSession("s-img", false);
            await manager.sendPrompt("s-img", "plain");
            expect(handle.promptImages).toEqual([undefined]);
            expect(claimCalls).toEqual([]);
        });

        test("an agent without image input refuses attachments before claiming", async () => {
            const handle = startImageSession("s-noimg", false);
            await expectRejects(
                manager.sendPrompt("s-noimg", "look", undefined, { attachments: ["pending-a"] }),
                "This agent can't take images",
            );
            expect(claimCalls).toEqual([]);
            expect(handle.prompts).toEqual([]);
        });

        test("a failed claim dispatches nothing", async () => {
            const handle = startImageSession("s-img", true);
            claimImpl = async () => {
                throw new Error("Attachment not found");
            };
            await expectRejects(
                manager.sendPrompt("s-img", "look", undefined, { attachments: ["pending-x"] }),
                "Attachment not found",
            );
            expect(handle.prompts).toEqual([]);
        });

        test("a session restarted during the claim dispatches nothing", async () => {
            const handle = startImageSession("s-img", true);
            claimImpl = async (sessionId, ids) => {
                manager.registerLiveSession({
                    sessionId,
                    agentType: "claude",
                    handle: new FakeHandle(),
                });
                return ids.map((id) => ({
                    id,
                    name: "a.png",
                    mimeType: "image/png",
                    sizeBytes: 1,
                    file: "/a.png",
                }));
            };
            await expectRejects(
                manager.sendPrompt("s-img", "look", undefined, { attachments: ["pending-a"] }),
                "restarted",
            );
            expect(handle.prompts).toEqual([]);
        });

        test("the live snapshot says whether the agent takes images", async () => {
            startImageSession("s-img", true);
            startImageSession("s-noimg", false);
            const withImages = await manager.subscribe("c1", "s-img");
            const without = await manager.subscribe("c1", "s-noimg");
            if (withImages.kind !== "snapshot" || without.kind !== "snapshot") {
                throw new Error("expected snapshots");
            }
            expect(withImages.snapshot.imageInput).toBe(true);
            expect("imageInput" in without.snapshot).toBe(false);
        });

        test("uploadGeneration is null when the agent can't take images", async () => {
            startImageSession("s-img", true);
            startImageSession("s-noimg", false);
            expect(await manager.uploadGeneration("s-img", { kind: "local" })).toBe(
                manager.liveGeneration("s-img"),
            );
            expect(manager.liveGeneration("s-img")).not.toBeNull();
            expect(await manager.uploadGeneration("s-noimg", { kind: "local" })).toBeNull();
        });
    });
});
