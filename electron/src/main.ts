import {
    app,
    BrowserWindow,
    clipboard,
    crashReporter,
    dialog,
    nativeTheme,
    Notification,
    powerMonitor,
    session,
} from "electron";
import { freemem, homedir, release, totalmem, userInfo } from "os";
import { join } from "path";

import { createRegistry, createTunnelManager } from "@taskflow/shared/remote";

import {
    startBackend,
    cleanupBackendArtifacts,
    getBackendPort,
    setBackendPort,
    setBackendToken,
    getBackendToken,
    getBackendStderrBuffer,
    hasBackendExited,
    stopBackendGracefully,
    getUIDevServerURL,
    getUIPath,
} from "./backend-manager";
import { createBeforeQuitCoordinator } from "./backend-shutdown";
import {
    initWindowManager,
    createWindow,
    showMainWindow,
    hideDockIcon,
    getMainWindow,
    getWindowSavePromise,
    clearWindowSavePromise,
    saveWindowState,
} from "./window-manager";
import {
    initTrayManager,
    setupMenuBarTray,
    startTrayStatePolling,
    stopTrayStatePolling,
    setRendererTrayState,
    onWindowClosed as trayOnWindowClosed,
    updateTrayIcon,
} from "./tray-manager";
import {
    initAppMenu,
    buildAppMenu,
    setShowArchiveChecked,
    setShowArchivedProjectsChecked,
    setCompactSidebarChecked,
    setFileExplorerChecked,
    setTaskInfoChecked,
    setBroadcastEnabled,
    setWordWrapChecked,
} from "./app-menu";
import {
    initAutoUpdater,
    clearUpdaterCache,
    setupAutoUpdater,
    skipInstallOnQuit,
} from "./auto-updater";
import { relaunchOptions, UPDATE_INSTALL_FAILED_ARG } from "./relaunch-options";
import { createRestartWait } from "./restart-wait";
import { createUiCrash } from "./ui-crash";
import { createWindowFreeze, NOTHING_UNSAVED } from "./window-freeze";
import { installRemoteWakeup } from "./remote-wakeup";
import {
    createNotificationPoller,
    fetchBackendNotifications,
    type NotificationClickPayload,
} from "./notification-poller";
import { registerIpcHandlers } from "./ipc-handlers";
import { createLoginItem } from "./login-item";
import { createBackendFetch } from "./backend-fetch";
import { backendOrigin } from "./backend-url";
import { LOCAL_BACKEND_ID, listAttachedBackends } from "./attached-backends";
import * as browserHost from "./browser-host";
import { devUserDataPath } from "./dev-user-data";
import { configureTouchIdWebAuthn, handleWebAuthnAccountSelection } from "./webauthn";

declare const BUILD_GIT_BRANCH: string;

let disposeRemoteWakeup: (() => void) | undefined;
let confirmBeforeExit = false;
let exitConfirmed = false;
let relaunching = false;
let lastKeyPressAt = 0;
let devBranch: string | null = null;
/** A notification click that reopened the window; its renderer takes it once subscribed. */
let pendingNotificationClick: NotificationClickPayload | null = null;

nativeTheme.themeSource = "dark";
app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
app.commandLine.appendSwitch("remote-debugging-port", "0");
app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");

// --- Dev mode setup ---

if (process.env.TASKFLOW_DEV) {
    devBranch = BUILD_GIT_BRANCH;
    app.setName(`Taskflow Dev (${devBranch})`);
    app.setPath("userData", devUserDataPath(process.env, homedir(), devBranch));
}

// Keeps a dump of every process that crashes. Nothing is sent anywhere.
crashReporter.start({ uploadToServer: false });

// --- Single instance lock ---

let singleInstanceAcquired = true;
if (devBranch) {
    // Dev mode: skip single-instance lock to allow multiple dev instances
    // from different branches. Each dev instance already has isolated userData.
} else {
    const gotLock = app.requestSingleInstanceLock();
    if (!gotLock) {
        singleInstanceAcquired = false;
        app.quit();
    } else {
        app.on("second-instance", () => {
            void showMainWindow();
        });
    }
}

// --- Initialize modules ---

const backendFetch = createBackendFetch({
    tokenFor: (origin) =>
        getAttachedBackends().find((entry) => new URL(entry.origin).origin === origin)?.token ??
        null,
});

initWindowManager({
    backendFetch,
    getBackendPort,
    getUIDevServerURL,
    getUIPath,
    onWindowClosed: () => {
        pendingNotificationClick = null;
        windowFreeze.windowClosed();
        restartWait.setUnsaved(NOTHING_UNSAVED);
        trayOnWindowClosed();
        // The browser host's park window keeps "window-all-closed" from firing; with no
        // windows left it fires by itself.
        const windows = BrowserWindow.getAllWindows();
        if (windows.length > 0 && windows.every(browserHost.isParkWindow)) {
            onAllAppWindowsClosed();
        }
    },
    onKeyPress: () => {
        lastKeyPressAt = Date.now();
    },
    onRendererGone: (details) => void uiCrash.rendererGone(details),
    onPageError: (text) => uiCrash.consoleError(text),
});

const uiCrash = createUiCrash({
    logFile: join(app.getPath("userData"), "ui-crashes.log"),
    describe: () => {
        const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
        return [
            `Version: ${app.getVersion()} (Electron ${process.versions.electron}, ${process.platform} ${release()} ${process.arch})`,
            `Running for: ${Math.round(process.uptime() / 60)} min`,
            `Memory: ${gb(freemem())} of ${gb(totalmem())} free, not counting caches`,
            `Crash dumps: ${app.getPath("crashDumps")}`,
        ];
    },
    reload: () => getMainWindow()?.webContents.reload(),
    askToReload: async (report) => {
        for (;;) {
            const { response } = await showMessage({
                type: "error",
                message: "Taskflow's window keeps crashing",
                detail: `Your agents are still running.\n\n${report}`,
                buttons: ["Reload", "Copy Report", "Not Now"],
                defaultId: 0,
                cancelId: 2,
            });
            if (response !== 1) return response === 0;
            await clipboard.writeText(report);
        }
    },
    now: () => Date.now(),
});

initTrayManager({
    backendFetch,
    getMainWindow,
    getAttachedBackends,
    showMainWindow,
    getDevBranch: () => devBranch,
    quit: () => app.quit(),
});

const updateController = initAutoUpdater({
    getMainWindow,
    buildAppMenu,
    setExitConfirmed: (value) => {
        exitConfirmed = value;
    },
    onInstallFailed: () => restartWait.installFailed(),
    onAppImageRenamed: (path) => loginItem.follow(path),
});

const windowFreeze = createWindowFreeze({
    getWindow: getMainWindow,
    saveBounds: saveWindowState,
});

const restartWait = createRestartWait({
    fetchBackend: async (path, init) => {
        const port = getBackendPort();
        if (port === null) throw new Error("The backend isn't running");
        return backendFetch(backendOrigin(port), path, init);
    },
    freezeWindow: windowFreeze.freeze,
    releaseWindow: windowFreeze.release,
    stopBackend: stopBackendGracefully,
    backendExited: hasBackendExited,
    canInstall: updateController.canInstall,
    install: updateController.install,
    relaunch,
    confirmUnresponsive: async () => {
        // Not on the window: it doesn't answer.
        const { response } = await dialog.showMessageBox({
            type: "warning",
            message: "The Taskflow window isn't responding. Unsaved changes may be lost.",
            buttons: ["Restart anyway", "Cancel"],
            defaultId: 1,
            cancelId: 1,
        });
        return response === 0;
    },
    publish: (view) => {
        getMainWindow()?.webContents.send("restart-view", view);
        if (view.phase === menuPhase) return;
        menuPhase = view.phase;
        buildAppMenu();
    },
    lastKeyPressAt: () => lastKeyPressAt,
    now: () => Date.now(),
    schedule: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
    },
});
let menuPhase = restartWait.getView().phase;

initAppMenu({
    getMainWindow,
    updateController,
    isRestarting: () => restartWait.getView().phase !== "idle",
    beginUpdate: () => void restartWait.begin("update"),
    askToRestart: () => void askToRestart(),
    showRestartWait: () => {
        void showMainWindow().then(() => getMainWindow()?.webContents.send("open-restart-dialog"));
    },
});

async function askToRestart(): Promise<void> {
    const { response } = await showMessage({
        type: "question",
        message: "Restart Taskflow?",
        detail: "Chats finish their current turn first, then resume by themselves.",
        buttons: ["Restart", "Cancel"],
        defaultId: 0,
        cancelId: 1,
    });
    if (response === 0) await restartWait.begin("restart");
}

/** Quits and starts the app again. */
function relaunch({ installFailed } = { installFailed: false }): void {
    exitConfirmed = true;
    // Each call would start one more instance.
    if (!relaunching) {
        relaunching = true;
        skipInstallOnQuit();
        app.relaunch(relaunchOptions(process.argv, process.env, installFailed));
    }
    app.quit();
}

/** On the main window if it can be seen: on a hidden one nobody would answer. */
function showMessage(options: Electron.MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
    const mainWindow = getMainWindow();
    return mainWindow?.isVisible()
        ? dialog.showMessageBox(mainWindow, options)
        : dialog.showMessageBox(options);
}

// Created here so the IPC handlers can hold it; nothing is read or bound until
// `init()` runs in `whenReady`. `userData` is final by now (dev mode sets it above).
const tunnels = createTunnelManager();
const registry = createRegistry({
    file: join(app.getPath("userData"), "backends.json"),
    defaultUser: userInfo().username,
    openTunnel: tunnels.openTunnel,
    closeTunnel: tunnels.closeTunnel,
    rekeyTunnel: tunnels.rekeyTunnel,
    readRemotePort: tunnels.readRemotePort,
    readRemoteToken: tunnels.readRemoteToken,
    adoptMovedHost: tunnels.adoptMovedHost,
    fetchHostKeyFingerprint: tunnels.fetchHostKeyFingerprint,
    trustHostKey: tunnels.trustHostKey,
    forgetScannedHostKey: tunnels.forgetScannedHostKey,
});

function getAttachedBackends() {
    return listAttachedBackends(getBackendPort(), getBackendToken(), registry.attached());
}

const notificationPoller = createNotificationPoller({
    getAttachedBackends,
    keepsAttachment: (id) => id === LOCAL_BACKEND_ID || registry.attachedRecordIds().includes(id),
    fetchNotifications: (origin) => fetchBackendNotifications(backendFetch, origin),
    notify: (notification, backendId) => {
        const desktopNotification = new Notification({
            title: "Taskflow",
            body: notification.message,
        });
        desktopNotification.on("click", () => {
            // Project, task and session ids do not say which machine to navigate on.
            const id = backendId();
            void openNotification(
                id === null
                    ? null
                    : {
                          id: notification.id,
                          backendId: id,
                          projectId: notification.projectId,
                          sessionId: notification.sessionId,
                          taskId: notification.taskId,
                      },
            );
        });
        // Since Electron 42 (UNNotification), unsigned builds get `failed` instead of a banner.
        desktopNotification.on("failed", (_event, error) => {
            console.warn("Desktop notification failed:", error);
        });
        desktopNotification.show();
    },
});

/** Brings the window back (macOS keeps running without one) and opens the notification. */
async function openNotification(payload: NotificationClickPayload | null): Promise<void> {
    const hadWindow = getMainWindow() !== null;
    await showMainWindow();
    const mainWindow = getMainWindow();
    if (!payload || !mainWindow) return;
    // A window opened just now has no renderer listening yet.
    if (hadWindow) mainWindow.webContents.send("notification-clicked", payload);
    else pendingNotificationClick = payload;
}

const loginItem = createLoginItem({
    app,
    platform: process.platform,
    env: process.env,
    home: homedir(),
    execPath: process.execPath,
});

registerIpcHandlers({
    backendFetch,
    getBackendToken,
    getMainWindow,
    getBackendPort,
    registry,
    tunnels,
    setRendererTrayState,
    updateTrayIcon,
    setShowArchiveChecked,
    setShowArchivedProjectsChecked,
    setCompactSidebarChecked,
    setFileExplorerChecked,
    setTaskInfoChecked,
    setBroadcastEnabled,
    setWordWrapChecked,
    setConfirmBeforeExit: (value) => {
        confirmBeforeExit = value;
    },
    loginItem,
    updateController,
    restartWait,
    windowFreeze,
    uiCrash,
    takePendingNotificationClick: () => {
        const payload = pendingNotificationClick;
        pendingNotificationClick = null;
        return payload;
    },
});

/** Asks which passkey to sign in with. Returns the account index, or `null` for Cancel. */
async function chooseWebAuthnAccount(
    relyingPartyId: string,
    labels: string[],
): Promise<number | null> {
    const { response } = await showMessage({
        type: "question",
        message: "Choose a passkey",
        detail: `Sign in to ${relyingPartyId} as:`,
        buttons: [...labels, "Cancel"],
        cancelId: labels.length,
        defaultId: 0,
        noLink: true,
    });
    return response < labels.length ? response : null;
}

/** Touch ID passkeys for browser tabs; before any tab view exists. */
function setUpWebAuthn(): void {
    const touchIdReady = configureTouchIdWebAuthn({
        platform: process.platform,
        isPackaged: app.isPackaged,
        configure: (o) => app.configureWebAuthn(o),
        warn: (m, e) => console.warn(m, e),
    });
    if (!touchIdReady) return;
    session
        .fromPartition(browserHost.BROWSER_PARTITION)
        .on("select-webauthn-account", (_event, details, callback) => {
            void handleWebAuthnAccountSelection(details, callback, chooseWebAuthnAccount, (m, e) =>
                console.warn(m, e),
            );
        });
}

// --- App lifecycle ---

if (singleInstanceAcquired) {
    void app.whenReady().then(async () => {
        setUpWebAuthn();
        disposeRemoteWakeup = installRemoteWakeup({
            source: powerMonitor,
            notify: () => getMainWindow()?.webContents.send("remote-resume"),
        });
        try {
            // Its stores keep the folder they opened with, so a data folder change
            // ends in a relaunch that reopens them all on the new one.
            const { port, token } = await startBackend(devBranch, restartWait.dataFolderChanged);
            setBackendPort(port);
            setBackendToken(token);
            await browserHost.initBrowserHost({ getBackendPort, getMainWindow, backendFetch });
            console.log(`Backend started on port ${port}`);
            // Main does not redial persisted records: the renderer does, through
            // `attachedRecordIds()`, because only it can finish the handshake.
            await registry.init();
            startTrayStatePolling();
            notificationPoller.start();
            await createWindow();
            buildAppMenu();
            setupMenuBarTray();
            if (process.argv.includes(UPDATE_INSTALL_FAILED_ARG)) {
                void showMessage({
                    type: "warning",
                    message: "The update couldn't be installed.",
                    detail: "Taskflow is running the previous version and will offer the update again.",
                });
            }
            loginItem.follow();
            await clearUpdaterCache();
            setupAutoUpdater();
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const stderr = getBackendStderrBuffer().trim();
            const detail = stderr ? `${message}\n\nBackend output:\n${stderr}` : message;
            console.error("Failed to start backend:", err);
            dialog.showErrorBox("Taskflow failed to start", detail);
            app.quit();
        }
    });
}

function onAllAppWindowsClosed(): void {
    if (process.platform !== "darwin") {
        app.quit();
        return;
    }

    hideDockIcon();
}

app.on("window-all-closed", onAllAppWindowsClosed);

app.on("activate", () => {
    void showMainWindow();
});

const handleBeforeQuit = createBeforeQuitCoordinator({
    confirmQuit: () => {
        if (!confirmBeforeExit || exitConfirmed) return true;
        // Quits by itself as soon as it can.
        if (restartWait.getView().phase === "restarting") return true;
        const mainWindow = getMainWindow();
        const result = mainWindow
            ? dialog.showMessageBoxSync(mainWindow, {
                  type: "question",
                  buttons: ["Quit", "Cancel"],
                  defaultId: 0,
                  cancelId: 1,
                  title: "Quit Taskflow?",
                  message: "Are you sure you want to quit Taskflow?",
              })
            : dialog.showMessageBoxSync({
                  type: "question",
                  buttons: ["Quit", "Cancel"],
                  defaultId: 0,
                  cancelId: 1,
                  title: "Quit Taskflow?",
                  message: "Are you sure you want to quit Taskflow?",
              });
        if (result === 1) {
            return false;
        }
        exitConfirmed = true;
        return true;
    },
    allowQuit: restartWait.allowQuit,
    cleanup: async () => {
        disposeRemoteWakeup?.();
        disposeRemoteWakeup = undefined;
        stopTrayStatePolling();
        notificationPoller.stop();
        // Windows close after `before-quit`, so their own save would reach a stopped backend,
        // and Windows quits need HTTP graceful shutdown so SDK sessions drain before exit.
        const savePromise = saveWindowState() ?? getWindowSavePromise();
        if (savePromise) {
            try {
                await savePromise;
            } catch {
                // Ignore save errors during quit.
            } finally {
                clearWindowSavePromise();
            }
        }
        registry.stop();
        tunnels.closeAllTunnels();
        // Shut down hosted browser views and parkWindow during confirmed quit so
        // mainWindow's close handler cannot recreate a hidden parkWindow mid-exit.
        browserHost.shutdown();
        // An installer must not replace a backend that still runs.
        if (!(await stopBackendGracefully())) skipInstallOnQuit();
        await cleanupBackendArtifacts();
    },
    quit: () => {
        app.quit();
    },
});

if (singleInstanceAcquired) {
    app.on("before-quit", handleBeforeQuit);
}
