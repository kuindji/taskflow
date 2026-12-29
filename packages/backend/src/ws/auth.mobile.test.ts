import { afterEach, describe, expect, test } from "bun:test";
import { createBranchService } from "../services/branch-service";
import { expectRejects } from "../../tests/expect-rejects";
import { NO_CONVERSATIONS } from "../../tests/fake-sdk";
import { createFakeTerminals } from "../../tests/fake-terminals";
import { themeColors } from "../../tests/theme-colors";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import {
    backendBanner,
    MSG,
    type ChatDraft,
    type ChatDraftListResponse,
    type ChatDraftSaveResponse,
    WS_CLOSE_SERVICE_RESTART,
    WS_CLOSE_UNAUTHORIZED,
    type ClosedChatListResponse,
    type ClosedChatRestoreResponse,
    type MasterSessionsListResponse,
    type Project,
    type SdkPendingRequestsListResponse,
    type SessionCreateResponse,
    type SessionRef,
    type SessionStatusEvent,
    type TerminalGridEvent,
    type MediaUrlCreateResponse,
    type Task,
    type WsEvent,
    type WsResponse,
} from "@taskflow/shared";
import { config } from "../config";
import { TaskStore } from "../services/task-store";
import { SettingsStore } from "../services/settings-store";
import { TrayStateTracker } from "../services/tray-state-tracker";
import { KeyedQueue } from "../services/keyed-queue";
import { createSessionLifecycle } from "../services/session-lifecycle";
import { SdkSessionManager } from "../services/sdk/sdk-session-manager";
import type {
    SdkDriverCallbacks,
    SdkDriverHandle,
    SdkDriverStartContext,
    SdkSessionDriver,
} from "../services/sdk/types";
import { MobileAuthService } from "../services/mobile-auth";
import { createPushKeyStore } from "../services/push/push-key-store";
import { createMediaAccess, mediaSessionHooks } from "../services/media/media-access";
import { createMediaStore } from "../services/media/media-store";
import { createPayloadSigner } from "../services/media/payload-signer";
import {
    TailscaleServeService,
    type TailscaleAuthority,
    type TailscaleProvisionalAuthority,
} from "../services/tailscale-serve";
import { createClosedChatStore, type ClosedChatStore } from "../services/closed-chat-store";
import { registerClosedChatHandlers } from "../handlers/closed-chat";
import { createPtyViewers, type TerminalViewers } from "../services/terminal-viewers";
import { registerSessionHandlers } from "../handlers/session";
import { chatDraftPublisher, registerChatDraftHandlers } from "../handlers/chat-draft";
import { createChatDraftService } from "../services/chat-draft-service";
import type { ChatDraftService } from "../services/chat-draft-service";
import { registerTaskHandlers } from "../handlers/task";
import { registerProjectHandlers } from "../handlers/project";
import { registerMobileHandlers } from "../handlers/mobile";
import { registerApiRoutes } from "../api/routes";
import { ApiRouter } from "../api/router";
import { Router } from "./router";
import { createServer } from "./server";
import {
    cdpKey,
    checkRequest,
    offersUnansweredToken,
    parseUiOrigins,
    type AuthContext,
} from "./auth";
import { createMobileBroadcastFilter, createMobileWsGuard } from "./mobile-policy";
import type { PtyManager } from "../services/pty-manager";
import type { GitService } from "../services/git-service";
import type { FlowStore } from "../services/flow-store";
import type { FlowRunner } from "../services/flow-runner";
import type { SchedulerService } from "../services/scheduler-service";
import type { NotificationStore } from "../services/notification-store";
import type { BrowserTabService } from "../services/browser-tab-service";
import type { CdpGateway } from "../services/cdp/cdp-gateway";
import type { ScheduleStore } from "../services/schedule-store";
import type { RemoteAgentService } from "../services/remote-agent-service";

const BunWebSocket = WebSocket as typeof WebSocket & {
    new (url: string, options?: string | string[] | Bun.WebSocketOptions): WebSocket;
};

const MASTER_TOKEN = "M".repeat(43);
const MAGIC_DNS = "mac.tail9999.ts.net";
const IDENTITY = { instanceId: config.instanceId, backendUid: "uid-mobile-test-0123456789abcdef" };

class FakePtyManager {
    private sessions = new Map<
        string,
        { onData: (data: string, sequence: number) => void; onExit: (code: number) => void }
    >();
    private sequence = 0;
    /** Output a spawned session prints right away, before the lifecycle publishes its owner. */
    outputOnSpawn: string | null = null;
    spawn(opts: {
        id: string;
        onData: (data: string, sequence: number) => void;
        onExit: (code: number) => void;
    }): string {
        this.sessions.set(opts.id, opts);
        if (this.outputOnSpawn !== null) {
            const data = this.outputOnSpawn;
            queueMicrotask(() => this.emit(opts.id, data));
        }
        return opts.id;
    }
    emit(id: string, data: string): void {
        this.sequence += 1;
        this.sessions.get(id)?.onData(data, this.sequence);
    }
    write(): void {}
    resize(): void {}
    getGrid(): null {
        return null;
    }
    getGridEvent(): null {
        return null;
    }
    has(id: string): boolean {
        return this.sessions.has(id);
    }
    list(): string[] {
        return [...this.sessions.keys()];
    }
    isExiting(): boolean {
        return false;
    }
    close(id: string): void {
        const s = this.sessions.get(id);
        this.sessions.delete(id);
        s?.onExit(0);
    }
    closeAll(): void {
        for (const id of [...this.sessions.keys()]) this.close(id);
    }
    async getSnapshot() {
        return {
            snapshot: null,
            lastSequence: 0,
            cursorHidden: false,
            kittyStack: [],
            mouseEncoding: "x10" as const,
        };
    }
}

class FakeSdkHandle implements SdkDriverHandle {
    prompts: string[] = [];
    closed = false;
    closeGate: Promise<void> | null = null;
    async sendPrompt(text: string): Promise<void> {
        this.prompts.push(text);
    }
    async interrupt(): Promise<void> {}
    async respondRequest(): Promise<void> {}
    async setConfig(): Promise<void> {}
    async close(): Promise<void> {
        if (this.closeGate) await this.closeGate;
        this.closed = true;
    }
}

class FakeSdkDriver implements SdkSessionDriver {
    readonly supportedAgents = ["claude", "codex", "opencode", "kimi", "antigravity"] as const;
    instances: Array<{
        ctx: SdkDriverStartContext;
        callbacks: SdkDriverCallbacks;
        handle: FakeSdkHandle;
    }> = [];
    beforeStart:
        ((ctx: SdkDriverStartContext, callbacks: SdkDriverCallbacks) => Promise<void>) | null =
        null;
    configureHandle: ((handle: FakeSdkHandle) => void) | null = null;

    async start(
        ctx: SdkDriverStartContext,
        callbacks: SdkDriverCallbacks,
    ): Promise<SdkDriverHandle> {
        if (this.beforeStart) await this.beforeStart(ctx, callbacks);
        const handle = new FakeSdkHandle();
        this.configureHandle?.(handle);
        this.instances.push({ ctx, callbacks, handle });
        return handle;
    }

    last() {
        const inst = this.instances.at(-1);
        if (!inst) throw new Error("No fake SDK driver instance");
        return inst;
    }
}

function deferred<T = undefined>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function deferredSignal() {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

interface TestHarness {
    tempDir: string;
    projectPath: string;
    projectId: string;
    port: number;
    store: TaskStore;
    closedChats: ClosedChatStore;
    mobileAuth: MobileAuthService;
    sdkManager: SdkSessionManager;
    lifecycle: ReturnType<typeof createSessionLifecycle>;
    chatDrafts: ChatDraftService;
    ptyManager: FakePtyManager;
    driver: FakeSdkDriver;
    router: Router;
    server: ReturnType<typeof createServer>;
    auth: AuthContext;
    setActiveAuthority: (next: TailscaleAuthority | null) => void;
    getActiveAuthority: () => TailscaleAuthority | null;
    setProvisionalAuthority: (next: TailscaleProvisionalAuthority | null) => void;
    setNow: (nextNow: number) => void;
    pairDevice: (deviceName?: string) => Promise<{ token: string; mobileSessionId: string }>;
    openMobileWs: (
        token: string,
        origin?: string,
        host?: string,
    ) => Promise<{
        ws: WebSocket;
        events: WsEvent[];
        request: <T = unknown>(type: string, payload?: unknown) => Promise<T>;
        closed: Promise<{ code: number; reason: string }>;
    }>;
    openLocalWs: () => Promise<{
        ws: WebSocket;
        events: WsEvent[];
        request: <T = unknown>(type: string, payload?: unknown) => Promise<T>;
    }>;
    cleanup: () => Promise<void>;
}

async function createHarness(opts?: {
    servePort?: number;
    activityTimeoutMs?: number;
    devMobileLoopbackEnabled?: boolean;
    /** Used for terminals instead of the fake one. */
    ptyManager?: PtyManager;
    systemShellPath?: string;
}): Promise<TestHarness> {
    const tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-mobile-e2e-")));
    const projectPath = join(tempDir, "project");
    await mkdir(projectPath, { recursive: true });

    const store = new TaskStore({
        projectsFile: join(tempDir, "projects.json"),
        tasksDir: join(tempDir, "tasks"),
        archiveDir: join(tempDir, "archive"),
        sessionLogsDir: join(tempDir, "session-logs"),
        taskLogsDir: join(tempDir, "task-logs"),
        masterSessionsFile: join(tempDir, "master.json"),
    });
    await store.init();
    const project = await store.addProject({
        name: "Demo",
        path: projectPath,
        defaultInitCommand: "bun install",
    });

    const closedChats = createClosedChatStore({
        root: join(tempDir, "closed-chats"),
        instanceId: config.instanceId,
        taskStore: store,
    });
    await closedChats.init();

    const settingsStore = new SettingsStore(join(tempDir, "settings.json"));
    const ptyManager = new FakePtyManager();
    const usedPtyManager = opts?.ptyManager ?? (ptyManager as unknown as PtyManager);
    const tray = new TrayStateTracker({ activityTimeoutMs: opts?.activityTimeoutMs ?? 20 });
    const queue = new KeyedQueue();
    const driver = new FakeSdkDriver();

    const servePort = opts?.servePort ?? 443;
    let activeAuthority: TailscaleAuthority | null = {
        magicDnsName: MAGIC_DNS,
        servePort,
        authority: servePort === 443 ? MAGIC_DNS : `${MAGIC_DNS}:${servePort}`,
        origin: servePort === 443 ? `https://${MAGIC_DNS}` : `https://${MAGIC_DNS}:${servePort}`,
    };
    let provisionalAuthority: TailscaleProvisionalAuthority | null = null;
    let currentNow = Date.now();
    const devMobileLoopbackEnabled = opts?.devMobileLoopbackEnabled ?? false;

    const router = new Router();
    const apiRouter = new ApiRouter();

    const refs: {
        server?: ReturnType<typeof createServer>;
        sdkManager?: SdkSessionManager;
        lifecycle?: ReturnType<typeof createSessionLifecycle>;
        mobileAuth?: MobileAuthService;
        terminalViewers?: TerminalViewers;
    } = {};

    const isMobileEnabled = () => activeAuthority !== null || devMobileLoopbackEnabled;

    const mobileAuth = new MobileAuthService({
        sessionsFile: join(tempDir, "mobile-sessions.json"),
        now: () => currentNow,
        onRevokeDevice: (id) => {
            refs.sdkManager?.revokeAgentTokensForMobileSession(id);
            refs.server?.disconnectByMobileSession(id);
        },
        onRevokeAll: () => {
            refs.sdkManager?.revokeAllMobileAgentTokens();
            refs.server?.disconnectAllMobileSessions("revoked");
        },
    });
    await mobileAuth.init();
    refs.mobileAuth = mobileAuth;

    const auth: AuthContext = {
        token: MASTER_TOKEN,
        allowedOrigins: parseUiOrigins("http://localhost:5173"),
        verifyAgentToken: (t) => refs.sdkManager?.verifyAgentToken(t) ?? null,
        tailscale: {
            getActiveAuthority: () => activeAuthority,
            getProvisionalProbeAuthority: () => provisionalAuthority,
        },
        verifyMobileToken: (t) => mobileAuth.verifyBearerToken(t),
        devMobileLoopbackEnabled,
    };

    const server = createServer(router, 0, apiRouter, undefined, auth, IDENTITY, {
        shouldBroadcastToMobile: createMobileBroadcastFilter(
            (sessionId) => Boolean(refs.lifecycle?.isSessionVisibleToMobileBroadcast(sessionId)),
            (clientId, sessionId) => Boolean(refs.terminalViewers?.isAttached(clientId, sessionId)),
        ),
        isMobileSessionDispatchAllowed: (mobileSessionId) =>
            mobileAuth.isSessionActive(mobileSessionId),
        isMobileAccessAvailable: isMobileEnabled,
    });
    refs.server = server;
    const terminalViewers = createPtyViewers(usedPtyManager, server.broadcast);
    refs.terminalViewers = terminalViewers;
    server.onDisconnect((clientId) => terminalViewers.disconnect(clientId));

    let boundPort = 0;
    const lifecycle = createSessionLifecycle({
        apiToken: MASTER_TOKEN,
        ptyManager: usedPtyManager,
        terminalViewers,
        taskStore: store,
        closedChats,
        nativeConversationExists: async () => null,
        nativeSessionDiscovery: NO_CONVERSATIONS,
        settingsStore,
        broadcast: server.broadcast,
        getPort: () => boundPort,
        detectedEditors: [],
        trayStateTracker: tray,
        sessionQueue: queue,
        isMobileSessionActive: (id) => mobileAuth.isSessionActive(id),
    });
    refs.lifecycle = lifecycle;

    const sdkManager = new SdkSessionManager({
        taskStore: store,
        trayStateTracker: tray,
        broadcast: server.broadcast,
        sendToClient: server.sendToClient,
        sessionQueue: queue,
        getLiveOrStartingOwner: (id) => lifecycle.getLiveOrStartingOwner(id),
        isMobileSessionActive: (id) => mobileAuth.isSessionActive(id),
        isSessionMobileEligible: (id) => lifecycle.isSessionMobileEligible(id),
        loadTranscript: (id, ctx, build) => lifecycle.loadSdkTranscript(id, ctx, build),
        drivers: [driver],
        coalesceWindowMs: 5,
    });
    refs.sdkManager = sdkManager;
    lifecycle.setSdkSessionManager(sdkManager);
    server.onDisconnect((clientId) => sdkManager.releaseClient(clientId));

    router.setPrincipalGuard(
        createMobileWsGuard({
            taskStore: store,
            isMobileEnabled,
            isMobileSessionActive: (id) => mobileAuth.touchSession(id),
            isSessionMobileEligible: (id) => lifecycle.isSessionMobileEligible(id),
            isTerminalMobileEligible: (id) => lifecycle.isTerminalMobileEligible(id),
            noteActivity: (clientId) => terminalViewers.noteActivity(clientId),
        }),
    );

    const mediaStore = createMediaStore(join(tempDir, "data"), "test");
    await mediaStore.init();
    const mediaAccess = createMediaAccess({
        signer: createPayloadSigner("auth-mobile-media-key"),
        store: mediaStore,
        now: () => currentNow,
        forbiddenRoots: [join(tempDir, "data")],
        ...mediaSessionHooks({
            lifecycle,
            isMobileSessionActive: (mobileSessionId) => mobileAuth.isSessionActive(mobileSessionId),
            isMobileEnabled,
        }),
        toolOutputImage: async () => null,
        attachment: async () => null,
    });

    const browserTabService = {
        closeForOwner: async () => {},
        list: () => [],
        open: async () => ({ id: "t1", url: "https://example.com", title: "" }),
        close: async () => {},
        setHostUrl: () => {},
    } as unknown as BrowserTabService;
    const fakeGit = {
        getBranch: async () => "main",
        removeWorktree: async () => {},
        deleteBranch: async () => {},
    } as unknown as GitService;

    registerClosedChatHandlers({
        router,
        closedChats,
        sessionLifecycle: lifecycle,
        terminalViewers,
    });
    const chatDrafts = createChatDraftService({
        dir: join(tempDir, "chat-drafts"),
        chatState: (id) => lifecycle.chatDraftState(id),
        publish: chatDraftPublisher({
            broadcast: server.broadcast,
            isSessionMobileEligible: (id) => lifecycle.isSessionMobileEligible(id),
        }),
    });
    await chatDrafts.init();
    registerChatDraftHandlers({ router, chatDrafts, sessionLifecycle: lifecycle });
    registerSessionHandlers({
        chatDrafts,
        router,
        ptyManager: usedPtyManager,
        terminalViewers,
        taskStore: store,
        sessionLifecycle: lifecycle,
        sdkSessionManager: sdkManager,
        systemShellPath: opts?.systemShellPath ?? null,
        mediaAccess,
    });
    registerTaskHandlers({
        branches: createBranchService({ taskStore: store }),
        router,
        store,
        browserTabService,
        gitService: fakeGit,
        broadcast: server.broadcast,
        closeSession: (id) => usedPtyManager.close(id),
        withTaskCascadeRemoval: (id, work, o) => lifecycle.withTaskCascadeRemoval(id, work, o),
    });
    registerProjectHandlers(
        router,
        store,
        fakeGit,
        browserTabService,
        (id) => usedPtyManager.close(id),
        undefined,
        server.broadcast,
        (id, work) => lifecycle.withProjectRemoval(id, work),
    );
    const tailscaleStub = new TailscaleServeService({
        ownershipFile: join(tempDir, "ts-own.json"),
        identity: IDENTITY,
        getLocalPort: () => boundPort,
    });
    registerMobileHandlers({
        router,
        tailscaleServe: tailscaleStub,
        mobileAuth,
        connectedMobileSessionIds: () => server.connectedMobileSessionIds(),
        pushKeys: createPushKeyStore({ account: "test", platform: "linux" }),
        apnsClient: { keyChanged: () => {} },
        pushNotifier: { sendTest: () => Promise.resolve({ results: [] }) },
        getLocalPort: () => boundPort,
        devMobileLoopbackEnabled,
    });

    registerApiRoutes({
        branches: createBranchService({ taskStore: store }),
        apiRouter,
        taskStore: store,
        ptyManager: usedPtyManager,
        broadcast: server.broadcast,
        settingsStore,
        flowStore: {} as FlowStore,
        flowRunner: {} as FlowRunner,
        gitService: fakeGit,
        agents: [{ type: "claude", available: true, path: "/usr/bin/claude", version: "2.1.0" }],
        sessionLifecycle: lifecycle,
        schedulerService: {} as SchedulerService,
        trayStateTracker: tray,
        notificationStore: {} as NotificationStore,
        browserTabService,
        cdpGateway: {} as CdpGateway,
        cdpKeyFor: (tabId) => cdpKey(MASTER_TOKEN, tabId),
        scheduleStore: {} as ScheduleStore,
        shells: [],
        systemShellPath: null,
        runtimes: [],
        editors: [],
        generateScheduleName: async () => "sched",
        remoteAgentService: {} as RemoteAgentService,
        mobileAuth,
        connectedMobileSessionIds: () => server.connectedMobileSessionIds(),
        mediaAccess,
    });

    const started = await server.start();
    boundPort = started.port;

    const openSockets: WebSocket[] = [];
    let corrSeq = 1;

    function wrapWs(ws: WebSocket) {
        openSockets.push(ws);
        const events: WsEvent[] = [];
        const pending = new Map<
            string,
            { resolve: (v: unknown) => void; reject: (e: Error) => void }
        >();
        const closedD = deferred<{ code: number; reason: string }>();

        ws.onmessage = (ev: MessageEvent) => {
            const data = JSON.parse(String(ev.data)) as WsResponse & WsEvent;
            if (data.correlationId) {
                const entry = pending.get(data.correlationId);
                if (entry) {
                    pending.delete(data.correlationId);
                    if (data.error) entry.reject(new Error(data.error));
                    else entry.resolve(data.payload);
                    return;
                }
            }
            if (data.type) {
                events.push(data);
            }
        };
        ws.onclose = (ev: CloseEvent) => {
            closedD.resolve({ code: ev.code, reason: ev.reason });
            for (const entry of pending.values()) {
                entry.reject(new Error(`Socket closed (${ev.code})`));
            }
            pending.clear();
        };

        return {
            ws,
            events,
            closed: closedD.promise,
            request<T = unknown>(type: string, payload: unknown = {}): Promise<T> {
                const correlationId = `req-${corrSeq++}`;
                return new Promise<T>((resolve, reject) => {
                    pending.set(correlationId, {
                        resolve: resolve as (v: unknown) => void,
                        reject,
                    });
                    ws.send(JSON.stringify({ type, payload, correlationId }));
                });
            },
        };
    }

    async function pairDevice(deviceName = "Owner iPhone") {
        const pair = mobileAuth.createPairingCode(
            activeAuthority?.origin ?? `http://127.0.0.1:${boundPort}`,
        );
        const host = activeAuthority?.authority ?? `127.0.0.1:${boundPort}`;
        const origin = activeAuthority?.origin ?? `http://127.0.0.1:${boundPort}`;
        const res = await fetch(`http://127.0.0.1:${boundPort}/api/mobile/pair/exchange`, {
            method: "POST",
            headers: {
                Host: host,
                Origin: origin,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ code: pair.code, deviceName }),
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("set-cookie")).toBeNull();
        const body = (await res.json()) as {
            ok: boolean;
            token: string;
            device: { id: string };
        };
        expect(body.ok).toBe(true);
        return { token: body.token, mobileSessionId: body.device.id };
    }

    async function openMobileWs(token: string, origin?: string, host?: string) {
        const useHost = host ?? activeAuthority?.authority ?? `127.0.0.1:${boundPort}`;
        const useOrigin = origin ?? activeAuthority?.origin ?? `http://127.0.0.1:${boundPort}`;
        const ws = await new Promise<WebSocket>((resolve, reject) => {
            const socket = new BunWebSocket(`ws://127.0.0.1:${boundPort}/`, {
                protocols: ["taskflow", `taskflow.mobile.${token}`],
                headers: {
                    Host: useHost,
                    Origin: useOrigin,
                },
            });
            socket.onopen = () => resolve(socket);
            socket.onerror = () => reject(new Error("mobile ws open failed"));
        });
        expect(ws.protocol).toBe("taskflow");
        return wrapWs(ws);
    }

    async function openLocalWs() {
        const ws = await new Promise<WebSocket>((resolve, reject) => {
            const socket = new BunWebSocket(`ws://127.0.0.1:${boundPort}/`, {
                headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
            });
            socket.onopen = () => resolve(socket);
            socket.onerror = () => reject(new Error("local ws open failed"));
        });
        return wrapWs(ws);
    }

    return {
        tempDir,
        projectPath,
        projectId: project.id,
        port: boundPort,
        store,
        closedChats,
        mobileAuth,
        sdkManager,
        lifecycle,
        chatDrafts,
        ptyManager,
        driver,
        router,
        server,
        auth,
        setActiveAuthority: (next) => {
            activeAuthority = next;
        },
        getActiveAuthority: () => activeAuthority,
        setProvisionalAuthority: (next) => {
            provisionalAuthority = next;
        },
        setNow: (nextNow) => {
            currentNow = nextNow;
        },
        pairDevice,
        openMobileWs,
        openLocalWs,
        cleanup: async () => {
            for (const ws of openSockets) {
                try {
                    ws.close();
                } catch {
                    // ignore
                }
            }
            await sdkManager.stopAllSessions(1000);
            started.stop();
            await mobileAuth.flush();
            await rm(tempDir, { recursive: true, force: true });
        },
    };
}

async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("condition not met in time");
        await Bun.sleep(5);
    }
}

describe("Mobile auth, authority checks, and principal allowlists", () => {
    let h: TestHarness | null = null;
    const originalHost = process.env.TASKFLOW_HOST;

    afterEach(async () => {
        if (originalHost === undefined) delete process.env.TASKFLOW_HOST;
        else process.env.TASKFLOW_HOST = originalHost;
        if (h) {
            await h.cleanup();
            h = null;
        }
    });

    test("exact host:port match vs wrong port 403, IPv6 [::1] loopback, provisional probe GET / only, Origin file:///null rejection, subprotocol without taskflow rejected", async () => {
        h = await createHarness({ servePort: 8443 });
        const { token } = await h.pairDevice("iPhone");

        // Exact host:port on 8443 succeeds for GET /mobile/ and /api/mobile/auth/status
        const okMobile = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/status`, {
            headers: {
                Host: `${MAGIC_DNS}:8443`,
                Origin: `https://${MAGIC_DNS}:8443`,
                Authorization: `Bearer ${token}`,
            },
        });
        expect(okMobile.status).toBe(200);

        // Wrong port (443 or omitted) gets 403 Forbidden
        for (const badHost of [MAGIC_DNS, `${MAGIC_DNS}:443`, `${MAGIC_DNS}:9443`]) {
            const res = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/status`, {
                headers: {
                    Host: badHost,
                    Authorization: `Bearer ${token}`,
                },
            });
            expect(res.status).toBe(403);
        }

        // Origin file:// and null rejected for mobile auth on BOTH tailnet AND loopback
        for (const badOrigin of [
            "file://",
            "null",
            `https://${MAGIC_DNS}`,
            "https://evil.example",
        ]) {
            const onTailnet = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/status`, {
                headers: {
                    Host: `${MAGIC_DNS}:8443`,
                    Origin: badOrigin,
                    Authorization: `Bearer ${token}`,
                },
            });
            expect(onTailnet.status).toBe(403);

            const onLoopback = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/status`, {
                headers: {
                    Host: `127.0.0.1:${h.port}`,
                    Origin: badOrigin,
                    Authorization: `Bearer ${token}`,
                },
            });
            expect(onLoopback.status).toBe(403);
        }

        // IPv6 [::1] loopback Host check passes for identity probe and local auth
        const ipv6Probe = checkRequest(
            new Request(`http://[::1]:${h.port}/`, { headers: { Host: `[::1]:${h.port}` } }),
            new URL(`http://[::1]:${h.port}/`),
            h.auth,
        );
        expect(ipv6Probe).toEqual({ ok: true, kind: "identity-probe" });

        // Mobile subprotocol without `taskflow` rejected by offersUnansweredToken and returns 401
        const badProtoReq = new Request(`http://127.0.0.1:${h.port}/`, {
            headers: {
                Host: `${MAGIC_DNS}:8443`,
                Upgrade: "websocket",
                "Sec-WebSocket-Protocol": `taskflow.mobile.${token}`,
            },
        });
        expect(offersUnansweredToken(badProtoReq)).toBe(true);
        const badProtoRes = await fetch(`http://127.0.0.1:${h.port}/`, {
            headers: {
                Host: `${MAGIC_DNS}:8443`,
                Upgrade: "websocket",
                "Sec-WebSocket-Protocol": `taskflow.mobile.${token}`,
            },
        });
        expect(badProtoRes.status).toBe(401);

        // Provisional probe admits ONLY non-upgrade GET / on exact host:port
        h.setActiveAuthority(null);
        h.setProvisionalAuthority({
            magicDnsName: MAGIC_DNS,
            servePort: 8443,
            authority: `${MAGIC_DNS}:8443`,
        });

        const probeRoot = await fetch(`http://127.0.0.1:${h.port}/`, {
            headers: { Host: `${MAGIC_DNS}:8443` },
        });
        expect(probeRoot.status).toBe(200);
        expect(await probeRoot.text()).toBe(backendBanner(IDENTITY));

        const probeMobile = await fetch(`http://127.0.0.1:${h.port}/mobile/`, {
            headers: { Host: `${MAGIC_DNS}:8443` },
        });
        expect(probeMobile.status).toBe(403);

        const probeWrongPort = await fetch(`http://127.0.0.1:${h.port}/`, {
            headers: { Host: MAGIC_DNS },
        });
        expect(probeWrongPort.status).toBe(403);

        const probeUpgrade = checkRequest(
            new Request(`http://127.0.0.1:${h.port}/`, {
                headers: { Host: `${MAGIC_DNS}:8443`, Upgrade: "websocket" },
            }),
            new URL(`http://127.0.0.1:${h.port}/`),
            h.auth,
        );
        expect(probeUpgrade).toEqual({ ok: false, reason: "host" });
    });

    test("mobile HTTP allowlist blocks /cdp/*, /api/browser/tabs, /api/file/raw, /api/settings, /api/sessions, /api/system/*; allows auth status & logout", async () => {
        h = await createHarness({ servePort: 443 });
        const { token, mobileSessionId } = await h.pairDevice("iPhone");
        const headers = {
            Host: MAGIC_DNS,
            Origin: `https://${MAGIC_DNS}`,
            Authorization: `Bearer ${token}`,
        };

        const blocked: Array<[string, string]> = [
            ["GET", `/cdp/tab-1/${cdpKey(MASTER_TOKEN, "tab-1")}/json/version`],
            ["GET", "/api/browser/tabs"],
            ["POST", "/api/browser/tabs"],
            ["GET", "/api/file/raw?path=/etc/passwd"],
            ["GET", "/api/settings"],
            ["PATCH", "/api/settings"],
            ["POST", "/api/sessions"],
            ["POST", "/api/system/shutdown"],
            ["GET", "/api/projects"],
            ["GET", "/api/tasks"],
        ];

        for (const [method, path] of blocked) {
            const res = await fetch(`http://127.0.0.1:${h.port}${path}`, {
                method,
                headers,
                ...(method === "POST" || method === "PATCH"
                    ? { body: JSON.stringify({ url: "https://example.com" }) }
                    : {}),
            });
            expect(res.status).toBe(403);
        }

        // Raw-file ?token=<mobileToken> is rejected (401/403, never 200)
        const rawQueryRes = await fetch(
            `http://127.0.0.1:${h.port}/api/file/raw?path=/etc/hosts&token=${encodeURIComponent(token)}`,
            { headers: { Host: MAGIC_DNS } },
        );
        expect([401, 403]).toContain(rawQueryRes.status);

        // Allowed: GET /api/mobile/auth/status & POST /api/mobile/auth/logout
        const statusRes = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/status`, {
            headers,
        });
        expect(statusRes.status).toBe(200);
        const statusBody = (await statusRes.json()) as {
            authenticated: boolean;
            device: { id: string };
        };
        expect(statusBody.authenticated).toBe(true);
        expect(statusBody.device.id).toBe(mobileSessionId);

        const logoutRes = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/logout`, {
            method: "POST",
            headers,
        });
        expect(logoutRes.status).toBe(200);
        expect(h.mobileAuth.isSessionActive(mobileSessionId)).toBe(false);

        // Subsequent status check returns 401
        const afterLogout = await fetch(`http://127.0.0.1:${h.port}/api/mobile/auth/status`, {
            headers,
        });
        expect(afterLogout.status).toBe(401);
        const answerAfterLogout = await fetch(
            `http://127.0.0.1:${h.port}/api/mobile/requests/answer`,
            { method: "POST", headers, body: "{}" },
        );
        expect(answerAfterLogout.status).toBe(401);

        // Non-object JSON bodies on unauthenticated pair/exchange return 400 (never 500)
        for (const badBody of ["null", "42", '"hello"', "[1,2]"]) {
            const badRes = await fetch(`http://127.0.0.1:${h.port}/api/mobile/pair/exchange`, {
                method: "POST",
                headers: {
                    Host: MAGIC_DNS,
                    Origin: `https://${MAGIC_DNS}`,
                    "Content-Type": "application/json",
                },
                body: badBody,
            });
            expect(badRes.status).toBe(400);
        }
    });

    test("devMobileLoopbackEnabled isolates http://localhost:5174 to mobile only, and disables pair/exchange when both Tailscale and dev loopback are inactive", async () => {
        h = await createHarness({ servePort: 443, devMobileLoopbackEnabled: true });
        h.setActiveAuthority(null);

        // Under TASKFLOW_DEV=1 loopback: http://localhost:5174 reaches the pair exchange (400 is
        // the handler rejecting the body, not the auth layer)...
        const devMobileRes = await fetch(`http://127.0.0.1:${h.port}/api/mobile/pair/exchange`, {
            method: "POST",
            headers: {
                Host: `127.0.0.1:${h.port}`,
                Origin: "http://localhost:5174",
                "Content-Type": "application/json",
            },
            body: "null",
        });
        expect(devMobileRes.status).toBe(400);

        // ...but rejected (403) for local master desktop API token!
        const devLocalRes = await fetch(`http://127.0.0.1:${h.port}/api/settings`, {
            headers: {
                Host: `127.0.0.1:${h.port}`,
                Origin: "http://localhost:5174",
                Authorization: `Bearer ${MASTER_TOKEN}`,
            },
        });
        expect(devLocalRes.status).toBe(403);

        await h.cleanup();

        // When BOTH Tailscale and devMobileLoopbackEnabled are inactive, pair/exchange is denied!
        h = await createHarness({ servePort: 443, devMobileLoopbackEnabled: false });
        h.setActiveAuthority(null);
        const disabledExchange = await fetch(
            `http://127.0.0.1:${h.port}/api/mobile/pair/exchange`,
            {
                method: "POST",
                headers: {
                    Host: `127.0.0.1:${h.port}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ code: "abc" }),
            },
        );
        expect(disabledExchange.status).toBe(401);
    });

    test("the PWA is gone: GET /mobile/ needs a credential on the Tailscale host", async () => {
        h = await createHarness({ servePort: 443 });
        const req = new Request(`http://127.0.0.1:${h.port}/mobile/`, {
            headers: { Host: MAGIC_DNS },
        });
        expect(checkRequest(req, new URL(req.url), h.auth)).toEqual({
            ok: false,
            reason: "credential",
        });
        const res = await fetch(`http://127.0.0.1:${h.port}/mobile/`, {
            headers: { Host: MAGIC_DNS },
        });
        expect(res.status).toBe(401);

        // The pair exchange stays public.
        const exchange = new Request(`http://127.0.0.1:${h.port}/api/mobile/pair/exchange`, {
            method: "POST",
            headers: { Host: MAGIC_DNS, Origin: `https://${MAGIC_DNS}` },
        });
        expect(checkRequest(exchange, new URL(exchange.url), h.auth)).toEqual({
            ok: true,
            kind: "mobile-public",
        });
    });

    test("mobile WS allowlist enforces TASK_CREATE, TASK_DISABLE_FAILED_WORKTREE, SESSION_CREATE, and rejects admin RPCs and chat RPCs on terminals", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);

        // TASK_CREATE rejects caller-supplied initCommand
        await expectRejects(
            mobile.request(MSG.TASK_CREATE, {
                projectId: h.projectId,
                title: "Bad",
                description: "desc",
                worktree: true,
                initCommand: "rm -rf /",
            }),
            /initCommand/i,
        );

        // TASK_CREATE without initCommand succeeds and derives project.defaultInitCommand
        const createdTask = await mobile.request<Task>(MSG.TASK_CREATE, {
            projectId: h.projectId,
            title: "Good",
            description: "desc",
            worktree: true,
        });
        expect(createdTask.initCommand).toBe("bun install");

        // TASK_DISABLE_FAILED_WORKTREE: rejected on pending, ready, and fully disabled;
        // accepted on Failed root AND on Disabled root with Failed active/archived subtask!
        // 1. Pending (createdTask has worktree.enabled=true, path=null, no setupError)
        await expectRejects(
            mobile.request(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: createdTask.id }),
            /failed worktree/i,
        );

        // 2. Ready
        const readyTask = await h.store.createTask({
            projectId: h.projectId,
            title: "Ready",
            description: "d",
            worktree: { enabled: true, path: h.projectPath, branch: "feat/x", pr: null },
        });
        await expectRejects(
            mobile.request(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: readyTask.id }),
            /failed worktree/i,
        );

        // 3. Fully disabled
        const disabledTask = await h.store.createTask({
            projectId: h.projectId,
            title: "Disabled",
            description: "d",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        await expectRejects(
            mobile.request(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: disabledTask.id }),
            /failed worktree/i,
        );

        // 4. Failed root -> accepted
        const failedRoot = await h.store.createTask({
            projectId: h.projectId,
            title: "Failed Root",
            description: "d",
            worktree: {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "init exited 1",
            },
        });
        const recoveredRoot = await mobile.request<Task>(MSG.TASK_DISABLE_FAILED_WORKTREE, {
            taskId: failedRoot.id,
        });
        expect(recoveredRoot.worktree.enabled).toBe(false);
        expect(recoveredRoot.worktree.setupError).toBeUndefined();

        // 5. Partial retry: root already Disabled, archived subtask still Failed -> accepted!
        const partialRoot = await h.store.createTask({
            projectId: h.projectId,
            title: "Partial Root",
            description: "d",
            worktree: { enabled: false, path: null, branch: null, pr: null },
        });
        const failedArchivedChild = await h.store.createTask({
            projectId: h.projectId,
            parentId: partialRoot.id,
            title: "Stale Child",
            description: "d",
            worktree: {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "partial write",
            },
        });
        await h.store.archiveTask(failedArchivedChild.id);
        await mobile.request(MSG.TASK_DISABLE_FAILED_WORKTREE, { taskId: partialRoot.id });
        const archivedAfter = await h.store.getArchived(failedArchivedChild.id);
        expect(archivedAfter?.worktree.enabled).toBe(false);
        expect(archivedAfter?.worktree.setupError).toBeUndefined();

        // SESSION_CREATE rejects cwd, shell, editorId, filePath, line, more or less than one owner, an editor, an unknown mode or agent, and SDK mode for Pi
        const activeTask = await h.store.createTask({
            projectId: h.projectId,
            title: "Active",
            description: "d",
        });
        const badSessionCreates: Array<Record<string, unknown>> = [
            { taskId: activeTask.id, type: "claude", mode: "sdk", cwd: "/tmp" },
            { taskId: activeTask.id, type: "claude", mode: "sdk", shell: "/bin/sh" },
            { taskId: activeTask.id, type: "claude", mode: "sdk", editorId: "nvim" },
            { taskId: activeTask.id, type: "claude", mode: "sdk", filePath: "/etc/passwd" },
            { taskId: activeTask.id, type: "claude", mode: "sdk", line: 10 },
            { taskId: activeTask.id, type: "claude", mode: "cli", cwd: "/tmp" },
            { taskId: activeTask.id, type: "shell", shell: "/bin/sh" },
            { taskId: activeTask.id, type: "shell", mode: "sdk" },
            { type: "shell" },
            { taskId: activeTask.id, type: "claude" },
            { taskId: activeTask.id, type: "claude", mode: "other" },
            { taskId: activeTask.id, type: "editor", mode: "cli" },
            { taskId: activeTask.id, type: "other", mode: "cli" },
            { master: true, type: "claude", mode: "sdk", cwd: "/tmp" },
            { master: true, type: "shell", shell: "/bin/sh" },
            { master: true, type: "editor", mode: "cli" },
            { master: true, taskId: activeTask.id, type: "claude", mode: "sdk" },
            { master: true, projectId: h.projectId, type: "claude", mode: "cli" },
            { master: "yes", type: "claude", mode: "sdk" },
            { master: false, type: "claude", mode: "sdk" },
            { taskId: activeTask.id, type: "pi", mode: "sdk" },
        ];
        for (const payload of badSessionCreates) {
            await expectRejects(mobile.request(MSG.SESSION_CREATE, payload));
        }

        // Denied desktop admin / pairing RPCs
        for (const deniedType of [
            MSG.SETTINGS_UPDATE,
            MSG.MOBILE_STATUS,
            MSG.MOBILE_PAIR_CREATE,
            MSG.MOBILE_DEVICES_LIST,
            MSG.MOBILE_DEVICE_REVOKE,
            MSG.MOBILE_DEVICES_REVOKE_ALL,
            MSG.PUSH_KEY_STATUS,
            MSG.PUSH_KEY_SET,
            MSG.PUSH_KEY_REMOVE,
            MSG.PUSH_TEST,
            MSG.BROWSER_TABS_LIST,
            MSG.DEV_SERVER_LIST,
            MSG.TASK_DELETE,
            MSG.TASK_ARCHIVE,
            MSG.PROJECT_ADD,
            MSG.TERMINAL_RESIZE,
        ]) {
            await expectRejects(mobile.request(deniedType, {}), /not permitted/i);
        }

        // SDK messages are not for CLI sessions, wherever they are
        const local = await h.openLocalWs();
        const masterCli = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            master: true,
            type: "claude",
            mode: "cli",
        });
        const cliSession = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: activeTask.id,
            type: "claude",
            mode: "cli",
        });
        for (const sessionId of [masterCli.sessionId, cliSession.sessionId]) {
            for (const type of [MSG.SDK_SESSION_SUBSCRIBE, MSG.SDK_SESSION_TRANSCRIPT]) {
                await expectRejects(
                    mobile.request(type, { sessionId }),
                    /not accessible from mobile/i,
                );
            }
        }
    });

    test("a paired phone can preview text only in the chat workspace, without editor access", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const { sessionId } = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            projectId: h.projectId,
            type: "claude",
            mode: "sdk",
        });
        const preview = (path: string) =>
            mobile.request(MSG.SDK_SESSION_FILE_PREVIEW, { sessionId, path });
        const path = join(h.projectPath, "main.ts");
        await writeFile(path, "const x = 1;\n");
        expect(await preview("main.ts")).toEqual({ content: "const x = 1;\n" });
        expect(await preview(path)).toEqual({ content: "const x = 1;\n" });
        await writeFile(join(h.projectPath, "blob"), "a\0b");
        expect(await preview("blob")).toEqual({ state: "binary" });
        await writeFile(join(h.projectPath, "large"), Buffer.alloc(512 * 1024 + 1));
        expect(await preview("large")).toEqual({ state: "tooLarge" });
        const other = join(h.tempDir, "other");
        await mkdir(other);
        await h.store.addProject({ name: "Other", path: other });
        await writeFile(join(other, "file.txt"), "another project");
        await symlink(join(other, "file.txt"), join(h.projectPath, "link.txt"));
        for (const outside of ["../other/file.txt", "link.txt", "missing.ts", "."]) {
            await expectRejects(preview(outside), /File unavailable/);
        }
        await expectRejects(mobile.request(MSG.SDK_SESSION_FILE_PREVIEW, { path }), /sessionId/);
        await expectRejects(mobile.request(MSG.FILE_READ, { path }), /not permitted/);
        await expectRejects(mobile.request(MSG.FILE_WRITE, { path, content: "" }), /not permitted/);
    });

    test("MEDIA_URL_CREATE is session-scoped for mobile: eligible SDK sessions mint and the URL loads on the Tailnet host", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "Media",
            description: "d",
        });
        const imagePath = join(h.tempDir, "shot.gif");
        await writeFile(imagePath, "GIF89a\x01\x00\x01\x00");
        const resource = { kind: "file", path: imagePath };

        const masterSdk = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            master: true,
            type: "claude",
            mode: "sdk",
        });
        const cliSession = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "cli",
        });
        await expectRejects(
            mobile.request(MSG.MEDIA_URL_CREATE, { sessionId: cliSession.sessionId, resource }),
            /not accessible from mobile/i,
        );
        await expectRejects(mobile.request(MSG.MEDIA_URL_CREATE, { resource }), /sessionId/);

        const sdk = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        });
        for (const { sessionId } of [sdk, masterSdk]) {
            const minted = await mobile.request<MediaUrlCreateResponse>(MSG.MEDIA_URL_CREATE, {
                sessionId,
                resource,
            });
            const res = await fetch(`http://127.0.0.1:${h.port}${minted.url}`, {
                headers: { Host: MAGIC_DNS },
            });
            expect(res.status).toBe(200);
            expect(res.headers.get("cache-control")).toBe("private, no-store");
            expect(await res.text()).toStartWith("GIF89a");
        }
    });

    test("moving an open SDK session to master keeps it open on the phone, and back", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "Move",
            description: "d",
        });
        const { sessionId } = await mobile.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        });
        const { callbacks } = h.driver.last();
        const createdAt = new Date().toISOString();
        await mobile.request(MSG.SDK_SESSION_SUBSCRIBE, { sessionId });
        callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: createdAt });
        callbacks.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-1",
                sessionId,
                turnId: "t1",
                kind: "approval",
                requestKind: "command",
                title: "Run cmd",
                createdAt,
                options: ["allow_once", "deny"],
            },
        });

        // A rename already waiting in the session's queue lands after the move.
        const release = deferredSignal();
        const blocker = h.lifecycle.sessionQueue.run(sessionId, () => release.promise);
        const move = h.lifecycle.moveSession(sessionId, { master: true });
        const rename = mobile.request(MSG.SESSION_RENAME, { sessionId, label: "Renamed" });
        await Bun.sleep(10);
        release.resolve();
        await Promise.all([blocker, move, rename]);
        expect(h.store.getMasterSessions().find((ref) => ref.id === sessionId)?.label).toBe(
            "Renamed",
        );

        const said = (text: string) =>
            mobile.events.some(
                (e) => e.type === MSG.SDK_SESSION_EVENT && JSON.stringify(e.payload).includes(text),
            );
        const say = (id: string, text: string) =>
            callbacks.onEvent({
                type: "item.upsert",
                item: {
                    id,
                    turnId: "t1",
                    createdAt,
                    kind: "assistant_message",
                    text,
                    streaming: false,
                },
            });
        say("item-1", "said in master");
        await Bun.sleep(30);
        expect(said("said in master")).toBe(true);
        await mobile.request(MSG.SDK_SESSION_HISTORY_PAGE, { sessionId, cursor: "1" });
        const pending = await mobile.request<SdkPendingRequestsListResponse>(
            MSG.SDK_PENDING_REQUESTS_LIST,
        );
        expect(pending.counts[sessionId]).toBe(1);

        await h.lifecycle.moveSession(sessionId, { taskId: task.id });
        say("item-2", "said back in the task");
        await Bun.sleep(30);
        expect(said("said back in the task")).toBe(true);
    });

    test("a phone starts, lists, uses and closes a session in master", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const listMaster = async () =>
            (await mobile.request<MasterSessionsListResponse>(MSG.MASTER_SESSIONS_LIST)).sessions;
        expect(await listMaster()).toEqual([]);

        const { sessionId } = await mobile.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            master: true,
            type: "claude",
            mode: "sdk",
        });
        expect((await listMaster()).map((ref) => ref.id)).toEqual([sessionId]);
        const announced = mobile.events
            .filter((e) => e.type === MSG.MASTER_SESSIONS_LIST)
            .map((e) => (e.payload as MasterSessionsListResponse).sessions.map((ref) => ref.id));
        expect(announced.at(-1)).toEqual([sessionId]);

        const { callbacks, handle } = h.driver.last();
        await mobile.request(MSG.SDK_SESSION_SUBSCRIBE, { sessionId });
        await mobile.request(MSG.SDK_SESSION_PROMPT, { sessionId, text: "hello" });
        expect(handle.prompts).toEqual(["hello"]);

        const at = new Date().toISOString();
        callbacks.onEvent({ type: "turn.started", turnId: "t1", startedAt: at });
        callbacks.onEvent({
            type: "request.opened",
            request: {
                requestId: "req-1",
                sessionId,
                turnId: "t1",
                kind: "approval",
                requestKind: "command",
                title: "Run cmd",
                createdAt: at,
                options: ["allow_once", "deny"],
            },
        });
        const pending = await mobile.request<SdkPendingRequestsListResponse>(
            MSG.SDK_PENDING_REQUESTS_LIST,
        );
        expect(pending.counts[sessionId]).toBe(1);
        expect(pending.statuses?.[sessionId]).toBeDefined();
        await mobile.request(MSG.SDK_SESSION_RESPOND_REQUEST, {
            sessionId,
            requestId: "req-1",
            decision: "allow_once",
        });

        // The turn still runs, so this one waits in the queue.
        await mobile.request(MSG.SDK_SESSION_PROMPT, {
            sessionId,
            text: "next",
            mode: "queue",
        });
        await Bun.sleep(20);
        expect(
            mobile.events.some(
                (e) =>
                    e.type === MSG.SDK_SESSION_QUEUE_CHANGED &&
                    JSON.stringify(e.payload).includes("next"),
            ),
        ).toBe(true);

        await mobile.request(MSG.SESSION_RENAME, { sessionId, label: "Mine" });
        expect((await listMaster())[0]?.label).toBe("Mine");
        expect(await h.lifecycle.isSessionMobileEligible(sessionId)).toBe(true);
        expect(h.sdkManager.mobileEligibleSync(sessionId)).toBe(true);

        await mobile.request(MSG.SESSION_CLOSE, { sessionId });
        expect(await listMaster()).toEqual([]);
        expect(
            mobile.events.some(
                (e) =>
                    e.type === MSG.SESSION_EXITED &&
                    (e.payload as { sessionId: string }).sessionId === sessionId,
            ),
        ).toBe(true);
        expect(h.closedChats.get(sessionId)).toBeFalsy();
    });

    test("a phone reads an interrupted master session's transcript and resumes it", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const sessionId = crypto.randomUUID();
        await h.store.addMasterSession({
            id: sessionId,
            type: "claude",
            mode: "sdk",
            label: "Claude",
            createdAt: new Date().toISOString(),
            instance: config.instanceId,
            state: "interrupted",
            cwd: h.projectPath,
            nativeSessionId: sessionId,
        });
        await mobile.request(MSG.SDK_SESSION_TRANSCRIPT, { sessionId });
        await mobile.request(MSG.SESSION_RESUME, { sessionId });
        const { sessions } = await mobile.request<MasterSessionsListResponse>(
            MSG.MASTER_SESSIONS_LIST,
        );
        expect(sessions.find((ref) => ref.id === sessionId)?.state).toBe("live");
        await mobile.request(MSG.SDK_SESSION_SUBSCRIBE, { sessionId });
    });

    test("unpairing a phone cuts off its master sessions", async () => {
        h = await createHarness({ servePort: 443 });
        const { token, mobileSessionId } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const { sessionId } = await mobile.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            master: true,
            type: "claude",
            mode: "sdk",
        });
        await mobile.request(MSG.SDK_SESSION_SUBSCRIBE, { sessionId });
        const { callbacks } = h.driver.last();
        const local = await h.openLocalWs();
        await h.mobileAuth.revokeDevice(mobileSessionId);
        mobile.events.length = 0;
        callbacks.onEvent({
            type: "turn.started",
            turnId: "after",
            startedAt: new Date().toISOString(),
        });
        await local.request(MSG.SESSION_RENAME, { sessionId, label: "after" });
        await until(() => local.events.some((e) => e.type === MSG.MASTER_SESSIONS_LIST));
        expect((await mobile.closed).code).toBe(4401);
        expect(mobile.events).toEqual([]);
        await expectRejects(
            h.sdkManager.sendPrompt(sessionId, "after", {
                clientId: "gone",
                principal: "mobile",
                mobileSessionId,
            }),
            /revoked/,
        );
    });

    test("broadcast filtering suppresses internal events from mobile while delivering task and master SDK status/exit", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();

        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "Broadcasts",
            description: "d",
        });
        const masterSdk = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            master: true,
            type: "claude",
            mode: "sdk",
        });
        const masterDriver = h.driver.last();
        const taskSdk = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        });
        const taskDriver = h.driver.last();

        await Bun.sleep(30);
        mobile.events.length = 0;
        local.events.length = 0;

        // Emit disallowed broadcasts + SDK statuses
        h.server.broadcast({
            type: MSG.TERMINAL_OUTPUT,
            payload: { sessionId: "pty-1", data: "secret", sequence: 1 },
        });
        h.server.broadcast({ type: MSG.BROWSER_TABS_LIST, payload: { tabs: [] } });
        h.server.broadcast({ type: MSG.DEV_SERVER_LIST, payload: { servers: [] } });
        h.server.broadcast({ type: MSG.SYSTEM_CLIENTS, payload: { count: 2 } });
        masterDriver.callbacks.onEvent({
            type: "turn.started",
            turnId: "m-t1",
            startedAt: new Date().toISOString(),
        });
        taskDriver.callbacks.onEvent({
            type: "turn.started",
            turnId: "t-t1",
            startedAt: new Date().toISOString(),
        });

        await Bun.sleep(40);

        const mobileTypes = mobile.events.map((e) => e.type);
        expect(mobileTypes).not.toContain(MSG.TERMINAL_OUTPUT);
        expect(mobileTypes).not.toContain(MSG.BROWSER_TABS_LIST);
        expect(mobileTypes).not.toContain(MSG.DEV_SERVER_LIST);
        expect(mobileTypes).not.toContain(MSG.SYSTEM_CLIENTS);

        const mobileStatuses = mobile.events
            .filter((e) => e.type === MSG.SESSION_STATUS)
            .map((e) => (e.payload as { sessionId: string }).sessionId);
        expect(mobileStatuses).toContain(taskSdk.sessionId);
        expect(mobileStatuses).toContain(masterSdk.sessionId);

        mobile.events.length = 0;
        await local.request(MSG.SESSION_CLOSE, { sessionId: masterSdk.sessionId });
        await local.request(MSG.SESSION_CLOSE, { sessionId: taskSdk.sessionId });
        await Bun.sleep(40);
        const mobileExited = mobile.events
            .filter((e) => e.type === MSG.SESSION_EXITED)
            .map((e) => (e.payload as { sessionId: string }).sessionId);
        expect(mobileExited).toContain(taskSdk.sessionId);
        expect(mobileExited).toContain(masterSdk.sessionId);
    });

    test("dispatch-time revocation closes with 4401 on revoke and expiry, and with a retryable close when access goes away", async () => {
        h = await createHarness({ servePort: 443 });

        // 1. Revoke closes immediately with 4401
        const p1 = await h.pairDevice("Phone 1");
        const ws1 = await h.openMobileWs(p1.token);
        await h.mobileAuth.revokeDevice(p1.mobileSessionId);
        expect((await ws1.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

        // 2. Expiry detected synchronously at dispatch closes with 4401 and refuses handler
        const p2 = await h.pairDevice("Phone 2");
        const ws2 = await h.openMobileWs(p2.token);
        h.setNow(Date.now() + 91 * 24 * 60 * 60 * 1000);
        const req2 = ws2.request(MSG.TASK_LIST, {});
        await expectRejects(req2);
        expect((await ws2.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);

        // Reset clock & test disablement
        h.setNow(Date.now());
        const p3 = await h.pairDevice("Phone 3");
        const activeAuthority = h.getActiveAuthority();
        const ws3 = await h.openMobileWs(p3.token);
        h.setActiveAuthority(null);
        const req3 = ws3.request(MSG.TASK_LIST, {});
        await expectRejects(req3);
        // Access went away but the pairing is still valid: retryable, not 4401.
        expect((await ws3.closed).code).toBe(WS_CLOSE_SERVICE_RESTART);

        // Tailscale deactivation (shutdown, disable, health loss) keeps pairings too.
        h.setActiveAuthority(activeAuthority);
        const ws4 = await h.openMobileWs(p3.token);
        h.server.disconnectAllMobileSessions("unavailable");
        expect((await ws4.closed).code).toBe(WS_CLOSE_SERVICE_RESTART);
    });
});

describe("Revocation regression suite (queued control, pre-mint, post-mint/pre-live HTTP, paused lists, live revocation)", () => {
    let h: TestHarness | null = null;

    afterEach(async () => {
        if (h) {
            await h.cleanup();
            h = null;
        }
    });

    test("(a) revoking pairing while first mobile control (prompt) on desktop-started session is queued aborts before driver invocation", async () => {
        h = await createHarness({ servePort: 443 });
        const { mobileSessionId } = await h.pairDevice("iPhone");
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "Desktop Started",
            description: "d",
        });
        const created = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        });
        const driverInst = h.driver.last();

        // Suspend async eligibility lookup inside sendPrompt so we can revoke mid-flight
        const origGetTask = h.store.getTask.bind(h.store);
        const entered = deferredSignal();
        const release = deferredSignal();
        let intercept = true;
        h.store.getTask = async (id) => {
            if (intercept && id === task.id) {
                intercept = false;
                entered.resolve();
                await release.promise;
            }
            return origGetTask(id);
        };

        const promptPromise = h.sdkManager.sendPrompt(created.sessionId, "should abort", {
            clientId: "mob-c1",
            principal: "mobile",
            mobileSessionId,
        });
        await entered.promise;
        await h.mobileAuth.revokeDevice(mobileSessionId);
        release.resolve();

        await expectRejects(promptPromise, /revoked/i);
        expect(driverInst.handle.prompts).toEqual([]);
    });

    test("(b) pre-mint revocation during mobile launch prevents sdk-agent token issuance altogether", async () => {
        const harness = (h = await createHarness({ servePort: 443 }));
        const { mobileSessionId } = await harness.pairDevice("iPhone");
        const task = await harness.store.createTask({
            projectId: harness.projectId,
            title: "Pre-mint",
            description: "d",
        });

        // Revoke during pre-mint owner validation before token minting
        const origGetProject = harness.store.getProject.bind(harness.store);
        let revoked = false;
        harness.store.getProject = async (id) => {
            if (!revoked && id === harness.projectId) {
                revoked = true;
                await harness.mobileAuth.revokeDevice(mobileSessionId);
            }
            return origGetProject(id);
        };

        await expectRejects(
            harness.lifecycle.createSessionWithMeta({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
                callerCtx: { clientId: "m1", principal: "mobile", mobileSessionId },
            }),
            /revoked/i,
        );
        expect(harness.driver.instances).toHaveLength(0);

        // Also test pre-mint revocation during mobile SESSION_RESUME!
        const resumeId = "sdk-premint-resume-1";
        await harness.store.updateTask(task.id, {
            sessions: [
                {
                    id: resumeId,
                    type: "claude",
                    mode: "sdk",
                    label: "Resumable",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "old",
                    state: "interrupted",
                    cwd: harness.projectPath,
                    nativeSessionId: "nat-premint",
                },
            ],
        });
        const pairResume = await harness.pairDevice("iPhone Resume Pre-mint");
        let revokedResume = false;
        harness.store.getProject = async (id) => {
            if (!revokedResume && id === harness.projectId) {
                revokedResume = true;
                await harness.mobileAuth.revokeDevice(pairResume.mobileSessionId);
            }
            return origGetProject(id);
        };
        await expectRejects(
            harness.lifecycle.resumeSession(resumeId, undefined, undefined, {
                clientId: "m2",
                principal: "mobile",
                mobileSessionId: pairResume.mobileSessionId,
            }),
            /revoked/i,
        );
        expect(harness.driver.instances).toHaveLength(0);
    });

    for (const withPrompt of [false, true]) {
        test(`(c1) post-mint / pre-live revocation on fresh mobile SESSION_CREATE (${withPrompt ? "with" : "without"} prompt) tested through real HTTP boundary`, async () => {
            h = await createHarness({ servePort: 443 });
            const { mobileSessionId } = await h.pairDevice("iPhone");
            const local = await h.openLocalWs();
            const task = await h.store.createTask({
                projectId: h.projectId,
                title: `Fresh Create ${withPrompt}`,
                description: "d",
            });

            const writeEntered = deferredSignal();
            const releaseWrite = deferredSignal();
            const origUpdateTask = h.store.updateTask.bind(h.store);
            let interceptOnce = true;
            h.store.updateTask = async (id, updates) => {
                const res = await origUpdateTask(id, updates);
                if (
                    interceptOnce &&
                    id === task.id &&
                    (typeof updates === "function" || "sessions" in updates)
                ) {
                    interceptOnce = false;
                    writeEntered.resolve();
                    await releaseWrite.promise;
                }
                return res;
            };

            const launchPromise = h.lifecycle.createSessionWithMeta({
                owner: { taskId: task.id },
                type: "claude",
                mode: "sdk",
                ...(withPrompt ? { prompt: "initial prompt" } : {}),
                callerCtx: { clientId: "m1", principal: "mobile", mobileSessionId },
            });

            await writeEntered.promise;
            const inst = h.driver.last();
            const agentToken = inst.ctx.env.TASKFLOW_API_TOKEN;
            expect(agentToken).toBeTruthy();
            expect(agentToken).not.toBe(MASTER_TOKEN);

            // While write is suspended (uncommitted fresh ref on disk):
            // 1. TASK_LIST MUST omit uncommitted fresh ref!
            const listDuring = await local.request<{ tasks: Task[] }>(MSG.TASK_LIST, {});
            expect(listDuring.tasks.find((t) => t.id === task.id)?.sessions).toEqual([]);

            // 2. Before revocation: minted sdk-agent token succeeds (200) on owner lookup & task log!
            const ownerBefore = await fetch(
                `http://127.0.0.1:${h.port}/api/sessions/${inst.ctx.sessionId}/owner`,
                { headers: { Authorization: `Bearer ${agentToken}` } },
            );
            expect(ownerBefore.status).toBe(200);
            expect(await ownerBefore.json()).toEqual({
                taskId: task.id,
                projectId: h.projectId,
            });

            const logBefore = await fetch(`http://127.0.0.1:${h.port}/api/tasks/${task.id}/log`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${agentToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    sessionId: inst.ctx.sessionId,
                    type: "info",
                    message: "pre-revoke ok",
                }),
            });
            expect(logBefore.status).toBe(201);

            // Unpublished/starting session must NOT appear in mobile pending requests or broadcasts
            expect(h.lifecycle.isSessionVisibleToMobileBroadcast(inst.ctx.sessionId)).toBe(false);
            expect(
                h.sdkManager.getPendingRequestCounts("mobile")[inst.ctx.sessionId],
            ).toBeUndefined();

            // Track driver teardown outside sessionQueue: make close() wait on a gate and verify
            // sessionQueue is NOT blocked while handle.close() is pending!
            const closeGate = deferredSignal();
            inst.handle.closeGate = closeGate.promise;

            local.events.length = 0;

            // 3. Revoke pairing while owner write is suspended
            await h.mobileAuth.revokeDevice(mobileSessionId);

            // Immediately returns 401 on HTTP boundary
            const ownerAfter = await fetch(
                `http://127.0.0.1:${h.port}/api/sessions/${inst.ctx.sessionId}/owner`,
                { headers: { Authorization: `Bearer ${agentToken}` } },
            );
            expect(ownerAfter.status).toBe(401);

            const logAfter = await fetch(`http://127.0.0.1:${h.port}/api/tasks/${task.id}/log`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${agentToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    sessionId: inst.ctx.sessionId,
                    type: "info",
                    message: "post-revoke denied",
                }),
            });
            expect(logAfter.status).toBe(401);

            // Release owner write -> rollback runs inside sessionQueue, then handle.close() outside sessionQueue
            releaseWrite.resolve();

            // Verify sessionQueue is free while handle.close() is still blocked (no KeyedQueue deadlock!)
            let queueRanWhileClosing = false;
            await h.lifecycle.sessionQueue.run(inst.ctx.sessionId, async () => {
                queueRanWhileClosing = true;
            });
            expect(queueRanWhileClosing).toBe(true);

            closeGate.resolve();
            await expectRejects(launchPromise, /revoked/i);

            // No ref remains on disk, omitted from TASK_LIST, no live broadcast emitted, zero prompts invoked
            const taskAfter = await h.store.getTask(task.id);
            expect(taskAfter?.sessions).toEqual([]);
            const listAfter = await local.request<{ tasks: Task[] }>(MSG.TASK_LIST, {});
            expect(listAfter.tasks.find((t) => t.id === task.id)?.sessions).toEqual([]);
            expect(
                local.events.some(
                    (e) =>
                        e.type === MSG.TASK_UPDATED &&
                        (e.payload as Task).sessions.some((s) => s.state === "live"),
                ),
            ).toBe(false);
            expect(inst.handle.closed).toBe(true);
            expect(inst.handle.prompts).toEqual([]);
        });
    }

    test("(c2) post-mint / pre-live revocation on task-owned mobile SESSION_RESUME with mid-write driver exit and isolated paused-TASK_LIST generation & ownerKey assertions", async () => {
        h = await createHarness({ servePort: 443 });
        const local = await h.openLocalWs();
        const taskA = await h.store.createTask({
            projectId: h.projectId,
            title: "Task A",
            description: "d",
        });
        const taskB = await h.store.createTask({
            projectId: h.projectId,
            title: "Task B",
            description: "d",
        });

        // Seed an interrupted task-owned SDK session + .sdk.jsonl transcript
        const sessionId = "sdk-task-resume-1";
        const interruptedRef: SessionRef = {
            id: sessionId,
            type: "claude",
            mode: "sdk",
            label: "Claude",
            createdAt: new Date().toISOString(),
            instance: config.instanceId,
            bootId: "prior-boot",
            state: "interrupted",
            cwd: h.projectPath,
            nativeSessionId: "native-task-1",
        };
        await h.store.updateTask(taskA.id, { sessions: [interruptedRef] });
        await h.store.appendSdkSessionEvents(taskA.id, sessionId, [
            JSON.stringify({
                v: 1,
                timestamp: new Date().toISOString(),
                event: {
                    type: "item.upsert",
                    item: {
                        id: "prior-1",
                        turnId: "prior-t1",
                        createdAt: new Date().toISOString(),
                        kind: "user_message",
                        text: "preserved transcript",
                    },
                },
            }),
        ]);

        const pair1 = await h.pairDevice("Phone 1");
        const writeEntered = deferredSignal();
        const releaseWrite = deferredSignal();
        const origUpdateTask = h.store.updateTask.bind(h.store);
        let interceptResumeWrite = true;
        h.store.updateTask = async (id, updates) => {
            const res = await origUpdateTask(id, updates);
            if (
                interceptResumeWrite &&
                id === taskA.id &&
                (typeof updates === "function" || "sessions" in updates)
            ) {
                interceptResumeWrite = false;
                writeEntered.resolve();
                await releaseWrite.promise;
            }
            return res;
        };

        const resume1Promise = h.lifecycle.resumeSession(sessionId, undefined, undefined, {
            clientId: "m1",
            principal: "mobile",
            mobileSessionId: pair1.mobileSessionId,
        });
        await writeEntered.promise;
        const attempt1 = h.driver.last();
        const attempt1Token = attempt1.ctx.env.TASKFLOW_API_TOKEN;

        // Capture a paused TASK_LIST read that reads attempt #1's on-disk live ref BEFORE rollback!
        const origListTasks = h.store.listTasks.bind(h.store);
        const list1Captured = deferredSignal();
        const releaseList1 = deferredSignal();
        h.store.listTasks = async (pid) => {
            const tasks = await origListTasks(pid);
            list1Captured.resolve();
            await releaseList1.promise;
            return tasks;
        };
        const pausedList1Promise = local.request<{ tasks: Task[] }>(MSG.TASK_LIST, {});
        await list1Captured.promise;
        h.store.listTasks = origListTasks;

        // Before revocation: owner lookup ({ taskId, projectId }) and task log succeed (200/201)
        const ownerBefore = await fetch(
            `http://127.0.0.1:${h.port}/api/sessions/${sessionId}/owner`,
            { headers: { Authorization: `Bearer ${attempt1Token}` } },
        );
        expect(ownerBefore.status).toBe(200);
        expect(await ownerBefore.json()).toEqual({ taskId: taskA.id, projectId: h.projectId });

        const logBefore = await fetch(`http://127.0.0.1:${h.port}/api/tasks/${taskA.id}/log`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${attempt1Token}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ sessionId, type: "info", message: "resume pre-revoke" }),
        });
        expect(logBefore.status).toBe(201);

        // Revoke pairing AND trigger driver onExit during the suspended write!
        await h.mobileAuth.revokeDevice(pair1.mobileSessionId);
        attempt1.callbacks.onExit(1);

        // Token immediately returns 401
        const ownerAfter = await fetch(
            `http://127.0.0.1:${h.port}/api/sessions/${sessionId}/owner`,
            { headers: { Authorization: `Bearer ${attempt1Token}` } },
        );
        expect(ownerAfter.status).toBe(401);

        releaseWrite.resolve();
        await expectRejects(resume1Promise);

        // Drain sessionQueue so queued onExit runs and sees launch.aborted -> preserves interrupted ref & .sdk.jsonl!
        await h.lifecycle.sessionQueue.drain();
        const taskAfterAbort = await h.store.getTask(taskA.id);
        expect(taskAfterAbort?.sessions).toHaveLength(1);
        expect(taskAfterAbort?.sessions[0].state).toBe("interrupted");
        const transcriptAfterAbort = await h.store.readSdkSessionEvents(taskA.id, sessionId);
        expect(transcriptAfterAbort.join("\n")).toContain("preserved transcript");

        // Retry #2 succeeds with a fresh valid mobile pairing under the SAME task A!
        const pair2 = await h.pairDevice("Phone 2");
        const resumed2 = await h.lifecycle.resumeSession(sessionId, undefined, undefined, {
            clientId: "m2",
            principal: "mobile",
            mobileSessionId: pair2.mobileSessionId,
        });
        expect(resumed2).toBe(sessionId);

        // (i) Release pausedList1 (which captured attempt #1's stale generation on disk) AFTER retry #2
        // under the SAME task -> isolates `generation` matching! Attempt #1's stale live ref MUST NOT surface as live.
        releaseList1.resolve();
        const list1Result = await pausedList1Promise;
        const list1TaskA = list1Result.tasks.find((t) => t.id === taskA.id);
        expect(list1TaskA?.sessions.some((s) => s.state === "live")).toBe(false);

        // (ii) Capture retry #2's published ref BEFORE a move, then move to taskB, then release -> isolates `ownerKey` matching!
        const list2Captured = deferredSignal();
        const releaseList2 = deferredSignal();
        h.store.listTasks = async (pid) => {
            const tasks = await origListTasks(pid);
            list2Captured.resolve();
            await releaseList2.promise;
            return tasks;
        };
        const pausedList2Promise = local.request<{ tasks: Task[] }>(MSG.TASK_LIST, {});
        await list2Captured.promise;
        h.store.listTasks = origListTasks;

        await local.request(MSG.SESSION_MOVE, { sessionId, taskId: taskB.id });
        releaseList2.resolve();
        const list2Result = await pausedList2Promise;
        const list2TaskA = list2Result.tasks.find((t) => t.id === taskA.id);
        // Attempt #2's ref captured under taskA before the move MUST NOT surface under taskA after moving to taskB!
        expect(list2TaskA?.sessions.some((s) => s.id === sessionId && s.state === "live")).toBe(
            false,
        );
        // Fresh read shows it ONLY under taskB
        const freshList = await local.request<{ tasks: Task[] }>(MSG.TASK_LIST, {});
        expect(freshList.tasks.find((t) => t.id === taskA.id)?.sessions).toEqual([]);
        expect(freshList.tasks.find((t) => t.id === taskB.id)?.sessions.map((s) => s.id)).toEqual([
            sessionId,
        ]);
    });

    test("(c3) post-mint / pre-live revocation on project-owned mobile SESSION_RESUME with isolated paused-PROJECT_LIST generation & ownerKey assertions", async () => {
        h = await createHarness({ servePort: 443 });
        const local = await h.openLocalWs();
        const projectBPath = join(h.tempDir, "project-b");
        await mkdir(projectBPath, { recursive: true });
        const projectB = await h.store.addProject({ name: "Project B", path: projectBPath });

        const sessionId = "sdk-proj-resume-1";
        const interruptedRef: SessionRef = {
            id: sessionId,
            type: "claude",
            mode: "sdk",
            label: "Claude Project",
            createdAt: new Date().toISOString(),
            instance: config.instanceId,
            bootId: "prior-boot",
            state: "interrupted",
            cwd: h.projectPath,
            nativeSessionId: "native-proj-1",
        };
        await h.store.updateProject(h.projectId, { sessions: [interruptedRef] });

        const pair1 = await h.pairDevice("Phone 1");
        const writeEntered = deferredSignal();
        const releaseWrite = deferredSignal();
        const projId = h.projectId;
        const origUpdateProject = h.store.updateProject.bind(h.store);
        let interceptWrite = true;
        h.store.updateProject = async (id, updates) => {
            const res = await origUpdateProject(id, updates);
            if (
                interceptWrite &&
                id === projId &&
                (typeof updates === "function" || "sessions" in updates)
            ) {
                interceptWrite = false;
                writeEntered.resolve();
                await releaseWrite.promise;
            }
            return res;
        };

        const resume1Promise = h.lifecycle.resumeSession(sessionId, undefined, undefined, {
            clientId: "m1",
            principal: "mobile",
            mobileSessionId: pair1.mobileSessionId,
        });
        await writeEntered.promise;
        const attempt1 = h.driver.last();
        const attempt1Token = attempt1.ctx.env.TASKFLOW_API_TOKEN;

        // Capture paused PROJECT_LIST holding attempt #1's on-disk live ref
        const origListProjects = h.store.listProjects.bind(h.store);
        const list1Captured = deferredSignal();
        const releaseList1 = deferredSignal();
        h.store.listProjects = async () => {
            const projects = await origListProjects();
            list1Captured.resolve();
            await releaseList1.promise;
            return projects;
        };
        const pausedProj1Promise = local.request<{ projects: Project[] }>(MSG.PROJECT_LIST, {});
        await list1Captured.promise;
        h.store.listProjects = origListProjects;

        // Before revocation: { projectId } owner lookup returns 200
        const ownerBefore = await fetch(
            `http://127.0.0.1:${h.port}/api/sessions/${sessionId}/owner`,
            { headers: { Authorization: `Bearer ${attempt1Token}` } },
        );
        expect(ownerBefore.status).toBe(200);
        expect(await ownerBefore.json()).toEqual({ projectId: h.projectId });

        // Revoke -> returns 401
        await h.mobileAuth.revokeDevice(pair1.mobileSessionId);
        const ownerAfter = await fetch(
            `http://127.0.0.1:${h.port}/api/sessions/${sessionId}/owner`,
            { headers: { Authorization: `Bearer ${attempt1Token}` } },
        );
        expect(ownerAfter.status).toBe(401);

        releaseWrite.resolve();
        await expectRejects(resume1Promise, /revoked/i);

        // Retry #2 succeeds on same project
        const pair2 = await h.pairDevice("Phone 2");
        await h.lifecycle.resumeSession(sessionId, undefined, undefined, {
            clientId: "m2",
            principal: "mobile",
            mobileSessionId: pair2.mobileSessionId,
        });

        // (i) Release paused PROJECT_LIST #1 after retry #2 on SAME project (isolates generation check)
        releaseList1.resolve();
        const proj1Res = await pausedProj1Promise;
        const projA1 = proj1Res.projects.find((p) => p.id === projId);
        expect(projA1?.sessions.some((s) => s.state === "live")).toBe(false);

        // (ii) Capture retry #2's published ref BEFORE move, release AFTER moving to projectB (isolates ownerKey check)
        const list2Captured = deferredSignal();
        const releaseList2 = deferredSignal();
        h.store.listProjects = async () => {
            const projects = await origListProjects();
            list2Captured.resolve();
            await releaseList2.promise;
            return projects;
        };
        const pausedProj2Promise = local.request<{ projects: Project[] }>(MSG.PROJECT_LIST, {});
        await list2Captured.promise;
        h.store.listProjects = origListProjects;

        await local.request(MSG.SESSION_MOVE, { sessionId, projectId: projectB.id });
        releaseList2.resolve();
        const proj2Res = await pausedProj2Promise;
        const projA2 = proj2Res.projects.find((p) => p.id === projId);
        expect(projA2?.sessions.some((s) => s.id === sessionId && s.state === "live")).toBe(false);

        const freshProjects = await local.request<{ projects: Project[] }>(MSG.PROJECT_LIST, {});
        expect(freshProjects.projects.find((p) => p.id === projId)?.sessions).toEqual([]);
        expect(
            freshProjects.projects.find((p) => p.id === projectB.id)?.sessions.map((s) => s.id),
        ).toEqual([sessionId]);
    });

    test("(d) live revocation returns 401 on task-log across mobile launch, mobile resume, and desktop-started-then-mobile-controlled sessions", async () => {
        h = await createHarness({ servePort: 443 });
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "Live Revocation",
            description: "d",
        });

        const port = h.port;
        async function postLog(token: string, sessionId: string) {
            return fetch(`http://127.0.0.1:${port}/api/tasks/${task.id}/log`, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ sessionId, type: "info", message: "ping" }),
            });
        }

        // 1. Mobile launch
        const p1 = await h.pairDevice("Phone Launch");
        const m1 = await h.openMobileWs(p1.token);
        const s1 = await m1.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        });
        const tok1 = h.driver.last().ctx.env.TASKFLOW_API_TOKEN;
        expect((await postLog(tok1, s1.sessionId)).status).toBe(201);
        await h.mobileAuth.revokeDevice(p1.mobileSessionId);
        expect((await postLog(tok1, s1.sessionId)).status).toBe(401);

        // 2. Mobile resume
        const resumeId = "sdk-live-revoke-resume";
        const currentTask = await h.store.getTask(task.id);
        expect(currentTask).not.toBeNull();
        await h.store.updateTask(task.id, {
            sessions: [
                ...(currentTask?.sessions ?? []),
                {
                    id: resumeId,
                    type: "claude",
                    mode: "sdk",
                    label: "Resumable",
                    createdAt: new Date().toISOString(),
                    instance: config.instanceId,
                    bootId: "old",
                    state: "interrupted",
                    cwd: h.projectPath,
                    nativeSessionId: "nat-2",
                },
            ],
        });
        const p2 = await h.pairDevice("Phone Resume");
        const m2 = await h.openMobileWs(p2.token);
        await m2.request(MSG.SESSION_RESUME, { sessionId: resumeId });
        const tok2 = h.driver.last().ctx.env.TASKFLOW_API_TOKEN;
        expect((await postLog(tok2, resumeId)).status).toBe(201);
        await h.mobileAuth.revokeDevice(p2.mobileSessionId);
        expect((await postLog(tok2, resumeId)).status).toBe(401);

        // 3. Desktop-started then mobile-controlled
        const s3 = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: task.id,
            type: "claude",
            mode: "sdk",
        });
        const tok3 = h.driver.last().ctx.env.TASKFLOW_API_TOKEN;
        const p3 = await h.pairDevice("Phone Control");
        const m3 = await h.openMobileWs(p3.token);
        await m3.request(MSG.SDK_SESSION_PROMPT, { sessionId: s3.sessionId, text: "hi" });
        expect((await postLog(tok3, s3.sessionId)).status).toBe(201);
        await h.mobileAuth.revokeDevice(p3.mobileSessionId);
        expect((await postLog(tok3, s3.sessionId)).status).toBe(401);
    });
});

describe("Mobile sees CLI session status", () => {
    let h: TestHarness | null = null;

    afterEach(async () => {
        if (h) {
            await h.cleanup();
            h = null;
        }
    });

    function cliStatuses(events: WsEvent[], sessionId: string) {
        return events
            .filter((e) => e.type === MSG.SESSION_STATUS)
            .map((e) => e.payload as SessionStatusEvent)
            .filter((p) => p.sessionId === sessionId);
    }

    async function startCli(
        local: { request: <T>(type: string, payload?: unknown) => Promise<T> },
        owner: { taskId: string } | { master: true },
    ): Promise<string> {
        const created = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            ...owner,
            type: "claude",
            mode: "cli",
        });
        return created.sessionId;
    }

    test("task and master CLI sessions are visible to the mobile broadcast filter", async () => {
        h = await createHarness({ servePort: 443 });
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "CLI",
            description: "d",
        });
        const taskCli = await startCli(local, { taskId: task.id });
        const masterCli = await startCli(local, { master: true });
        expect(h.lifecycle.isSessionVisibleToMobileBroadcast(taskCli)).toBe(true);
        expect(h.lifecycle.isSessionVisibleToMobileBroadcast(masterCli)).toBe(true);
        // Visible, but not for the messages of SDK sessions.
        expect(await h.lifecycle.isSessionMobileEligible(taskCli)).toBe(false);
        expect(await h.lifecycle.isSessionMobileEligible(masterCli)).toBe(false);
    });

    test("a CLI session whose task is being removed is not visible", async () => {
        h = await createHarness({ servePort: 443 });
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "Gone",
            description: "d",
        });
        const cli = await startCli(local, { taskId: task.id });
        expect(h.lifecycle.isSessionVisibleToMobileBroadcast(cli)).toBe(true);
        const removal = h.lifecycle.withTaskCascadeRemoval(task.id, async () => undefined, {
            chats: "delete",
        });
        // Still running: the removal has only just begun.
        expect(h.ptyManager.has(cli)).toBe(true);
        expect(h.lifecycle.isSessionVisibleToMobileBroadcast(cli)).toBe(false);
        await removal;
    });

    test("PTY output, the attention timeout and the exit reach mobile only; local sees no activity status", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "CLI",
            description: "d",
        });
        const cli = await startCli(local, { taskId: task.id });
        await Bun.sleep(30);
        mobile.events.length = 0;
        local.events.length = 0;

        h.ptyManager.emit(cli, "thinking...");
        await until(() => cliStatuses(mobile.events, cli).some((p) => p.status === "working"));
        const working = cliStatuses(mobile.events, cli).find((p) => p.status === "working");
        expect(working).toEqual({
            sessionId: cli,
            status: "working",
            mode: "cli",
            source: "activity",
        });
        await until(() => cliStatuses(mobile.events, cli).some((p) => p.status === "attention"));
        await Bun.sleep(30);
        expect(cliStatuses(local.events, cli)).toEqual([]);

        mobile.events.length = 0;
        h.ptyManager.close(cli);
        await until(() =>
            mobile.events.some(
                (e) =>
                    e.type === MSG.SESSION_EXITED &&
                    (e.payload as { sessionId: string }).sessionId === cli,
            ),
        );
    });

    test("output before the owner is published is caught up once it is", async () => {
        h = await createHarness({ servePort: 443, activityTimeoutMs: 300 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "CLI",
            description: "d",
        });
        h.ptyManager.outputOnSpawn = "booting";
        const cli = await startCli(local, { taskId: task.id });
        await until(() => cliStatuses(mobile.events, cli).some((p) => p.status === "working"));
        expect(cliStatuses(mobile.events, cli).find((p) => p.status === "working")?.source).toBe(
            "activity",
        );
        await until(() => cliStatuses(mobile.events, cli).some((p) => p.status === "attention"));
    });

    test("the pending list gives mobile working or attention CLI sessions, not idle ones", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "CLI",
            description: "d",
        });
        const idle = await startCli(local, { taskId: task.id });
        const waiting = await startCli(local, { taskId: task.id });
        const master = await startCli(local, { master: true });

        for (const sessionId of [waiting, master]) {
            const hook = await fetch(
                `http://127.0.0.1:${h.port}/api/sessions/${sessionId}/status`,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${MASTER_TOKEN}`,
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({ status: "attention" }),
                },
            );
            expect(hook.status).toBe(200);
        }
        // The hook-driven route broadcasts to everyone, without the activity marker.
        await until(() =>
            cliStatuses(mobile.events, waiting).some((p) => p.status === "attention"),
        );
        expect(cliStatuses(mobile.events, waiting).at(-1)?.source).toBeUndefined();

        const asMobile = await mobile.request<SdkPendingRequestsListResponse>(
            MSG.SDK_PENDING_REQUESTS_LIST,
        );
        expect(asMobile.statuses?.[waiting]).toBe("attention");
        expect(asMobile.statuses?.[idle]).toBeUndefined();
        expect(asMobile.statuses?.[master]).toBe("attention");

        const asLocal = await local.request<SdkPendingRequestsListResponse>(
            MSG.SDK_PENDING_REQUESTS_LIST,
        );
        expect(asLocal.statuses?.[waiting]).toBeUndefined();
    });
});

describe("Mobile uses terminals", () => {
    let h: TestHarness | null = null;
    const narrow = { cols: 54, rows: 40 };
    const wide = { cols: 180, rows: 50 };
    const notRunning = "This terminal isn't running";
    const notAccessible = "not accessible from mobile";

    afterEach(async () => {
        await h?.lifecycle.drainSessionOutput();
        await h?.cleanup();
        h = null;
    });

    type Client = Pick<Awaited<ReturnType<TestHarness["openLocalWs"]>>, "events" | "request">;

    async function setUp(systemShellPath?: string) {
        const { ptyManager, processes } = createFakeTerminals();
        h = await createHarness({ ptyManager, systemShellPath });
        const { store, projectId, projectPath } = h;
        const { id: taskId } = await store.createTask({ projectId, title: "T", description: "" });
        const { token, mobileSessionId } = await h.pairDevice();
        const phone = await h.openMobileWs(token);
        const desktop = await h.openLocalWs();
        return {
            ...h,
            processes,
            taskId,
            mobileSessionId,
            phone,
            desktop,
            async start(payload: object = {}): Promise<string> {
                const created = await desktop.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
                    ...("master" in payload || "projectId" in payload ? {} : { taskId }),
                    type: "claude",
                    mode: "cli",
                    ...payload,
                });
                return created.sessionId;
            },
            /** A chat whose agent was cut off by a restart. */
            saved: (id: string, ref: Partial<SessionRef> = {}): SessionRef => ({
                id,
                type: "claude",
                label: id,
                createdAt: "2026-12-01T10:00:00.000Z",
                instance: config.instanceId,
                bootId: "earlier",
                state: "interrupted",
                nativeSessionId: `native-${id}`,
                cwd: projectPath,
                ...ref,
            }),
        };
    }

    /** Everything a phone may send to a terminal. */
    function useTerminal(client: Client, sessionId: string, taskId: string) {
        return {
            attach: () => client.request(MSG.TERMINAL_ATTACH, { sessionId, ...narrow }),
            snapshot: () => client.request(MSG.SESSION_SNAPSHOT, { sessionId }),
            input: () => client.request(MSG.SESSION_INPUT, { sessionId, data: "x" }),
            history: () => client.request(MSG.SESSION_HISTORY, { sessionId, taskId }),
        };
    }

    /** What a client got about terminals, in order. */
    function heard(client: Client) {
        return client.events.flatMap(({ type, payload }) => {
            if (type === MSG.TERMINAL_OUTPUT) return [(payload as { data: string }).data];
            if (type !== MSG.TERMINAL_GRID) return [];
            const { cols, rows } = payload as TerminalGridEvent;
            return [`${String(cols)}x${String(rows)}`];
        });
    }

    test("a running terminal of a task takes everything but a resize", async () => {
        const { phone, processes, start, taskId } = await setUp();
        const id = await start();
        const use = useTerminal(phone, id, taskId);
        expect(await use.attach()).toEqual({ grid: narrow });
        processes[0].print("hello");
        await Bun.sleep(10);
        expect(await use.snapshot()).toMatchObject({ snapshot: "hello", lastSequence: 1 });
        await use.input();
        expect(processes[0].written).toEqual(["x"]);
        expect(await use.history()).toEqual({ data: "hello", lastSequence: 1 });
        await phone.request(MSG.TERMINAL_DETACH, { sessionId: id });
        await expectRejects(
            phone.request(MSG.TERMINAL_RESIZE, { sessionId: id, ...narrow }),
            "not permitted",
        );
        await expectRejects(
            phone.request(MSG.SDK_SESSION_PROMPT, { sessionId: id, text: "x" }),
            notAccessible,
        );
    });

    test("a project's and master's terminals work too; SDK sessions have none", async () => {
        const { phone, processes, projectId, start, taskId } = await setUp();
        const ofProject = await start({ projectId });
        await useTerminal(phone, ofProject, taskId).attach();
        // Its own owner decides, not the one the phone names.
        expect(await useTerminal(phone, ofProject, taskId).history()).toEqual({
            data: "",
            lastSequence: 0,
        });

        const ofMaster = useTerminal(phone, await start({ master: true }), taskId);
        expect(await ofMaster.attach()).toEqual({ grid: narrow });
        processes[1].print("hello");
        await Bun.sleep(10);
        expect(await ofMaster.snapshot()).toMatchObject({ snapshot: "hello" });
        await ofMaster.input();
        expect(processes[1].written).toEqual(["x"]);
        expect(await ofMaster.history()).toEqual({ data: "hello", lastSequence: 1 });

        const { history, ...live } = useTerminal(phone, await start({ mode: "sdk" }), taskId);
        await expectRejects(history(), notAccessible);
        for (const use of Object.values(live)) await expectRejects(use(), "SDK sessions");
    });

    test("a saved terminal has only its history, and none once its task is archived", async () => {
        const { phone, processes, saved, store, taskId } = await setUp();
        await store.updateTask(taskId, { sessions: [saved("old")] });
        await store.appendSessionOutput(taskId, "old", 1, "before");
        const { history, ...live } = useTerminal(phone, "old", taskId);
        expect(await history()).toEqual({ data: "before", lastSequence: 1 });
        for (const use of Object.values(live)) await expectRejects(use(), notRunning);
        await phone.request(MSG.TERMINAL_DETACH, { sessionId: "old" });

        // The process that starts next gets nothing of what was typed before.
        const refused = expectRejects(live.input(), notRunning);
        await phone.request(MSG.TERMINAL_DETACH, { sessionId: "old" });
        await h?.lifecycle.resumeSession("old");
        await refused;
        expect(processes[0].written).toEqual([]);

        const { id: other } = await store.createTask({
            projectId: (await store.listProjects())[0].id,
            title: "Archived",
            description: "",
        });
        await store.updateTask(other, { sessions: [saved("gone")] });
        await store.archiveTask(other);
        await expectRejects(useTerminal(phone, "gone", other).history(), notAccessible);
    });

    test("input frames keep their order", async () => {
        const { phone, processes, start, store } = await setUp();
        const id = await start();
        let reads = 0;
        const slow =
            <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
            async (...args: A): Promise<R> => {
                reads += 1;
                await Bun.sleep(Math.random() * 5);
                return read(...args);
            };
        store.getTask = slow(store.getTask.bind(store));
        store.listTasks = slow(store.listTasks.bind(store));
        store.getProject = slow(store.getProject.bind(store));
        store.listProjects = slow(store.listProjects.bind(store));

        const typed = Array.from({ length: 200 }, (_, i) => String.fromCharCode(0x4e00 + i));
        await Promise.all(
            typed.map((data) => phone.request(MSG.SESSION_INPUT, { sessionId: id, data })),
        );
        expect(processes[0].written).toEqual(typed);
        expect(reads).toBe(0);
    });

    test("attach followed at once by detach leaves the phone detached", async () => {
        const { phone, processes, start } = await setUp();
        const id = await start({ cols: 180, rows: 50 });
        const attached = phone.request(MSG.TERMINAL_ATTACH, { sessionId: id, ...narrow });
        await phone.request(MSG.TERMINAL_DETACH, { sessionId: id });
        await attached;
        processes[0].print("later");
        await Bun.sleep(20);
        expect(heard(phone)).not.toContain("later");
    });

    test("a phone hears only the terminals it is attached to", async () => {
        const { desktop, phone, processes, start } = await setUp();
        const [a, b] = [await start(), await start()];
        await desktop.request(MSG.TERMINAL_ATTACH, { sessionId: a, ...wide });
        await desktop.request(MSG.TERMINAL_ATTACH, { sessionId: b, ...wide });
        desktop.events.length = 0;
        phone.events.length = 0;
        await phone.request(MSG.TERMINAL_ATTACH, { sessionId: a, ...narrow });
        processes[0].print("of a");
        processes[1].print("of b");
        await desktop.request(MSG.TERMINAL_ATTACH, { sessionId: b, cols: 170, rows: 50 });
        await Bun.sleep(20);
        expect(heard(phone)).toEqual(["54x40", "of a"]);
        expect(heard(desktop).sort()).toEqual(["170x50", "54x40", "of a", "of b"]);
    });

    test("a move to master changes nothing for an attached phone, nor for what was waiting", async () => {
        const { desktop, lifecycle, phone, processes, start, taskId } = await setUp();
        const id = await start();
        await desktop.request(MSG.TERMINAL_ATTACH, { sessionId: id, ...wide });
        const use = useTerminal(phone, id, taskId);
        await use.attach();
        processes[0].print("before");
        const gate = deferredSignal();
        const blocked = lifecycle.sessionQueue.run(id, () => gate.promise);
        const moved = lifecycle.moveSession(id, { master: true });
        const waiting = use.history();
        await Bun.sleep(10);
        gate.resolve();
        await Promise.all([blocked, moved]);
        expect(await waiting).toEqual({ data: "before", lastSequence: 1 });
        expect(processes[0].sizes.at(-1)).toEqual(narrow);
        phone.events.length = 0;
        processes[0].print("after");
        await Bun.sleep(20);
        expect(heard(phone)).toEqual(["after"]);
        await use.input();
        expect(processes[0].written).toEqual(["x"]);
    });

    test("a snapshot that was waiting when its task began to be removed fails", async () => {
        const { ptyManager } = createFakeTerminals();
        const answer = deferredSignal();
        const real = ptyManager.getSnapshot.bind(ptyManager);
        ptyManager.getSnapshot = async (...args) => {
            await answer.promise;
            return real(...args);
        };
        h = await createHarness({ ptyManager });
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "T",
            description: "",
        });
        const id = await h.lifecycle.createSession({ owner: { taskId: task.id }, type: "claude" });
        const phone = await h.openMobileWs((await h.pairDevice()).token);
        const waiting = expectRejects(
            phone.request(MSG.SESSION_SNAPSHOT, { sessionId: id }),
            notAccessible,
        );
        await Bun.sleep(10);
        const removal = h.lifecycle.withTaskCascadeRemoval(task.id, async () => undefined, {
            chats: "delete",
        });
        answer.resolve();
        await waiting;
        await removal;
    });

    test("unpairing takes the phone's size away", async () => {
        const { desktop, mobileAuth, mobileSessionId, phone, processes, start } = await setUp();
        const id = await start();
        await desktop.request(MSG.TERMINAL_ATTACH, { sessionId: id, ...wide });
        await phone.request(MSG.TERMINAL_ATTACH, { sessionId: id, ...narrow });
        await mobileAuth.revokeDevice(mobileSessionId);
        await phone.closed;
        phone.events.length = 0;
        processes[0].print("secret");
        await Bun.sleep(20);
        expect(processes[0].sizes.at(-1)).toEqual(wide);
        expect(heard(phone)).toEqual([]);
    });

    test("an attached phone hears that the process ended, by itself or closed on the desktop", async () => {
        const { desktop, phone, processes, start } = await setUp();
        const [byItself, closed] = [await start(), await start()];
        for (const sessionId of [byItself, closed]) {
            await phone.request(MSG.TERMINAL_ATTACH, { sessionId, ...narrow });
        }
        processes[0].exit(3);
        await desktop.request(MSG.SESSION_CLOSE, { sessionId: closed });
        await Bun.sleep(20);
        const exited = phone.events
            .filter(({ type }) => type === MSG.SESSION_EXITED)
            .map(({ payload }) => payload);
        expect(exited).toEqual([
            { sessionId: byItself, exitCode: 3 },
            { sessionId: closed, exitCode: 129 },
        ]);
    });

    test("a phone starts every agent as a terminal, and a shell", async () => {
        const { phone, processes, store, taskId } = await setUp("/bin/zsh");
        const create = (payload: object) =>
            phone.request<SessionCreateResponse>(MSG.SESSION_CREATE, { taskId, ...payload });
        const types = ["claude", "codex", "opencode", "pi", "kimi", "antigravity"] as const;
        for (const type of types) expect((await create({ type, mode: "cli" })).mode).toBe("cli");
        await create({ type: "shell" });
        await create({ type: "shell", mode: "cli" });
        const refs = (await store.getTask(taskId))?.sessions ?? [];
        expect(refs.map((ref) => ref.type)).toEqual([...types, "shell", "shell"]);
        expect(refs.every((ref) => ref.mode === "cli")).toBe(true);
        expect(processes.slice(-2).map(({ command }) => command)).toEqual(["/bin/zsh", "/bin/zsh"]);
    });

    test("without a shell on the machine it says so", async () => {
        const { phone, processes, taskId } = await setUp();
        await expectRejects(
            phone.request(MSG.SESSION_CREATE, { taskId, type: "shell" }),
            "No shell found on this machine",
        );
        expect(processes).toEqual([]);
    });

    test("a terminal started from a phone gets its answers", async () => {
        const { phone, processes, taskId } = await setUp();
        await phone.request(MSG.SESSION_CREATE, {
            taskId,
            type: "claude",
            mode: "cli",
            terminalColors: themeColors("#102030"),
        });
        processes[0].print("\x1b[6n\x1b]11;?\x07");
        await Bun.sleep(20);
        expect(processes[0].written).toEqual(["\x1b[1;1R", "\x1b]11;rgb:1010/2020/3030\x1b\\"]);
    });

    test("a phone resumes, renames and closes terminals, those of master too", async () => {
        const { phone, processes, saved, store, taskId } = await setUp();
        // One from before sessions had a mode, and one from after.
        await store.updateTask(taskId, {
            sessions: [saved("old"), saved("new", { mode: "cli" })],
        });
        for (const sessionId of ["old", "new"]) {
            await phone.request(MSG.SESSION_RENAME, { sessionId, label: "Mine" });
            await phone.request(MSG.SESSION_RESUME, { sessionId, ...narrow });
            expect(processes.at(-1)?.sizes).toEqual([narrow]);
        }
        const refs = (await store.getTask(taskId))?.sessions;
        expect(refs?.map(({ label, state }) => [label, state])).toEqual([
            ["Mine", "live"],
            ["Mine", "live"],
        ]);
        for (const sessionId of ["old", "new"]) {
            await phone.request(MSG.SESSION_CLOSE, { sessionId });
        }
        expect((await store.getTask(taskId))?.sessions).toEqual([]);

        await store.addMasterSession(saved("master", { mode: "cli" }));
        await phone.request(MSG.SESSION_RENAME, { sessionId: "master", label: "Mine" });
        await phone.request(MSG.SESSION_RESUME, { sessionId: "master", ...narrow });
        expect(processes.at(-1)?.sizes).toEqual([narrow]);
        expect(store.getMasterSessions().map(({ label, state }) => [label, state])).toEqual([
            ["Mine", "live"],
        ]);
        await phone.request(MSG.SESSION_CLOSE, { sessionId: "master" });
        expect(store.getMasterSessions()).toEqual([]);
    });

    test("a phone starts terminals and shells in master", async () => {
        const { phone, processes, store } = await setUp("/bin/zsh");
        await phone.request(MSG.SESSION_CREATE, { master: true, type: "claude", mode: "cli" });
        await phone.request(MSG.SESSION_CREATE, { master: true, type: "shell" });
        expect(store.getMasterSessions().map(({ type, mode }) => [type, mode])).toEqual([
            ["claude", "cli"],
            ["shell", "cli"],
        ]);
        expect(processes.at(-1)?.command).toBe("/bin/zsh");
    });

    test("a closed agent goes into history, from where a phone restores or deletes it", async () => {
        const { closedChats, phone, processes, projectPath, start, taskId } = await setUp();
        const id = await start({ prompt: "hello" });
        await phone.request(MSG.SESSION_CLOSE, { sessionId: id });
        expect(closedChats.get(id)?.ref.type).toBe("claude");
        expect(
            await phone.request<ClosedChatRestoreResponse>(MSG.CLOSED_CHAT_RESTORE, {
                sessionId: id,
                ...narrow,
            }),
        ).toEqual({ sessionId: id, outcome: "resumed" });
        expect(processes[1].sizes).toEqual([narrow]);
        await phone.request(MSG.SESSION_CLOSE, { sessionId: id });
        await phone.request(MSG.CLOSED_CHAT_DELETE, { sessionId: id });
        expect(closedChats.get(id)).toBeUndefined();

        await closedChats.put({
            version: 1,
            owner: { taskId },
            closedAt: "2026-12-20T10:00:00.000Z",
            ref: {
                id: "lost",
                type: "codex",
                label: "Lost",
                createdAt: "2026-12-01T10:00:00.000Z",
                instance: config.instanceId,
                cwd: projectPath,
            },
        });
        expect(
            await phone.request<ClosedChatRestoreResponse>(MSG.CLOSED_CHAT_RESTORE, {
                sessionId: "lost",
            }),
        ).toEqual({
            sessionId: "lost",
            outcome: "not-restorable",
            reason: "The agent never reported its conversation.",
        });
    });

    test("a phone unpaired while its request waits is refused", async () => {
        const { lifecycle, mobileAuth, mobileSessionId, processes, saved, start, store, taskId } =
            await setUp();
        const live = await start();
        await store.updateTask(taskId, (task) => ({
            sessions: [...task.sessions, saved("old")],
        }));
        const ctx = { clientId: "p", principal: "mobile", mobileSessionId } as const;
        const gate = deferredSignal();
        const blockers = [live, "old"].map((id) =>
            lifecycle.sessionQueue.run(id, () => gate.promise),
        );
        const refused = [
            lifecycle.closeClientSession(live, ctx),
            lifecycle.renameSession(live, "x", ctx),
            lifecycle.readSessionHistory(live, taskId, { callerCtx: ctx }),
            lifecycle.resumeSession("old", 54, 40, ctx),
        ].map((request) => expectRejects(request, "revoked"));
        await mobileAuth.revokeDevice(mobileSessionId);
        gate.resolve();
        await Promise.all([...blockers, ...refused]);
        expect(() => lifecycle.assertLiveTerminalForMobile(live, ctx)).toThrow("revoked");
        await expectRejects(
            lifecycle.createSession({ owner: { taskId }, type: "claude", callerCtx: ctx }),
            "revoked",
        );
        expect(processes).toHaveLength(1);
        expect((await store.getTask(taskId))?.sessions.map(({ id }) => id)).toEqual([live, "old"]);
    });
});

describe("SDK status, unseen outcomes and visits", () => {
    let h: TestHarness | null = null;
    const at = "2026-12-18T10:00:00.000Z";

    afterEach(async () => {
        if (h) {
            await h.cleanup();
            h = null;
        }
    });

    function statuses(events: WsEvent[], sessionId: string): SessionStatusEvent[] {
        return events
            .filter((e) => e.type === MSG.SESSION_STATUS)
            .map((e) => e.payload as SessionStatusEvent)
            .filter((p) => p.sessionId === sessionId);
    }

    async function startSdk(
        local: { request: <T>(type: string, payload?: unknown) => Promise<T> },
        owner: { taskId: string } | { master: true },
    ): Promise<string> {
        const created = await local.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            ...owner,
            type: "claude",
            mode: "sdk",
        });
        return created.sessionId;
    }

    function finishTurn(harness: TestHarness, turnId: string): void {
        const { callbacks } = harness.driver.last();
        callbacks.onEvent({ type: "turn.started", turnId, startedAt: at });
        callbacks.onEvent({ type: "turn.completed", turnId, status: "completed", finishedAt: at });
    }

    test("a phone visit clears the outcome; a legacy-shaped listener sees attention then null", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "SDK",
            description: "d",
        });
        const sessionId = await startSdk(local, { taskId: task.id });
        finishTurn(h, "turn-1");
        await until(() => statuses(mobile.events, sessionId).some((p) => p.status === "attention"));
        const outcome = statuses(mobile.events, sessionId).at(-1)?.outcome;
        if (typeof outcome !== "string") throw new Error("expected an outcome");

        await mobile.request(MSG.SDK_SESSION_VISIT, { sessionId, outcome });
        await until(() => statuses(local.events, sessionId).at(-1)?.status === null);
        // No wire status beyond the legacy vocabulary (plus null) ever appears.
        for (const p of statuses(local.events, sessionId)) {
            expect([null, "working", "attention", "initializing"]).toContain(p.status);
        }
        const list = await local.request<{ statuses?: Record<string, string> }>(
            MSG.SDK_PENDING_REQUESTS_LIST,
        );
        expect(list.statuses ?? {}).not.toHaveProperty(sessionId);
    });

    test("a phone visit clears a master session's outcome", async () => {
        h = await createHarness({ servePort: 443 });
        const { token } = await h.pairDevice("iPhone");
        const mobile = await h.openMobileWs(token);
        const local = await h.openLocalWs();
        const sessionId = await startSdk(local, { master: true });
        finishTurn(h, "turn-1");
        const outcome = h.sdkManager.getUnseenOutcomeId(sessionId);
        if (!outcome) throw new Error("expected an outcome");
        await mobile.request(MSG.SDK_SESSION_VISIT, { sessionId, outcome });
        expect(h.sdkManager.getUnseenOutcomeId(sessionId)).toBeNull();
    });

    test("a closing SDK session cannot be moved", async () => {
        h = await createHarness({ servePort: 443 });
        const local = await h.openLocalWs();
        const task = await h.store.createTask({
            projectId: h.projectId,
            title: "SDK",
            description: "d",
        });
        const sessionId = await startSdk(local, { master: true });
        const gate = deferred();
        h.driver.last().handle.closeGate = gate.promise;
        const closing = h.lifecycle.closeClientSession(sessionId);
        const manager = h.sdkManager;
        await until(() => manager.isClosing(sessionId));
        await expectRejects(h.lifecycle.moveSession(sessionId, { taskId: task.id }));
        gate.resolve(undefined);
        await closing;
    });
});

describe("Mobile access to closed chats", () => {
    let h: TestHarness | null = null;

    afterEach(async () => {
        await h?.cleanup();
        h = null;
    });

    async function setUp() {
        h = await createHarness({ servePort: 443 });
        const { closedChats, projectId, projectPath, store } = h;
        const { id: taskId } = await store.createTask({ projectId, title: "T", description: "" });
        for (const [id, mode] of [
            ["one", "sdk"],
            ["two", "sdk"],
            ["cli", "cli"],
        ] as const) {
            await closedChats.put({
                version: 1,
                owner: { taskId },
                closedAt: "2026-12-20T10:00:00.000Z",
                ref: {
                    id,
                    mode,
                    type: "claude",
                    label: id,
                    createdAt: "2026-12-01T10:00:00.000Z",
                    instance: config.instanceId,
                    nativeSessionId: `native-${id}`,
                    cwd: projectPath,
                },
            });
        }
        const { token, mobileSessionId } = await h.pairDevice();
        return { ...h, taskId, mobileSessionId, mobile: await h.openMobileWs(token) };
    }

    test("lists, restores and deletes SDK chats, and hears about changes", async () => {
        const { mobile, taskId, projectId, closedChats, driver } = await setUp();
        const { chats } = await mobile.request<ClosedChatListResponse>(MSG.CLOSED_CHAT_LIST, {
            taskId,
        });
        expect(chats.map((chat) => chat.id).sort()).toEqual(["cli", "one", "two"]);
        expect(
            await mobile.request<ClosedChatListResponse>(MSG.CLOSED_CHAT_LIST, { projectId }),
        ).toEqual({ chats: [] });
        expect(
            await mobile.request<ClosedChatRestoreResponse>(MSG.CLOSED_CHAT_RESTORE, {
                sessionId: "one",
            }),
        ).toEqual({ sessionId: "one", outcome: "resumed" });
        expect(driver.last().ctx.resumeNativeSessionId).toBe("native-one");
        await mobile.request(MSG.CLOSED_CHAT_DELETE, { sessionId: "two" });
        expect(closedChats.all().map((entry) => entry.ref.id)).toEqual(["cli"]);
        expect(
            mobile.events
                .filter((event) => event.type === MSG.CLOSED_CHATS_CHANGED)
                .map((event) => event.payload),
        ).toEqual([{ taskId }, { taskId }]);
    });

    test("refuses requests without a valid target", async () => {
        const { mobile, taskId, projectId, closedChats, store } = await setUp();
        for (const type of [MSG.CLOSED_CHAT_RESTORE, MSG.CLOSED_CHAT_DELETE]) {
            await expectRejects(mobile.request(type, {}), /"sessionId" is required/);
        }

        for (const payload of [{}, { taskId, projectId }]) {
            await expectRejects(
                mobile.request(MSG.CLOSED_CHAT_LIST, payload),
                /need an active taskId or projectId/,
            );
        }
        await expectRejects(
            mobile.request(MSG.CLOSED_CHAT_LIST, { projectId: "gone" }),
            /Project not found/,
        );
        await store.archiveTask(taskId);
        await expectRejects(mobile.request(MSG.CLOSED_CHAT_LIST, { taskId }), /not active/);
        for (const type of [MSG.CLOSED_CHAT_RESTORE, MSG.CLOSED_CHAT_DELETE]) {
            await expectRejects(
                mobile.request(type, { sessionId: "one" }),
                /not accessible from mobile/,
            );
        }
        expect(closedChats.all()).toHaveLength(3);
    });

    test("allows nothing after the pairing was revoked", async () => {
        const { taskId, mobileSessionId, mobileAuth, router, closedChats } = await setUp();
        await mobileAuth.revokeDevice(mobileSessionId);
        const ctx = { clientId: "m1", principal: "mobile", mobileSessionId } as const;
        for (const [type, payload] of [
            [MSG.CLOSED_CHAT_LIST, { taskId }],
            [MSG.CLOSED_CHAT_RESTORE, { sessionId: "one" }],
            [MSG.CLOSED_CHAT_DELETE, { sessionId: "one" }],
        ] as const) {
            await expectRejects(router.handle(type, payload, ctx), /revoked/);
        }
        expect(closedChats.all()).toHaveLength(3);
    });
});

describe("Unsent texts on a phone", () => {
    let h: TestHarness | null = null;

    afterEach(async () => {
        await h?.cleanup();
        h = null;
    });

    async function setUp() {
        h = await createHarness({ servePort: 443 });
        const { store, projectId, projectPath, tempDir } = h;
        const { id: taskId } = await store.createTask({ projectId, title: "T", description: "" });
        const { token } = await h.pairDevice();
        const [mac, otherMac, phone] = [
            await h.openLocalWs(),
            await h.openLocalWs(),
            await h.openMobileWs(token),
        ];
        const createChat = async () =>
            (
                await mac.request<SessionCreateResponse>(MSG.SESSION_CREATE, {
                    taskId,
                    type: "claude",
                    mode: "sdk",
                })
            ).sessionId;
        const addInterrupted = async (id: string, owner: "master" | "archived") => {
            const ref: SessionRef = {
                id,
                type: "claude",
                mode: "sdk",
                label: id,
                createdAt: "2026-12-24T10:00:00.000Z",
                instance: config.instanceId,
                state: "interrupted",
                cwd: projectPath,
                nativeSessionId: `native-${id}`,
            };
            if (owner === "master") return store.addMasterSession(ref);
            // Still among the active tasks, as while another instance archives it.
            const task = await store.getTask(taskId);
            const file = join(tempDir, "tasks", `${taskId}.json`);
            await writeFile(file, JSON.stringify({ ...task, sessions: [ref], status: "archived" }));
        };
        return { ...h, taskId, mac, otherMac, phone, createChat, addInterrupted };
    }

    type Socket = Awaited<ReturnType<typeof setUp>>["mac"];

    const save = (socket: Socket, sessionId: string, text: string, base: ChatDraft | null = null) =>
        socket.request<ChatDraftSaveResponse>(MSG.CHAT_DRAFT_SAVE, {
            sessionId,
            deviceId: "device-1",
            saveId: crypto.randomUUID(),
            base: base && { draftId: base.draftId, revision: base.revision },
            text,
            editedAgoMs: 0,
        });
    const list = (socket: Socket) => socket.request<ChatDraftListResponse>(MSG.CHAT_DRAFT_LIST);
    const heardBy = ({ events }: Socket) =>
        events
            .filter(({ type }) => type === MSG.CHAT_DRAFT_CHANGED)
            .map(({ payload }) => (payload as ChatDraft).text);

    test("a save reaches the phone and every desktop client, once each", async () => {
        const { mac, otherMac, phone, createChat } = await setUp();
        const sessionId = await createChat();
        const saved = await save(mac, sessionId, "Fix login");
        expect(saved).toMatchObject({ status: "saved", draft: { sessionId, text: "Fix login" } });
        const { drafts } = await list(phone);
        expect(drafts.map(({ text }) => text)).toEqual(["Fix login"]);
        await save(phone, sessionId, "Fix login and logout", drafts[0]);
        await list(otherMac);
        await list(phone);
        for (const socket of [mac, otherMac, phone]) {
            expect(heardBy(socket)).toEqual(["Fix login", "Fix login and logout"]);
        }
    });

    test("leaving on the phone lists the text", async () => {
        const { phone, createChat } = await setUp();
        const sessionId = await createChat();
        const saved = await save(phone, sessionId, "Fix login");
        if (saved.status === "gone") throw new Error("gone");
        const { draftId } = saved.draft;
        await phone.request(MSG.CHAT_DRAFT_LEAVE, { sessionId, deviceId: "device-1", draftId });
        expect((await list(phone)).drafts[0].listed).toBe(true);
    });

    test("a chat that the phone may not open stays unknown to it", async () => {
        const { mac, phone, addInterrupted } = await setUp();
        await addInterrupted("hidden", "archived");
        const saved = await save(mac, "hidden", "secret");
        if (saved.status === "gone") throw new Error("gone");
        const { draftId } = saved.draft;
        expect(await list(phone)).toEqual({ drafts: [], unreadable: [] });
        expect(heardBy(phone)).toEqual([]);
        await expectRejects(save(phone, "hidden", "mine", saved.draft), /not accessible/);
        await expectRejects(
            phone.request(MSG.CHAT_DRAFT_LEAVE, {
                sessionId: "hidden",
                deviceId: "device-1",
                draftId,
            }),
            /not accessible/,
        );
        const [draft] = (await list(mac)).drafts;
        expect(draft).toMatchObject({ text: "secret", revision: 1, listed: false });
    });

    test("hears of a draft that can't be read only for a chat it may open", async () => {
        const { tempDir, chatDrafts, mac, phone, addInterrupted } = await setUp();
        await addInterrupted("shown", "master");
        await addInterrupted("hidden", "archived");
        for (const id of ["shown", "hidden"]) {
            await writeFile(join(tempDir, "chat-drafts", `${id}.json`), "torn");
        }
        await chatDrafts.init();
        expect((await list(mac)).unreadable.sort()).toEqual(["hidden", "shown"]);
        expect(await list(phone)).toEqual({ drafts: [], unreadable: ["shown"] });
    });

    test("an interrupted chat's text reaches the phone", async () => {
        const { mac, phone, addInterrupted } = await setUp();
        await addInterrupted("old", "master");
        await save(mac, "old", "Fix login");
        expect((await list(phone)).drafts.map(({ text }) => text)).toEqual(["Fix login"]);
        expect(heardBy(phone)).toEqual(["Fix login"]);
    });

    test("a closed chat takes no text from the phone", async () => {
        const { mac, phone, createChat } = await setUp();
        const sessionId = await createChat();
        await mac.request(MSG.SESSION_CLOSE, { sessionId });
        expect(await save(phone, sessionId, "late")).toEqual({ status: "gone" });
        await expectRejects(phone.request(MSG.CHAT_DRAFT_SAVE, {}), /"sessionId" is required/);
    });

    test("a list has what changed while its chats were checked", async () => {
        const { mac, phone, createChat, store } = await setUp();
        const first = await createChat();
        const second = await createChat();
        const saved = await save(mac, first, "old");
        if (saved.status === "gone") throw new Error("gone");

        const reached = deferredSignal();
        const go = deferredSignal();
        const getTask = store.getTask.bind(store);
        let isFirstLook = true;
        store.getTask = async (id) => {
            if (isFirstLook) {
                isFirstLook = false;
                reached.resolve();
                await go.promise;
            }
            return getTask(id);
        };
        const listing = list(phone);
        await reached.promise;
        await save(mac, first, "new", saved.draft);
        await save(mac, second, "another");
        go.resolve();
        const { drafts } = await listing;
        expect(drafts.map(({ text }) => text).sort()).toEqual(["another", "new"]);
    });
});
