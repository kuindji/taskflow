import { createPreviewBrowser } from "./services/html-render/preview-browser";
import { createBrowserSlots } from "./services/html-render/browser-slots";
import { createHtmlRenderService } from "./services/html-render/html-render-service";
import { htmlRenderBaselineTheme } from "./services/html-render/baseline-theme";
import { runMcpStdioBridge } from "./services/mcp/stdio-bridge";
import {
    backendHttpOrigin,
    BACKEND_RESTART_EXIT_CODE,
    DISCOVERY_MAX_DISPLAY_NAME,
    MOBILE_PROTOCOL_MIN_SUPPORTED,
    MOBILE_PROTOCOL_VERSION,
    MSG,
    PROTOCOL_VERSION,
} from "@taskflow/shared";
import type { ClaudeSdkInfo, NetworkSettings, SystemClientsEvent } from "@taskflow/shared";
import { createAdvertiser } from "@taskflow/shared/discovery";
import appPackage from "../../../electron/package.json";
import { ensureDirectories, config, readOrCreateMediaSigningKey } from "./config";
import { Router } from "./ws/router";
import { createServer } from "./ws/server";
import { cdpKey, parseUiOrigins } from "./ws/auth";
import { createMobileBroadcastFilter, createMobileWsGuard } from "./ws/mobile-policy";
import { createCdpGateway } from "./services/cdp/cdp-gateway";
import { MobileAuthService } from "./services/mobile-auth";
import { createApnsClient } from "./services/push/apns-client";
import { createPushKeyStore } from "./services/push/push-key-store";
import { createPushNotifier, type PushNotifier } from "./services/push/push-notifier";
import { createRelayClient } from "./services/push/relay-client";
import { TailscaleServeService } from "./services/tailscale-serve";
import { registerMobileHandlers } from "./handlers/mobile";
import { repairTaskFolder } from "./services/task-folder-repair";
import { TaskStore } from "./services/task-store";
import { createMediaStore } from "./services/media/media-store";
import { createClosedChatStore } from "./services/closed-chat-store";
import { repairClosedChats } from "./services/closed-chat-repair";
import { createToolImageSink, toolOutputImageLookup } from "./services/media/tool-images";
import { createViewedImages } from "./services/media/viewed-images";
import {
    createMediaAccess,
    devMediaUrlTtl,
    mediaSessionHooks,
} from "./services/media/media-access";
import { createPayloadSigner } from "./services/media/payload-signer";
import { createAttachmentStore, type AttachmentStore } from "./services/media/attachments";
import { PtyManager } from "./services/pty-manager";
import { GitService } from "./services/git-service";
import { FileWatcher } from "./services/file-watcher";
import { detectEditors } from "./services/editor-detector";
import { detectShells, resolveSystemShellPath } from "./services/shell-detector";
import {
    AGENT_CLI_COMMANDS,
    detectRuntimes,
    detectAgent,
    detectAgents,
    fetchCodexModels,
    fetchOpenCodeModels,
    fetchPiModels,
    fetchKimiModels,
    fetchAntigravityModels,
    getRuntimeVersion,
} from "./services/runtime-detector";
import { registerProjectHandlers } from "./handlers/project";
import { registerTaskHandlers } from "./handlers/task";
import { registerAttributeHandlers } from "./handlers/attribute";
import { registerClosedChatHandlers } from "./handlers/closed-chat";
import { chatDraftPublisher, registerChatDraftHandlers } from "./handlers/chat-draft";
import { createChatDraftService } from "./services/chat-draft-service";
import { registerSessionHandlers } from "./handlers/session";
import { createAgentMessageService } from "./services/agent-message-service";
import { createBroadcastService } from "./services/broadcast-service";
import { createPtyViewers, type TerminalViewers } from "./services/terminal-viewers";
import { registerFileHandlers } from "./handlers/file";
import { registerGitHandlers } from "./handlers/git";
import { registerSettingsHandlers } from "./handlers/settings";
import { registerScriptsHandlers } from "./handlers/scripts";
import { registerAgentCommandsHandlers } from "./handlers/agent-commands";
import { registerAgentDiscoveryHandlers } from "./handlers/agent-discovery";
import { registerThemeHandlers } from "./handlers/theme";
import { SettingsStore } from "./services/settings-store";
import {
    DataDirChangingError,
    DataDirGate,
    isUngatedApiPath,
    isUngatedMessage,
} from "./services/data-dir-gate";
import { errorResponse } from "./api/routes/response-helpers";
import { ThemeService } from "./services/theme-service";
import { ApiRouter } from "./api/router";
import { registerApiRoutes } from "./api/routes";
import { createChatNamer } from "./services/chat-namer";
import { createTitleGenerator } from "./services/title-generator";
import { createWorktreeSetup } from "./services/worktree-setup";
import { createBranchService } from "./services/branch-service";
import { ChangeTracker } from "./services/change-tracker";
import { ensureCliScript } from "./services/internal-agent-skill";
import { FlowStore } from "./services/flow-store";
import { runScheduleCondition } from "./services/schedule-condition";
import { buildShellPath } from "./services/shell-path";
import { createBuiltinActions } from "./services/builtin-actions";
import { createBuiltinActionRunner } from "./services/builtin-action-runner";
import { createScheduleNameGenerator } from "./services/schedule-name";
import { FlowRunner } from "./services/flow-runner";
import { flowSessions, scheduleSessions } from "./services/background-sessions";
import { createSessionLifecycle } from "./services/session-lifecycle";
import { SdkSessionManager } from "./services/sdk/sdk-session-manager";
import { createSecretFiles } from "./services/secrets/secret-files";
import {
    createSecretRequestService,
    secretWaitMs,
} from "./services/secrets/secret-request-service";
import { ClaudeSdkDriver } from "./services/sdk/claude-driver";
import { createClaudeSdkStore } from "./services/sdk/claude-sdk-store";
import { CodexAppServerDriver } from "./services/sdk/codex-driver";
import { AcpDriver } from "./services/sdk/acp-driver";
import { KeyedQueue } from "./services/keyed-queue";
import { registerFlowHandlers } from "./handlers/flow";
import { registerBuiltinActionHandlers } from "./handlers/builtin-action";
import { ScheduleStore } from "./services/schedule-store";
import { SchedulerService } from "./services/scheduler-service";
import { registerScheduleHandlers } from "./handlers/schedule";
import { TrayStateTracker } from "./services/tray-state-tracker";
import { NotificationStore } from "./services/notification-store";
import { registerNotificationHandlers } from "./handlers/notification";
import { processExists } from "./services/process-stopper";
import { createDevServerService, createServerOwnerLookup } from "./services/dev-server-service";
import { createServerScanner } from "./services/server-scanner";
import { createRestartCoordinator } from "./services/restart-coordinator";
import { RestartResumeFile } from "./services/restart-resume-file";
import { createRestartResumer } from "./services/restart-resumer";
import { notify } from "./services/notify";
import { registerDevServerHandlers } from "./handlers/dev-server";
import { createProviderChecker } from "./services/provider-updates/provider-checker";
import { readVersion, resolveProviderPlan } from "./services/provider-updates/provider-definitions";
import { createProviderUpdateService } from "./services/provider-updates/provider-update-service";
import { createUpdateLock } from "./services/provider-updates/update-lock";
import { runUpdateCommand } from "./services/provider-updates/update-runner";
import { registerProviderUpdateHandlers } from "./handlers/provider-updates";
import { registerUsageLimitsHandlers } from "./handlers/usage-limits";
import { createAntigravityReader } from "./services/usage-limits/antigravity-reader";
import { createClaudeReader } from "./services/usage-limits/claude-reader";
import { createCodexReader } from "./services/usage-limits/codex-reader";
import { createUsageLimitsService, type UsageLimitsService } from "./services/usage-limits/service";
import { BrowserTabStore } from "./services/browser-tab-store";
import { createBrowserHostClient } from "./services/browser-host-client";
import { createBrowserTabService } from "./services/browser-tab-service";
import { registerBrowserHandlers } from "./handlers/browser";
import {
    AndroidPortPool,
    listAndroidDevices,
    resolveAndroidDevice,
} from "./services/sim/android-devices";
import { createAndroidDriver } from "./services/sim/android-driver";
import { listIosDevices, resolveIosDevice } from "./services/sim/ios-devices";
import { createIosDriver } from "./services/sim/ios-driver";
import { createSimStreamGateway } from "./services/sim/sim-stream-gateway";
import { createSimTabService } from "./services/sim/sim-tab-service";
import { registerSimHandlers } from "./handlers/sim";
import { RemoteAgentService } from "./services/remote-agent-service";
import { ConnectivityService } from "./services/connectivity-service";
import { registerRemoteAgentHandlers } from "./handlers/remote-agent";
import { registerTypeScriptHandlers } from "./handlers/typescript";
import { registerSearchHandlers } from "./handlers/search";
import { WikiIndexService } from "./services/wiki-index";
import { registerWikiHandlers } from "./handlers/wiki";
import { registerSystemHandlers } from "./handlers/system";
import {
    releaseInstancePort,
    writeInstancePortFile,
    writePortHandshake,
} from "./services/instance-port-file";
import { homedir, hostname } from "os";

/** Informational only; compatibility is decided by PROTOCOL_VERSION. Read from
 *  the file electron-builder ships, because that is the only version bumped per
 *  release — a literal here silently drifts. `bun build --compile` inlines a
 *  JSON import, so this survives into the packaged binary. */
const APP_VERSION: string = appPackage.version;
/** The pending-upload sweep runs on this timer, not only when uploads arrive. */
const ATTACHMENT_SWEEP_INTERVAL_MS = 15 * 60_000;
/** Closed chats expire after 30 days, and the app runs for weeks. */
const CLOSED_CHAT_PURGE_INTERVAL_MS = 24 * 60 * 60_000;
/** Lets the reply that announces a restart reach the client before the server stops. */
const RESTART_REPLY_MS = 300;
/** For the last change to the list of chats to resume. */
const RESTART_LIST_TIMEOUT_MS = 2_000;

async function main() {
    await ensureDirectories();
    await ensureCliScript(config.binDir);
    const apiToken = config.apiToken;
    let stop: (() => void) | undefined;
    // Set once the stable port file names this backend, so a startup failure
    // after that point does not leave it pointing at a dead port.
    let advertisedPort: number | undefined;
    // Exits can come before the service exists. Its child processes lead their own
    // groups, so they would outlive a backend that doesn't stop them.
    let usageLimitsService: UsageLimitsService | undefined;
    const stopUsageReads = async () => usageLimitsService?.dispose();

    try {
        const mediaStore = createMediaStore(config.dataDir, config.instanceId);
        const forbiddenRoots = [config.baseDir, config.dataDir, mediaStore.root, "/dev", "/proc"];
        const htmlRenderService = createHtmlRenderService({
            store: mediaStore,
            forbiddenRoots,
            baselineTheme: htmlRenderBaselineTheme,
            browser: createPreviewBrowser({ baseDir: config.baseDir }),
            slots: createBrowserSlots(2),
        });
        const store = new TaskStore({
            projectsFile: config.projectsFile,
            tasksDir: config.tasksDir,
            archiveDir: config.archiveDir,
            sessionLogsDir: config.sessionLogsDir,
            taskLogsDir: config.taskLogsDir,
            masterSessionsFile: config.masterSessionsFile,
            mediaStore,
        });
        await store.init();
        for (const dir of [config.tasksDir, config.archiveDir]) {
            // Not awaited: thousands of leftovers must not hold up the start.
            void repairTaskFolder(dir)
                .then((removed) => {
                    if (removed > 0) console.log(`Deleted ${removed} leftover files in ${dir}`);
                })
                .catch((error: unknown) => {
                    console.error(`Could not clean up ${dir}:`, error);
                });
        }
        const browserTabService = createBrowserTabService({
            store: new BrowserTabStore(config.browserTabsFile),
            hostClient: createBrowserHostClient(),
            broadcast: (event) => server.broadcast(event),
            isOwnerActive: async (scope) => {
                if (scope.kind === "task") {
                    const task = await store.getTask(scope.taskId);
                    return task !== null && task.status !== "archived";
                }
                if (scope.kind === "project")
                    return (await store.getProject(scope.projectId)) !== null;
                return true;
            },
        });
        const cdpGateway = createCdpGateway({ service: browserTabService });
        const androidPortPool = new AndroidPortPool();
        const simTabService = createSimTabService({
            broadcast: (event) => server.broadcast(event),
            isOwnerActive: async (scope) => {
                if (scope.kind === "task") {
                    const task = await store.getTask(scope.taskId);
                    if (!task || task.status === "archived") return false;
                    const project = await store.getProject(task.projectId);
                    return project !== null && !project.hidden;
                }
                if (scope.kind === "project") {
                    const project = await store.getProject(scope.projectId);
                    return project !== null && !project.hidden;
                }
                return true;
            },
            listDevices: async (platform) => {
                if (platform === "ios") return listIosDevices();
                if (platform === "android") return listAndroidDevices();
                const [ios, android] = await Promise.all([listIosDevices(), listAndroidDevices()]);
                return [...ios, ...android];
            },
            resolveDevice: (platform, query) =>
                platform === "ios" ? resolveIosDevice(query) : resolveAndroidDevice(query),
            createDriver: ({ tabId, platform, deviceTarget }) =>
                platform === "ios"
                    ? createIosDriver({
                          udid: deviceTarget,
                          instanceId: config.instanceId,
                          tabId,
                      })
                    : createAndroidDriver({
                          avdName: deviceTarget,
                          portPool: androidPortPool,
                      }),
        });
        const simStreamGateway = createSimStreamGateway(simTabService);
        // The media ledger is rebuilt before anything can reserve or delete.
        await mediaStore.init();
        const closedChats = createClosedChatStore({
            root: config.closedChatsRoot,
            instanceId: config.instanceId,
            taskStore: store,
            mediaStore,
        });
        await closedChats.init();
        await repairClosedChats({
            store: closedChats,
            taskStore: store,
            instanceId: config.instanceId,
        });
        await store.repairMovedSessions(config.instanceId);
        await store.reconcileInterruptedSessions(config.instanceId, config.bootId);
        const sweptLogs = await store.sweepOrphanSessionLogs(closedChats.sessionIds());
        if (sweptLogs > 0) console.log(`Removed ${sweptLogs} orphaned session log(s)`);

        const flowStore = new FlowStore(config.flowsDir, config.flowRunsDir, config.instanceId);
        await flowStore.init();

        const notificationStore = new NotificationStore(config.notificationsFile);

        const ptyManager = new PtyManager({
            onInput: (sessionId, data) => sessionLifecycle.noteSessionInput(sessionId, data),
        });
        const gitService = new GitService();
        const fileWatcher = new FileWatcher();
        const settingsStore = new SettingsStore(config.settingsFile);
        const builtinActions = createBuiltinActions({ flowStore });
        const builtinActionRunner = createBuiltinActionRunner({
            builtinActions,
            settingsStore,
            onConversation: (run) => sessionLifecycle.noteHeadlessRun(run),
        });
        const trayStateTracker = new TrayStateTracker();

        const shells = await detectShells();
        const systemShellPath = resolveSystemShellPath(shells);
        const editors = await detectEditors();

        const router = new Router();
        const apiRouter = new ApiRouter();
        // Closed while the data folder moves, then until the restart.
        const dataDirGate = new DataDirGate();
        router.setGuard((type, run) =>
            isUngatedMessage(type) ? run() : dataDirGate.run(run, type),
        );
        apiRouter.setGuard(async (path, run) => {
            if (isUngatedApiPath(path)) return run();
            try {
                return await dataDirGate.run(run, path);
            } catch (error) {
                if (error instanceof DataDirChangingError) return errorResponse(error.message, 503);
                throw error;
            }
        });
        // Replaced by a graceful shutdown once the server is up.
        let requestRestart = (): void => {
            void stopUsageReads().finally(() => process.exit(BACKEND_RESTART_EXIT_CODE));
        };
        let requestShutdown = (_minimumMs?: number): void => {
            void stopUsageReads().finally(() => process.exit(0));
        };
        // By default one stray rejection ends the process, and with it every terminal and chat.
        process.on("unhandledRejection", (reason) => {
            console.error("Unhandled rejection:", reason);
        });
        // Installed before the server answers: a default signal exit would skip the cleanup.
        process.on("SIGINT", () => requestShutdown());
        if (process.platform !== "win32") {
            process.on("SIGTERM", () => requestShutdown());
        }
        // Simulator teardown runs after the SDK drain; while it does, a quitting app keeps waiting.
        let simTeardownActive = false;
        const agentTokenVerifier: {
            current?: (
                token: string,
            ) => { sessionId: string; owner: import("@taskflow/shared").SessionOwnerRef } | null;
        } = {};
        const devMobileLoopbackEnabled = process.env.TASKFLOW_DEV === "1";
        const mobileRefs: {
            tailscaleServe?: TailscaleServeService;
            mobileAuth?: MobileAuthService;
            sdkSessionManager?: SdkSessionManager;
            sessionLifecycle?: ReturnType<typeof createSessionLifecycle>;
            terminalViewers?: TerminalViewers;
        } = {};
        const isMobileEnabled = () =>
            Boolean(mobileRefs.tailscaleServe?.isActive()) || devMobileLoopbackEnabled;
        const mobileBroadcastFilter = createMobileBroadcastFilter(
            (sessionId) =>
                Boolean(mobileRefs.sessionLifecycle?.isSessionVisibleToMobileBroadcast(sessionId)),
            (clientId, sessionId) =>
                Boolean(mobileRefs.terminalViewers?.isAttached(clientId, sessionId)),
        );
        const server = createServer(
            router,
            config.port,
            apiRouter,
            cdpGateway,
            {
                token: apiToken,
                allowedOrigins: parseUiOrigins(process.env.TASKFLOW_UI_ORIGINS),
                verifyAgentToken: (token) => agentTokenVerifier.current?.(token) ?? null,
                tailscale: {
                    getActiveAuthority: () =>
                        mobileRefs.tailscaleServe?.getActiveAuthority() ?? null,
                    getProvisionalProbeAuthority: () =>
                        mobileRefs.tailscaleServe?.getProvisionalProbeAuthority() ?? null,
                },
                verifyMobileToken: (token) =>
                    mobileRefs.mobileAuth?.verifyBearerToken(token) ?? null,
                devMobileLoopbackEnabled,
            },
            { instanceId: config.instanceId, backendUid: config.backendUid },
            {
                shouldBroadcastToMobile: mobileBroadcastFilter,
                isMobileSessionDispatchAllowed: (mobileSessionId) =>
                    Boolean(mobileRefs.mobileAuth?.isSessionActive(mobileSessionId)),
                isMobileAccessAvailable: isMobileEnabled,
                simStreamGateway,
            },
        );
        const terminalViewers = createPtyViewers(ptyManager, server.broadcast);
        mobileRefs.terminalViewers = terminalViewers;
        const changeTracker = new ChangeTracker(gitService, server.broadcast);
        const wikiIndex = new WikiIndexService({
            onChange: (data) => server.broadcast({ type: MSG.WIKI_INDEX_CHANGED, payload: data }),
        });
        server.onConnect(() => changeTracker.sendCurrentStats());
        server.onDisconnect((clientId) => {
            void fileWatcher.releaseClient(clientId);
            terminalViewers.disconnect(clientId);
        });
        let serverPort = config.port;

        const mobileAuth = new MobileAuthService({
            sessionsFile: config.mobileSessionsFile,
            onRevokeDevice: (mobileSessionId) => {
                mobileRefs.sdkSessionManager?.revokeAgentTokensForMobileSession(mobileSessionId);
                server.disconnectByMobileSession(mobileSessionId);
            },
            onRevokeAll: () => {
                mobileRefs.sdkSessionManager?.revokeAllMobileAgentTokens();
                server.disconnectAllMobileSessions("revoked");
            },
        });
        await mobileAuth.init();
        mobileRefs.mobileAuth = mobileAuth;
        const pushKeys = createPushKeyStore({ account: config.backendUid });

        const tailscaleServe = new TailscaleServeService({
            ownershipFile: config.tailscaleOwnershipFile,
            identity: { instanceId: config.instanceId, backendUid: config.backendUid },
            getLocalPort: () => serverPort,
            onStatusChange: (status) => {
                server.broadcast({ type: MSG.MOBILE_STATUS_CHANGED, payload: status });
            },
            onDeactivated: () => {
                // Shutdown or Tailscale loss: pairings stay valid, phones reconnect later.
                server.disconnectAllMobileSessions("unavailable");
            },
        });
        mobileRefs.tailscaleServe = tailscaleServe;

        const sessionQueue = new KeyedQueue();
        /** What a session's end leaves to do, and nobody awaits. */
        const trackSessionWork = (work: Promise<void>): void => {
            dataDirGate.track(work, "Ending a session").catch((error: unknown) => {
                console.error("[session] Failed to finish ending a session:", error);
            });
        };
        const chatNamer = createChatNamer({
            findChat: (sessionId) => sessionLifecycle.findChat(sessionId),
            applyLabel: (sessionId, label) =>
                sessionLifecycle.applyGeneratedLabel(sessionId, label),
            taskStore: store,
            builtinActionRunner,
            track: (work) => dataDirGate.track(work, "Naming a chat"),
        });
        const chatDrafts = createChatDraftService({
            dir: config.chatDraftsDir,
            chatState: (sessionId) => sessionLifecycle.chatDraftState(sessionId),
            publish: chatDraftPublisher({
                broadcast: server.broadcast,
                isSessionMobileEligible: (sessionId) =>
                    sessionLifecycle.isSessionMobileEligible(sessionId),
            }),
        });
        const sessionLifecycle = createSessionLifecycle({
            apiToken,
            ptyManager,
            terminalViewers,
            taskStore: store,
            closedChats,
            chatDrafts,
            settingsStore,
            broadcast: server.broadcast,
            getPort: () => serverPort,
            detectedEditors: editors,
            trayStateTracker,
            sessionQueue,
            isMobileSessionActive: (mobileSessionId) => mobileAuth.isSessionActive(mobileSessionId),
            htmlRenderService,
            mediaSinkFor: (sessionId) =>
                createToolImageSink(mediaStore, sessionId, htmlRenderService.previewImages),
            chatNamer,
            track: trackSessionWork,
        });
        mobileRefs.sessionLifecycle = sessionLifecycle;
        await chatDrafts.init();
        // Of chats that were deleted or closed while this instance wasn't running.
        await store
            .knownSessionIds()
            .then((known) => chatDrafts.sweep(known))
            .catch((error: unknown) => {
                console.error("Failed to remove the unsent texts of closed chats:", error);
            });
        const claudeSdkStore = createClaudeSdkStore({
            dir: config.claudeSdkDir,
            instanceId: config.instanceId,
        });
        /** Other backends change the settings file too, so it is read before every use. */
        const useBuiltInClaudeSdk = async (): Promise<boolean> => {
            const { useBuiltInSdk } = (await settingsStore.get()).claude;
            claudeSdkStore.setUseBuiltIn(useBuiltInSdk);
            return useBuiltInSdk;
        };
        const viewedImages = createViewedImages({
            store: mediaStore,
            forbiddenRoots,
            sessionContext: (sessionId) => sessionLifecycle.getMediaSessionContext(sessionId),
        });
        // The attachment store needs the manager (uploadTarget), so it is built after it.
        const attachmentsRef: { current?: AttachmentStore } = {};
        // So does the notifier, which asks it whether an alert still stands.
        const pushNotifierRef: { current?: PushNotifier } = {};
        const secretFiles = createSecretFiles({ dir: config.secretsDir });
        const secretRequests = createSecretRequestService({
            files: secretFiles,
            // The manager calls the service, too, so it is built after it.
            chats: {
                openSecretRequest: (...args) => sdkSessionManager.openSecretRequest(...args),
                getSecretRequest: (...args) => sdkSessionManager.getSecretRequest(...args),
                changeSecretRequest: (...args) => sdkSessionManager.changeSecretRequest(...args),
                stopState: (sessionId) => sdkSessionManager.stopState(sessionId),
            },
            gate: dataDirGate,
            waitMs: (sessionId) => secretWaitMs(sdkSessionManager.agentTypeOf(sessionId)),
        });
        const sdkSessionManager = new SdkSessionManager({
            secretRequests: secretRequests.hooks,
            taskStore: store,
            trayStateTracker,
            broadcast: server.broadcast,
            sendToClient: server.sendToClient,
            sessionQueue,
            getLiveOrStartingOwner: (sessionId) =>
                sessionLifecycle.getLiveOrStartingOwner(sessionId),
            isMobileSessionActive: (mobileSessionId) => mobileAuth.isSessionActive(mobileSessionId),
            isSessionMobileEligible: (sessionId) =>
                sessionLifecycle.isSessionMobileEligible(sessionId),
            loadTranscript: (sessionId, callerCtx, build) =>
                sessionLifecycle.loadSdkTranscript(sessionId, callerCtx, build),
            onUserMessage: (sessionId, text) => chatNamer.noteMessage(sessionId, text),
            onFileRead: (sessionId, path) => {
                dataDirGate
                    .tryRun(() => viewedImages.keep(sessionId, path), "Keeping a viewed image")
                    ?.catch((error: unknown) => {
                        console.error(`Failed to keep an image chat ${sessionId} viewed:`, error);
                    });
            },
            onRequestOpened: (sessionId, request) =>
                pushNotifierRef.current?.requestOpened(sessionId, request),
            onUnseenOutcome: (sessionId, outcome) =>
                pushNotifierRef.current?.outcomeUnseen(sessionId, outcome),
            onConfigChosen: (sessionId, choice) => {
                dataDirGate
                    .track(
                        sessionLifecycle.rememberChosenConfig(sessionId, choice),
                        "Saving a chat's options",
                    )
                    .catch((error: unknown) => {
                        console.error(`Failed to save the options of chat ${sessionId}:`, error);
                    });
            },
            countDevServers: (sessionId) => devServerService.countServerCommands(sessionId),
            drivers: [
                new ClaudeSdkDriver({
                    sdkStore: claudeSdkStore,
                    useBuiltInSdk: useBuiltInClaudeSdk,
                    neverAskInBypass: async () =>
                        (await settingsStore.get()).claude.neverAskInBypass,
                    // Never to the store: a session that outlived an update runs the old CLI.
                    onCliVersion: (version) => providerUpdates.reportVersion("claude", version),
                }),
                new CodexAppServerDriver(),
                new AcpDriver("opencode"),
                new AcpDriver("kimi"),
                new AcpDriver("antigravity"),
            ],
            claimAttachments: (sessionId, ids, budget) => {
                const store = attachmentsRef.current;
                if (!store) return Promise.reject(new Error("Attachments are not ready"));
                return store.claim(sessionId, ids, budget);
            },
            resolveClaimedAttachments: (sessionId, ids) => {
                const store = attachmentsRef.current;
                if (!store) return Promise.reject(new Error("Attachments are not ready"));
                return store.resolveClaimed(sessionId, ids);
            },
            discardClaimedAttachments: (sessionId, ids) => {
                const store = attachmentsRef.current;
                if (!store) return Promise.resolve();
                return store.discardClaimed(sessionId, ids);
            },
            restorePendingAttachments: (sessionId, ids) => {
                const store = attachmentsRef.current;
                if (!store) return Promise.resolve();
                return store.restorePending(sessionId, ids);
            },
        });
        mobileRefs.sdkSessionManager = sdkSessionManager;
        sessionLifecycle.setSdkSessionManager(sdkSessionManager);
        const apnsClient = createApnsClient();
        const relayClient = createRelayClient();
        const pushNotifier = createPushNotifier({
            keyStore: pushKeys,
            client: apnsClient,
            relay: relayClient,
            auth: mobileAuth,
            isMobileEnabled,
            isVisibleToMobile: (sessionId) =>
                sessionLifecycle.isSessionVisibleToMobileBroadcast(sessionId),
            findSession: (sessionId) => sessionLifecycle.findSession(sessionId),
            taskStore: store,
            chats: sdkSessionManager,
        });
        pushNotifierRef.current = pushNotifier;
        agentTokenVerifier.current = (token) => sdkSessionManager.verifyAgentToken(token);
        router.setPrincipalGuard(
            createMobileWsGuard({
                taskStore: store,
                isMobileEnabled,
                // Every mobile request passes this guard, so it is where a pairing counts as used.
                isMobileSessionActive: (mobileSessionId) =>
                    mobileAuth.touchSession(mobileSessionId),
                isSessionMobileEligible: (sessionId) =>
                    sessionLifecycle.isSessionMobileEligible(sessionId),
                isTerminalMobileEligible: (sessionId) =>
                    sessionLifecycle.isTerminalMobileEligible(sessionId),
                noteActivity: (clientId) => terminalViewers.noteActivity(clientId),
            }),
        );
        server.onDisconnect((clientId) => {
            sdkSessionManager.releaseClient(clientId);
        });

        // One signer for media read URLs and attachment upload URLs.
        const mediaSigner = createPayloadSigner(
            readOrCreateMediaSigningKey(config.baseDir, config.instanceId),
        );
        const mediaHooks = mediaSessionHooks({
            lifecycle: sessionLifecycle,
            isMobileSessionActive: (mobileSessionId) => mobileAuth.isSessionActive(mobileSessionId),
            isMobileEnabled,
        });
        // Chat image uploads (ATTACHMENT_UPLOAD_CREATE, POST /api/media/upload).
        const attachments = createAttachmentStore({
            signer: mediaSigner,
            store: mediaStore,
            now: () => Date.now(),
            inSessionQueue: (sessionId, step) => sessionQueue.run(sessionId, step),
            uploadTarget: (sessionId, principal) =>
                sdkSessionManager.uploadGeneration(sessionId, principal),
            liveGeneration: (sessionId) => sdkSessionManager.liveGeneration(sessionId),
            mobileEligible: mediaHooks.mobileEligible,
            mobileEligibleSync: (sessionId) => sdkSessionManager.mobileEligibleSync(sessionId),
            mobilePairingActive: mediaHooks.mobilePairingActive,
        });
        // Pending uploads are rebuilt from disk before the server serves anything.
        await attachments.init();
        attachmentsRef.current = attachments;
        const attachmentSweep = setInterval(() => {
            void attachments.sweep().catch((error: unknown) => {
                console.error("Attachment sweep failed:", error);
            });
        }, ATTACHMENT_SWEEP_INTERVAL_MS);
        attachmentSweep.unref();
        const stopSecretSweep = secretFiles.start();
        const purgeClosedChats = () => {
            dataDirGate
                .tryRun(() => sessionLifecycle.purgeClosedChats(), "Deleting expired chats")
                ?.catch((error: unknown) => {
                    console.error("Failed to purge closed chats:", error);
                });
        };
        purgeClosedChats();
        const closedChatPurge = setInterval(purgeClosedChats, CLOSED_CHAT_PURGE_INTERVAL_MS);
        closedChatPurge.unref();

        // One instance mints (MEDIA_URL_CREATE) and redeems (/api/media).
        const mediaAccess = createMediaAccess({
            signer: mediaSigner,
            store: mediaStore,
            now: () => Date.now(),
            // config.baseDir is the config dir; the data dir moves independently of it.
            forbiddenRoots,
            ...mediaHooks,
            toolOutputImage: toolOutputImageLookup(mediaStore),
            viewedImage: viewedImages.lookup,
            attachment: (sessionId, attachmentId) => attachments.lookup(sessionId, attachmentId),
            ...devMediaUrlTtl(process.env),
        });

        const connectivityService = new ConnectivityService();
        // Awaited only before the scheduler starts, after the handshake.
        const connectivityReady = connectivityService.init();

        const scheduleStore = new ScheduleStore(config.schedulesFile);
        const schedulerService: SchedulerService = new SchedulerService({
            scheduleStore,
            checkCondition: async (schedule, signal) => {
                const project = await store.getProject(schedule.projectId);
                if (!project) throw new Error(`Project not found: ${schedule.projectId}`);
                return await runScheduleCondition(schedule.conditionScript ?? "", {
                    cwd: project.path,
                    shell: systemShellPath ?? undefined,
                    signal,
                    env: {
                        ...process.env,
                        PATH: buildShellPath(),
                        TASKFLOW_API_URL: backendHttpOrigin(serverPort),
                        TASKFLOW_API_TOKEN: apiToken,
                        TASKFLOW_PROJECT_ID: project.id,
                        TASKFLOW_SCHEDULE_ID: schedule.id,
                    },
                });
            },
            ...scheduleSessions({
                lifecycle: sessionLifecycle,
                track: trackSessionWork,
                shellPath: systemShellPath ?? undefined,
                onExit: (sessionId, exitCode) =>
                    schedulerService.handleSessionExit(sessionId, exitCode),
                onTurnFailed: (sessionId, error) =>
                    schedulerService.handleTurnFailed(sessionId, error),
                getActions: () => flowStore.getActions(),
                getSettings: () => settingsStore.get(),
            }),
            track: trackSessionWork,
            broadcast: server.broadcast,
            isOnline: () => connectivityService.isOnline,
            enabled: config.instanceId === "main",
            tryRun: (work) => dataDirGate.tryRun(work, "Starting schedules"),
        });

        async function logToTask(
            taskId: string,
            type: "info" | "warning",
            message: string,
        ): Promise<void> {
            try {
                await store.appendTaskLog(taskId, "system", type, message);
            } catch {
                // Best-effort logging
            }
        }

        const branches = createBranchService({ taskStore: store, git: gitService });
        const worktreeSetup = createWorktreeSetup({
            taskStore: store,
            gitService,
            branches,
            broadcast: server.broadcast,
            changeTracker,
            createSession: (opts) => sessionLifecycle.createSession(opts),
            ptyManager,
            systemShellPath,
            logToTask,
        });

        const titleGenerator = createTitleGenerator({
            taskStore: store,
            broadcast: server.broadcast,
            builtinActionRunner,
            createWorktree: worktreeSetup.createWorktreeForTask,
        });
        // Requests start these without awaiting them; the gate still waits for them.
        const generateTitle = (taskId: string, description: string, initCommand?: string) => {
            void dataDirGate.track(
                titleGenerator.generate(taskId, description, initCommand),
                "Naming a task",
            );
        };
        const createWorktree: typeof worktreeSetup.createWorktreeForTask = (...args) =>
            dataDirGate.track(worktreeSetup.createWorktreeForTask(...args), "Creating a worktree");

        // FlowRunner is referenced inside its own onExit callback — the closure captures the variable, not the value,
        // so `const` is safe here since the callback is only invoked later.
        const flowRunner: FlowRunner = new FlowRunner({
            flowStore,
            ...flowSessions({
                lifecycle: sessionLifecycle,
                track: trackSessionWork,
                shellPath: systemShellPath ?? undefined,
                onExit: (sessionId, exitCode) => flowRunner.handleSessionExit(sessionId, exitCode),
            }),
            track: trackSessionWork,
            broadcast: server.broadcast,
            getOwnerDescription: async (owner) => {
                if (owner.taskId) {
                    const task = await store.getTask(owner.taskId);
                    return task?.description ?? "";
                }
                if (owner.master) return "Master workspace";
                const projectId = owner.projectId;
                if (!projectId) return "";
                const project = await store.getProject(projectId);
                return project?.name ?? "";
            },
            isOwnerAbsent: async (owner) =>
                owner.master
                    ? false
                    : (await store.ownerRecordState(
                          owner.taskId ? { taskId: owner.taskId } : { projectId: owner.projectId },
                      )) === "absent",
        });

        const [recoveryTasks, recoveryProjects] = await Promise.all([
            store.listTasks(),
            store.listProjects(),
        ]);
        const recoverableFlowSessionIds = new Set(
            [
                ...recoveryTasks.flatMap((task) => task.sessions),
                ...recoveryProjects.flatMap((project) => project.sessions),
                ...store.getMasterSessions(),
            ]
                .filter(
                    (session) =>
                        session.instance === config.instanceId &&
                        session.state === "interrupted" &&
                        Boolean(session.nativeSessionId),
                )
                .map((session) => session.id),
        );
        await flowRunner.recoverInterruptedRuns(recoverableFlowSessionIds);
        sessionLifecycle.setRecoveredSessionResumeHandler((session) =>
            flowRunner.prepareInterruptedSessionResume(session),
        );
        sessionLifecycle.setRecoveredSessionExitHandler((_session, _owner, exitCode) => {
            trackSessionWork(flowRunner.handleSessionExit(_session.id, exitCode));
        });

        registerProjectHandlers(
            router,
            store,
            gitService,
            browserTabService,
            (sessionId) => {
                ptyManager.close(sessionId);
            },
            changeTracker,
            server.broadcast,
            (projectId, work, opts) => sessionLifecycle.withProjectRemoval(projectId, work, opts),
            simTabService,
            flowStore,
            flowRunner,
            wikiIndex,
        );
        registerTaskHandlers({
            router,
            store,
            browserTabService,
            simTabService,
            gitService,
            branches,
            broadcast: server.broadcast,
            closeSession: (sessionId) => {
                ptyManager.close(sessionId);
            },
            withTaskCascadeRemoval: (taskId, work, opts) =>
                sessionLifecycle.withTaskCascadeRemoval(taskId, work, opts),
            generateTitle,
            createWorktree: (taskId, nameSource, initCommand) => {
                createWorktree(taskId, nameSource, initCommand).catch((error: unknown) => {
                    console.error(`Failed to set up the worktree of task ${taskId}:`, error);
                });
            },
            flowStore,
            flowRunner,
            changeTracker,
        });
        registerAttributeHandlers({ router, store, broadcast: server.broadcast });
        const agents = await detectAgents();
        registerClosedChatHandlers({ router, closedChats, sessionLifecycle, terminalViewers });
        const restartResumeFile = new RestartResumeFile(config.restartResumeFile);
        // Left by a crash in the middle of a restart that never happened.
        await restartResumeFile.discardPending().catch((error: unknown) => {
            console.error("Failed to delete an unused list of chats to resume:", error);
        });
        const restartResumer = createRestartResumer({
            file: restartResumeFile,
            sessions: sessionLifecycle,
            chats: sdkSessionManager,
            projectIdOfTask: async (taskId) => (await store.getTask(taskId))?.projectId ?? null,
            notify: (notification) => notify(notificationStore, server.broadcast, notification),
        });
        await sessionLifecycle.retireStaleInternalChats();
        // Before the server listens, so that an early Resume already goes by the list.
        await restartResumer.load();
        await useBuiltInClaudeSdk();
        await claudeSdkStore.init(
            readVersion(agents.find(({ type }) => type === "claude")?.version ?? ""),
        );
        settingsStore.onUpdated(({ claude }) => claudeSdkStore.setUseBuiltIn(claude.useBuiltInSdk));
        registerChatDraftHandlers({ router, chatDrafts, sessionLifecycle });
        const listResuming = () =>
            restartResumer.unfinishedEntries().map(({ sessionId }) => sessionId);
        registerSessionHandlers({
            chatDrafts,
            router,
            ptyManager,
            terminalViewers,
            taskStore: store,
            sessionLifecycle,
            sdkSessionManager,
            mediaAccess,
            attachments,
            restartResumer,
            systemShellPath,
            secretRequests,
            broadcastService: createBroadcastService({
                chats: sdkSessionManager,
                listResuming,
                isMobileEligible: sessionLifecycle.isSessionMobileEligible,
                findLabel: async (sessionId) =>
                    (await sessionLifecycle.findSession(sessionId))?.session.label ?? null,
            }),
        });
        registerFileHandlers({
            router,
            fileWatcher,
            taskStore: store,
            broadcast: server.broadcast,
            changeTracker,
        });
        registerWikiHandlers({ router, taskStore: store, wikiIndex });
        registerGitHandlers({
            router,
            git: gitService,
            branches,
            taskStore: store,
            broadcast: server.broadcast,
            builtinActionRunner,
            changeTracker,
        });
        registerTypeScriptHandlers({
            router,
            taskStore: store,
        });
        registerSearchHandlers({
            router,
            taskStore: store,
        });

        const themeService = new ThemeService(config.themesDir);
        registerSettingsHandlers({
            router,
            settingsStore,
            broadcast: server.broadcast,
            dataDir: {
                baseDir: config.baseDir,
                current: config.dataDir,
                gate: dataDirGate,
                restartable: config.restartable,
                findBusyReason: async () => {
                    const unresolvedTeardowns =
                        await sessionLifecycle.recheckUnresolvedStartupTeardowns();
                    const sessions =
                        ptyManager.list().length + sdkSessionManager.activeSessionCount();
                    if (sessions > 0) {
                        return sessions === 1
                            ? "a session is running"
                            : `${sessions} sessions are running`;
                    }
                    if (restartResumer.isRunning()) {
                        return "chats are being resumed";
                    }
                    if (unresolvedTeardowns > 0) {
                        return unresolvedTeardowns === 1
                            ? "a session cleanup is still pending"
                            : `${unresolvedTeardowns} session cleanups are still pending`;
                    }
                    const runs = (await flowStore.getAllActiveRuns()).length;
                    if (runs > 0) {
                        return runs === 1 ? "a flow is running" : `${runs} flows are running`;
                    }
                    return null;
                },
                requestRestart: () => requestRestart(),
            },
        });
        registerThemeHandlers(router, themeService);
        registerScriptsHandlers(router, store);
        registerAgentCommandsHandlers({ router, taskStore: store, settingsStore });
        registerFlowHandlers({ router, flowStore, flowRunner, scheduleStore });
        registerBuiltinActionHandlers({ router, builtinActions });
        registerNotificationHandlers({
            router,
            notificationStore,
            broadcast: server.broadcast,
        });
        const devServerService = createDevServerService({
            scanner: createServerScanner(),
            resolveOwner: createServerOwnerLookup({
                getSessionOwner: sessionLifecycle.getSessionOwner,
                getClosedChatOwner: sessionLifecycle.getClosedChatOwner,
                getTask: async (id) => (await store.getTask(id)) ?? store.getArchived(id),
                getProject: (id) => store.getProject(id),
            }),
            isNeeded: () => server.clientCount() > 0 || sdkSessionManager.hasBackgroundCommands(),
            broadcast: server.broadcast,
            onChange: () => sdkSessionManager.devServersChanged(),
        });
        registerDevServerHandlers({ router, devServerService });
        const restartCoordinator = createRestartCoordinator({
            chats: sdkSessionManager,
            sessions: sessionLifecycle,
            scheduler: schedulerService,
            scheduleName: async (scheduleId) =>
                (await scheduleStore.getById(scheduleId))?.name ?? null,
            listDevServerPids: (sessionIds) => devServerService.listServerCommandPids(sessionIds),
            countDevServers: (sessionId) => devServerService.countServerCommands(sessionId),
            isProcessAlive: (pid) => processExists(pid),
            listTerminals: () => ptyManager.list(),
            gate: dataDirGate,
            resumer: restartResumer,
            file: restartResumeFile,
            startShutdown: () => requestShutdown(RESTART_REPLY_MS),
        });
        const providerUpdates = createProviderUpdateService({
            agents,
            createChecker: (hooks) =>
                createProviderChecker({
                    agents,
                    detectAgent,
                    resolvePlan: (agent) => resolveProviderPlan(agent),
                    nodeVersion: (path) => getRuntimeVersion(path, buildShellPath()),
                    ...hooks,
                }),
            lock: createUpdateLock(config.providerUpdateLockFile),
            runCommand: runUpdateCommand,
            logsDir: config.providerUpdateLogsDir,
            countLiveSessions: () => sessionLifecycle.countLiveSessionsByAgent(),
            tryRun: (work, label) => dataDirGate.tryRun(work, label),
            broadcast: server.broadcast,
        });
        const followClaude = async (cliVersion: string | undefined) => {
            await useBuiltInClaudeSdk();
            if (cliVersion) await claudeSdkStore.follow(cliVersion);
        };
        providerUpdates.onChecked(({ claude }) => {
            followClaude(claude).catch((error: unknown) => {
                console.error("[claude-sdk] Could not follow the Claude CLI:", error);
            });
        });
        const claudeSdkInfo = (): ClaudeSdkInfo => {
            const { version, builtIn } = claudeSdkStore.active();
            return { version, builtIn };
        };
        claudeSdkStore.onActiveChanged(() => {
            server.broadcast({ type: MSG.CLAUDE_SDK_INFO, payload: claudeSdkInfo() });
        });
        registerProviderUpdateHandlers({
            router,
            providerUpdates,
            claudeSdkInfo: async () => {
                await useBuiltInClaudeSdk();
                return claudeSdkInfo();
            },
        });
        usageLimitsService = createUsageLimitsService({
            getSettings: () => settingsStore.get(),
            readers: {
                claude: createClaudeReader({
                    queryFn: (args) => claudeSdkStore.active().query(args),
                }),
                codex: createCodexReader(),
                antigravity: createAntigravityReader(),
            },
            isInstalled: (agent) =>
                Bun.which(AGENT_CLI_COMMANDS[agent], { PATH: buildShellPath() }) !== null,
        });
        registerUsageLimitsHandlers({ router, usageLimitsService });
        registerBrowserHandlers({ router, browserTabService });
        registerSimHandlers({ router, simTabService });
        const generateScheduleName = createScheduleNameGenerator({ builtinActionRunner });

        registerScheduleHandlers({
            router,
            scheduleStore,
            schedulerService,
            flowStore,
            generateName: generateScheduleName,
        });

        const remoteAgentService = new RemoteAgentService({
            settingsStore,
            ptyManager,
            // Its restarts run off timers, outside any request the gate admits.
            sessionLifecycle: {
                createSession: (opts) =>
                    dataDirGate.run(
                        () => sessionLifecycle.createSession(opts),
                        "Starting the remote agent",
                    ),
            },
            broadcast: server.broadcast,
            agents,
            isOnline: () => connectivityService.isOnline,
        });
        registerRemoteAgentHandlers({ router, remoteAgentService });
        registerMobileHandlers({
            router,
            tailscaleServe,
            mobileAuth,
            connectedMobileSessionIds: () => server.connectedMobileSessionIds(),
            pushKeys,
            apnsClient,
            pushNotifier,
            getLocalPort: () => serverPort,
            devMobileLoopbackEnabled,
        });

        const runtimes = await detectRuntimes();

        registerApiRoutes({
            cdpGateway,
            cdpKeyFor: (tabId) => cdpKey(apiToken, tabId),
            apiRouter,
            taskStore: store,
            ptyManager,
            broadcast: server.broadcast,
            settingsStore,
            flowStore,
            flowRunner,
            gitService,
            branches,
            generateTitle,
            createWorktree,
            changeTracker,
            wikiIndex,
            agents,
            sessionLifecycle,
            schedulerService,
            trayStateTracker,
            notificationStore,
            browserTabService,
            simTabService,
            scheduleStore,
            shells,
            systemShellPath,
            runtimes,
            editors,
            generateScheduleName,
            remoteAgentService,
            withTaskCascadeRemoval: (taskId, work, opts) =>
                sessionLifecycle.withTaskCascadeRemoval(taskId, work, opts),
            withProjectRemoval: (projectId, work, opts) =>
                sessionLifecycle.withProjectRemoval(projectId, work, opts),
            isSendingHeld: () => sdkSessionManager.isSendingHeld(),
            restartResumer,
            restartCoordinator,
            requestShutdown: () => requestShutdown(),
            isShutdownSignaling: () => sessionLifecycle.isShutdownSignaling() || simTeardownActive,
            mobileAuth,
            connectedMobileSessionIds: () => server.connectedMobileSessionIds(),
            chats: sdkSessionManager,
            mediaAccess,
            htmlRenderService,
            secretRequests,
            usageLimitsService,
            agentMessages: createAgentMessageService({
                chats: sdkSessionManager,
                ptyManager,
                trayStateTracker,
                taskStore: store,
                findSession: sessionLifecycle.findSession,
                listResuming,
            }),
            attachments,
        });

        registerSystemHandlers({
            router,
            editors,
            homedir: homedir(),
            schedulerEnabled: config.instanceId === "main",
            hostname: hostname(),
            protocolVersion: PROTOCOL_VERSION,
            backendUid: config.backendUid,
            os: process.platform,
            mobileProtocol: {
                current: MOBILE_PROTOCOL_VERSION,
                minSupported: MOBILE_PROTOCOL_MIN_SUPPORTED,
            },
        });
        // Broadcast on every connect and disconnect as well, but a client
        // cannot hear the broadcast announcing its own arrival, so it asks
        // once on startup and follows the broadcasts after that.
        router.register(MSG.SYSTEM_CLIENTS, async (): Promise<SystemClientsEvent> => ({
            count: server.clientCount(),
        }));
        router.register(MSG.SHELLS_LIST, async () => ({
            shells,
            systemShellPath,
        }));
        router.register(MSG.RUNTIMES_LIST, async () => ({ runtimes }));
        router.register(MSG.AGENTS_LIST, async () => ({ agents }));
        registerAgentDiscoveryHandlers({
            router,
            taskStore: store,
            settingsStore,
            fetchCodexModels,
        });
        router.register(MSG.OPENCODE_MODELS, async () => ({
            models: await fetchOpenCodeModels(),
        }));
        router.register(MSG.PI_MODELS, () => fetchPiModels());
        router.register(MSG.KIMI_MODELS, async () => ({
            models: await fetchKimiModels(),
        }));
        router.register(MSG.ANTIGRAVITY_MODELS, async () => ({
            models: await fetchAntigravityModels(),
        }));
        router.register(MSG.CONNECTIVITY_STATUS, async () => ({
            online: connectivityService.isOnline,
        }));
        router.register(MSG.CONNECTIVITY_RECHECK, async () => ({
            online: await connectivityService.refresh(),
        }));

        connectivityService.onChange((online) => {
            server.broadcast({
                type: MSG.CONNECTIVITY_STATUS_CHANGED,
                payload: { online },
            });
            if (online) {
                if (config.instanceId === "main") {
                    void dataDirGate.tryRun(
                        () => schedulerService.resumeDeferred(),
                        "Starting schedules",
                    );
                }
                if (config.instanceId === "main") {
                    void remoteAgentService.retryAutoStartIfEnabled();
                }
            }
        });

        console.log(`Detected shells: ${shells.map((s) => s.name).join(", ") || "none"}`);
        console.log(
            `Detected runtimes: ${runtimes.map((r) => r.name + " " + r.version).join(", ") || "none"}`,
        );
        console.log(
            `Detected agents: ${
                agents
                    .filter((a) => a.available)
                    .map((a) => a.type + " " + a.version)
                    .join(", ") || "none"
            }`,
        );

        await browserTabService.init();
        // Requests are served a moment before the shutdown below exists; they wait for it.
        const shutdownReady =
            Promise.withResolvers<(exitCode?: number, minimumMs?: number) => Promise<void>>();
        requestShutdown = (minimumMs) => {
            void shutdownReady.promise.then((shutdown) => shutdown(0, minimumMs));
        };
        const startedServer = await server.start();
        serverPort = startedServer.port;
        stop = startedServer.stop;

        await writePortHandshake(config.portFile, startedServer.port, apiToken);
        await writeInstancePortFile(config.instancePortFile, startedServer.port);
        advertisedPort = startedServer.port;
        console.log(`Taskflow backend running on port ${startedServer.port}`);
        console.log(`Detected editors: ${editors.map((e) => e.name).join(", ") || "none"}`);

        const initialSettings = await settingsStore.get();
        let network = initialSettings.network;

        const advertiser = createAdvertiser({
            payload: () => ({
                v: 1 as const,
                protocolVersion: PROTOCOL_VERSION,
                instanceId: config.instanceId,
                hostname: hostname(),
                // Clamped here as well as in the Settings input, because
                // `settings.json` is a file a user can edit and this is the
                // last point before the bytes go on the wire. Over the cap the
                // announcement is unparsable and this backend silently
                // disappears from every other machine's menu.
                displayName: (network.displayName.trim() || hostname()).slice(
                    0,
                    DISCOVERY_MAX_DISPLAY_NAME,
                ),
                port: startedServer.port,
                appVersion: APP_VERSION,
                os: process.platform,
                backendUid: config.backendUid,
            }),
        });

        // The setting is a switch, not a boot flag: toggling it in Settings has
        // to start or stop the beacon without a restart, and the next announce
        // has to pick up a renamed backend. `payload` is called per announce,
        // so keeping `network` current is all the rename needs.
        async function applyNetworkSettings(next: NetworkSettings): Promise<void> {
            network = next;
            if (next.discoverable) await advertiser.start();
            else advertiser.stop();
        }

        await applyNetworkSettings(network);
        // Reconcile Tailscale Serve strictly AFTER server.start() binds serverPort.
        void tailscaleServe.reconcile(initialSettings.mobileAccess, startedServer.port);
        settingsStore.onUpdated((settings) => {
            void applyNetworkSettings(settings.network);
            void tailscaleServe.reconcile(settings.mobileAccess, serverPort);
        });

        // Installed before the connectivity wait, which can outlast a quit.
        let shuttingDown = false;
        const shutdown = async (exitCode = 0, minimumMs = 0) => {
            if (shuttingDown) return;
            shuttingDown = true;
            restartCoordinator.onShutdownRequest();
            // No session can start any more; an overdue schedule stays due for the next start.
            schedulerService.setHeld(true);
            const minimumPassed = Bun.sleep(minimumMs);
            providerUpdates.dispose();
            devServerService.dispose();
            pushNotifier.dispose();
            apnsClient.dispose();
            relayClient.dispose();
            remoteAgentService.dispose();
            // Immediately clear Tailscale authority & disconnect mobile WebSockets synchronously,
            // and run bounded Serve teardown in parallel with session shutdown so a hung tailscaled
            // never blocks Electron's 5s graceful quit deadline.
            const tailscaleShutdown = tailscaleServe.shutdown(1_500).catch((error: unknown) => {
                console.error("Failed to shut down Tailscale Serve:", error);
            });
            const usageReadsStopped = stopUsageReads();
            try {
                await sessionLifecycle.prepareForShutdown();
            } catch (error) {
                console.error("Failed to persist interrupted sessions during shutdown:", error);
            }
            // A send that the stop cut off has emptied its draft by now, or is about to.
            await chatDrafts.stop();
            await Promise.race([
                restartCoordinator.onSessionsStopped().catch((error: unknown) => {
                    console.error("Failed to update the list of chats to resume:", error);
                }),
                Bun.sleep(RESTART_LIST_TIMEOUT_MS),
            ]);
            htmlRenderService.previewImages?.dispose();
            connectivityService.shutdown();
            schedulerService.shutdown();
            clearInterval(attachmentSweep);
            clearInterval(closedChatPurge);
            stopSecretSweep();
            changeTracker.dispose();
            ptyManager.closeAll();
            simTeardownActive = true;
            try {
                await simTabService.closeAll();
            } finally {
                simTeardownActive = false;
            }
            await sessionLifecycle.drainSessionOutput();
            await Promise.allSettled([
                tailscaleShutdown,
                usageReadsStopped,
                fileWatcher.stopAll(),
                wikiIndex.stopAll(),
                mobileAuth.flush(),
                minimumPassed,
            ]);
            advertiser.stop();
            await releaseInstancePort(config.instancePortFile, startedServer.port, stop);
            process.exit(exitCode);
        };
        // A short delay lets the reply that announced the restart reach the client.
        requestRestart = () => {
            setTimeout(() => void shutdown(BACKEND_RESTART_EXIT_CODE), 300);
        };
        shutdownReady.resolve(shutdown);
        providerUpdates.start();

        // An early shutdown has paused it already.
        restartResumer.start().catch((error: unknown) => {
            console.error("Failed to resume the chats after a restart:", error);
        });

        // Initialize scheduler after server is running
        await connectivityReady;
        if (shuttingDown) return;
        await schedulerService.init();

        // Auto-start remote agent if enabled
        if (config.instanceId === "main") {
            void remoteAgentService.autoStartIfEnabled();
        }

        // Register projects for change tracking
        const initialProjects = await store.listProjects();
        for (const project of initialProjects) {
            if (project.locationValid !== false) {
                changeTracker.track(project.id, project.path);
            }
        }

        // Register worktree tasks for change tracking
        const allTasks = await store.listTasks();
        for (const task of allTasks) {
            if (task.worktree.enabled && task.worktree.path && !task.parentId) {
                changeTracker.track(task.id, task.worktree.path);
            }
        }
        // Dev instances share the task store; only one backend may finish a setup.
        if (config.instanceId === "main") {
            // Skipped once a data folder change has begun; the restart resumes them.
            dataDirGate
                .tryRun(() => worktreeSetup.resumePendingWorktrees(), "Creating worktrees")
                ?.catch((error: unknown) => {
                    console.error("Failed to resume pending worktree setups:", error);
                });
        }
    } catch (error) {
        await stopUsageReads();
        if (advertisedPort !== undefined) {
            await releaseInstancePort(config.instancePortFile, advertisedPort, stop);
        } else {
            stop?.();
        }
        throw error;
    }
}

(process.argv.includes("mcp-stdio-bridge") ? runMcpStdioBridge() : main()).catch(
    (error: unknown) => {
        console.error(error);
        process.exit(1);
    },
);
