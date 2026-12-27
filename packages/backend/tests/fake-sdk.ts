import { mkdir, mkdtemp, realpath } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { SdkCommand, WsEvent } from "@taskflow/shared";
import { config } from "../src/config";
import { createChatNamer } from "../src/services/chat-namer";
import type { readFirstNativeMessage } from "../src/services/first-message";
import { createClosedChatStore } from "../src/services/closed-chat-store";
import { TaskStore } from "../src/services/task-store";
import { SettingsStore } from "../src/services/settings-store";
import { TrayStateTracker } from "../src/services/tray-state-tracker";
import { KeyedQueue } from "../src/services/keyed-queue";
import { createSessionLifecycle } from "../src/services/session-lifecycle";
import type { SessionLifecycleDeps } from "../src/services/session-lifecycle";
import { SdkSessionManager } from "../src/services/sdk/sdk-session-manager";
import type { PtyManager } from "../src/services/pty-manager";
import { createPtyViewers } from "../src/services/terminal-viewers";
import { registerSessionHandlers } from "../src/handlers/session";
import { chatDraftPublisher, registerChatDraftHandlers } from "../src/handlers/chat-draft";
import { createChatDraftService } from "../src/services/chat-draft-service";
import { createBroadcastService } from "../src/services/broadcast-service";
import { TestRouter } from "./test-router";
import type {
    SdkDriverCallbacks,
    SdkDriverHandle,
    SdkDriverStartContext,
    SdkMediaSink,
    SdkPromptImage,
    SdkSessionDriver,
} from "../src/services/sdk/types";
import type { SdkSessionManagerDeps } from "../src/services/sdk/sdk-session-manager";
import type { MediaStore } from "../src/services/media/media-store";

interface FakeSpawn {
    id: string;
    args?: string[];
    env?: Record<string, string>;
    onData: (data: string, seq: number) => void;
    onExit: (code: number, closed: boolean) => void;
}

export class FakePtyManager {
    private sessions = new Map<string, FakeSpawn>();
    /** Every launch, in order. */
    spawns: FakeSpawn[] = [];
    closed: string[] = [];
    writes: Array<{ id: string; data: string }> = [];
    onInput: ((id: string, data: string) => void) | null = null;
    /** Closed processes stay alive until `releaseExits`, as real ones do for a moment. */
    holdExits = false;
    private held: Array<{ id: string; exit: () => void }> = [];

    spawn(opts: FakeSpawn): string {
        this.sessions.set(opts.id, opts);
        this.spawns.push(opts);
        return opts.id;
    }

    write(id: string, data: string): void {
        this.writes.push({ id, data });
        this.onInput?.(id, data);
    }
    writeFromClient(id: string, data: string): void {
        this.write(id, data);
    }
    /** The process ends by itself. */
    exit(id: string, code: number): void {
        const s = this.sessions.get(id);
        this.sessions.delete(id);
        s?.onExit(code, false);
    }
    releaseExits(): void {
        for (const { exit } of this.held.splice(0)) exit();
    }
    isExiting(id: string): boolean {
        return this.held.some((held) => held.id === id);
    }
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
    close(id: string): void {
        this.closed.push(id);
        const s = this.sessions.get(id);
        this.sessions.delete(id);
        if (!s) return;
        if (!this.holdExits) {
            s.onExit(0, true);
            return;
        }
        // A process that was hung up.
        this.held.push({ id, exit: () => s.onExit(129, true) });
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

export interface FakeDriverInstance {
    ctx: SdkDriverStartContext;
    callbacks: SdkDriverCallbacks;
    handle: FakeSdkHandle;
}

export class FakeSdkHandle implements SdkDriverHandle {
    prompts: string[] = [];
    /** The images of each `sendPrompt` call, parallel to `prompts`. */
    promptImages: Array<SdkPromptImage[] | undefined> = [];
    imageInput?: boolean;
    commands?: SdkCommand[];
    responses: unknown[] = [];
    configs: unknown[] = [];
    closed = false;
    closeGate: Promise<void> | null = null;
    promptGate: Promise<void> | null = null;
    promptError: Error | null = null;

    async sendPrompt(text: string, images?: SdkPromptImage[]): Promise<void> {
        this.prompts.push(text);
        this.promptImages.push(images);
        if (this.promptGate) await this.promptGate;
        if (this.promptError) throw this.promptError;
    }
    async listCommands(): Promise<SdkCommand[]> {
        return this.commands ?? [];
    }
    async interrupt(): Promise<void> {}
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

export class FakeSdkDriver implements SdkSessionDriver {
    readonly supportedAgents = ["claude", "codex", "opencode", "kimi", "antigravity"] as const;
    instances: FakeDriverInstance[] = [];
    beforeStart:
        ((ctx: SdkDriverStartContext, callbacks: SdkDriverCallbacks) => Promise<void>) | null =
        null;
    configureHandle: ((handle: FakeSdkHandle) => void) | null = null;

    async start(
        ctx: SdkDriverStartContext,
        callbacks: SdkDriverCallbacks,
    ): Promise<SdkDriverHandle> {
        if (this.beforeStart) {
            await this.beforeStart(ctx, callbacks);
        }
        const handle = new FakeSdkHandle();
        this.configureHandle?.(handle);
        this.instances.push({ ctx, callbacks, handle });
        return handle;
    }

    last(): FakeDriverInstance {
        const inst = this.instances.at(-1);
        if (!inst) throw new Error("No fake SDK driver instance started");
        return inst;
    }
}

export const NO_CONVERSATIONS: NonNullable<SessionLifecycleDeps["nativeSessionDiscovery"]> = {
    acquire: async () => async () => {},
    tryAcquire: async () => async () => {},
    capture: async () => new Set<string>(),
    discover: async () => null,
    find: async () => null,
};

/**
 * Real TaskStore, SettingsStore, session lifecycle, and SdkSessionManager wired to fake
 * PTY/SDK drivers and session WS handlers in a fresh temp dir.
 */
export async function createSdkSessionHarness(
    prefix: string,
    opts: {
        mediaSinkFor?: (sessionId: string) => SdkMediaSink;
        claimAttachments?: SdkSessionManagerDeps["claimAttachments"];
        secretRequests?: SdkSessionManagerDeps["secretRequests"];
        /** Given to the TaskStore, so deleting a session removes its media store. */
        mediaStore?: MediaStore;
        /** Reuse an earlier harness's temp dir: a backend restart over the same files. */
        tempDir?: string;
        /** Closed chats go into history, as in `index.ts`. */
        history?: boolean;
        /** Whose folder of closed chats to use, instead of this instance's. */
        historyInstanceId?: string;
        /** Whether the agent still has a conversation. Without it, nobody can tell. */
        nativeConversationExists?: SessionLifecycleDeps["nativeConversationExists"];
        /** The conversations on disk. Without it, no agent ever writes one. */
        nativeSessionDiscovery?: SessionLifecycleDeps["nativeSessionDiscovery"];
        /** The agent that names chats. Without it, no chat gets a name. */
        generateChatName?: (message: string, preface?: string) => Promise<string>;
        /** The first message in an agent's own files. Without it, there is none. */
        readFirstNativeMessage?: typeof readFirstNativeMessage;
        /** Gets the work nobody awaits. */
        track?: SessionLifecycleDeps["track"];
        /** Used for sessions instead of the fake one. */
        sdkDriver?: SdkSessionDriver;
        /** Used for terminals instead of the fake one. */
        ptyManager?: PtyManager;
    } = {},
) {
    const tempDir = opts.tempDir ?? (await realpath(await mkdtemp(join(tmpdir(), prefix))));
    const projectPath = join(tempDir, "project");
    await mkdir(projectPath, { recursive: true });
    const store = new TaskStore({
        projectsFile: join(tempDir, "projects.json"),
        tasksDir: join(tempDir, "tasks"),
        archiveDir: join(tempDir, "archive"),
        sessionLogsDir: join(tempDir, "session-logs"),
        taskLogsDir: join(tempDir, "task-logs"),
        masterSessionsFile: join(tempDir, "master.json"),
        mediaStore: opts.mediaStore,
    });
    await store.init();
    const closedChats = createClosedChatStore({
        root: join(tempDir, "closed-chats"),
        instanceId: opts.historyInstanceId ?? config.instanceId,
        taskStore: store,
        mediaStore: opts.mediaStore,
    });
    await closedChats.init();
    const settingsStore = new SettingsStore(join(tempDir, "settings.json"));
    const ptyManager = new FakePtyManager();
    const tray = new TrayStateTracker({ activityTimeoutMs: 20 });
    const queue = new KeyedQueue();
    const driver = new FakeSdkDriver();
    const broadcasts: WsEvent[] = [];
    const unicast: Array<{ clientId: string; event: WsEvent }> = [];
    const activeMobileSessions = new Set(["mob-1"]);
    const router = new TestRouter();

    const { generateChatName } = opts;
    const namingWork = new Set<Promise<void>>();
    const chatNamer = generateChatName
        ? createChatNamer({
              findChat: (id) => lifecycle.findChat(id),
              applyLabel: (id, label) => lifecycle.applyGeneratedLabel(id, label),
              taskStore: store,
              builtinActionRunner: {
                  runHeadless: (_id, vars, { preface }) =>
                      generateChatName("message" in vars ? vars.message : "", preface),
              },
              readFirstNativeMessage: opts.readFirstNativeMessage ?? (async () => null),
              track: (work) => {
                  namingWork.add(work);
                  return work.finally(() => namingWork.delete(work));
              },
          })
        : undefined;
    const usedPtyManager = opts.ptyManager ?? (ptyManager as unknown as PtyManager);
    const terminalViewers = createPtyViewers(usedPtyManager, (ev) => broadcasts.push(ev));
    const chatDrafts = createChatDraftService({
        dir: join(tempDir, "chat-drafts"),
        chatState: (id) => lifecycle.chatDraftState(id),
        publish: chatDraftPublisher({
            // Once per draft, as one desktop client hears it.
            broadcast: (ev, { audience } = {}) => {
                if (audience === "local") broadcasts.push(ev);
            },
            isSessionMobileEligible: (id) => lifecycle.isSessionMobileEligible(id),
        }),
    });
    const lifecycle = createSessionLifecycle({
        apiToken: "master-token-secret",
        ptyManager: usedPtyManager,
        terminalViewers,
        taskStore: store,
        closedChats: opts.history ? closedChats : undefined,
        chatDrafts,
        settingsStore,
        broadcast: (ev) => broadcasts.push(ev),
        getPort: () => 4567,
        detectedEditors: [],
        trayStateTracker: tray,
        sessionQueue: queue,
        isMobileSessionActive: (id) => activeMobileSessions.has(id),
        mediaSinkFor: opts.mediaSinkFor,
        // CLI launches never touch the real agent homes under $HOME.
        nativeSessionDiscovery: opts.nativeSessionDiscovery ?? NO_CONVERSATIONS,
        nativeConversationExists: opts.nativeConversationExists ?? (async () => null),
        chatNamer,
        track: opts.track,
    });
    ptyManager.onInput = (id, data) => lifecycle.noteSessionInput(id, data);
    const sdkManager = new SdkSessionManager({
        taskStore: store,
        trayStateTracker: tray,
        broadcast: (ev) => broadcasts.push(ev),
        sendToClient: (clientId, event) => {
            unicast.push({ clientId, event });
            return true;
        },
        sessionQueue: queue,
        getLiveOrStartingOwner: (id) => lifecycle.getLiveOrStartingOwner(id),
        isMobileSessionActive: (id) => activeMobileSessions.has(id),
        isSessionMobileEligible: (id) => lifecycle.isSessionMobileEligible(id),
        loadTranscript: (id, ctx, build) => lifecycle.loadSdkTranscript(id, ctx, build),
        drivers: [opts.sdkDriver ?? driver],
        coalesceWindowMs: 10,
        claimAttachments: opts.claimAttachments,
        secretRequests: opts.secretRequests,
        onUserMessage: (id, text) => chatNamer?.noteMessage(id, text),
    });
    lifecycle.setSdkSessionManager(sdkManager);
    await chatDrafts.init();
    registerChatDraftHandlers({ router, chatDrafts, sessionLifecycle: lifecycle });
    registerSessionHandlers({
        systemShellPath: null,
        router,
        ptyManager: usedPtyManager,
        terminalViewers,
        taskStore: store,
        sessionLifecycle: lifecycle,
        sdkSessionManager: sdkManager,
        chatDrafts,
        broadcastService: createBroadcastService({
            chats: sdkManager,
            listResuming: () => [],
            isMobileEligible: lifecycle.isSessionMobileEligible,
            findLabel: async (id) => (await lifecycle.findSession(id))?.session.label ?? null,
        }),
    });

    return {
        tempDir,
        projectPath,
        store,
        closedChats,
        settingsStore,
        ptyManager,
        terminalViewers,
        tray,
        queue,
        driver,
        broadcasts,
        unicast,
        activeMobileSessions,
        router,
        sdkManager,
        lifecycle,
        chatDrafts,
        /** Every chat that was to get a name has it. */
        async namingSettled() {
            while (namingWork.size > 0) await Promise.all(namingWork);
        },
    };
}
