import type { BackendFetch } from "./backend-fetch";
import { app, BrowserWindow, screen } from "electron";
import { join, resolve } from "path";
import { fileURLToPath } from "url";
import { backendOrigin } from "./backend-url";
import * as browserHost from "./browser-host";
import { isNavigableScheme } from "./browser-host/permission-policy";
import { openExternalUrl } from "./external-url";

interface SavedWindowBounds {
    x?: number;
    y?: number;
    width: number;
    height: number;
    isMaximized: boolean;
}

interface WindowManagerDeps {
    backendFetch: BackendFetch;
    getBackendPort: () => number | null;
    getUIDevServerURL: () => string | undefined;
    getUIPath: () => string;
    onWindowClosed: () => void;
    onKeyPress: () => void;
    onRendererGone: (details: Electron.RenderProcessGoneDetails) => void;
    /** An error in the page's console. */
    onPageError: (text: string) => void;
}

let mainWindow: BrowserWindow | null = null;
let windowCreation: Promise<void> | null = null;
let lastNonMaximizedBounds: Electron.Rectangle | null = null;
let windowSavePromise: Promise<Response | undefined> | null = null;
let deps: WindowManagerDeps;

function initWindowManager(d: WindowManagerDeps): void {
    deps = d;
    // Browser tabs have contents of their own.
    app.on("web-contents-created", (_event, contents) => {
        contents.on("before-input-event", (_inputEvent, input) => {
            if (input.type === "keyDown") deps.onKeyPress();
        });
        if (contents.getType?.() === "webview") {
            const guardWebviewNav = (event: { preventDefault(): void }, url: string) => {
                if (isNavigableScheme(url)) return;
                event.preventDefault();
                console.warn("Refused webview navigation to a non-web scheme", url);
            };
            contents.on("will-navigate", (event, url) => guardWebviewNav(event, url));
            contents.on("will-frame-navigate", (event) => guardWebviewNav(event, event.url));
            contents.on("will-redirect", (event, url) => guardWebviewNav(event, url));
            contents.setWindowOpenHandler(({ url }) => {
                if (isNavigableScheme(url)) {
                    openExternalUrl(url).catch((error: unknown) => {
                        console.error("Could not open a link in the system browser", error);
                    });
                }
                return { action: "deny" };
            });
        }
    });
}

async function fetchSavedLayout(): Promise<SavedWindowBounds | null> {
    const port = deps.getBackendPort();
    if (!port) return null;
    try {
        // A hung backend must not keep the window, and with it a waiting restart, out of reach.
        const res = await deps.backendFetch(backendOrigin(port), "/api/settings", {
            signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) return null;
        const settings = (await res.json()) as { layout?: { window?: SavedWindowBounds } };
        return settings.layout?.window ?? null;
    } catch {
        return null;
    }
}

function validateBounds(
    bounds: SavedWindowBounds,
): { x: number; y: number; width: number; height: number } | null {
    if (bounds.x == null || bounds.y == null) return null;
    const width = Math.max(bounds.width, 800);
    const height = Math.max(bounds.height, 600);
    const rect = { x: bounds.x, y: bounds.y, width, height };
    const display = screen.getDisplayMatching(rect);
    const { x: dx, y: dy, width: dw, height: dh } = display.workArea;

    const overlapX = Math.min(rect.x + rect.width, dx + dw) - Math.max(rect.x, dx);
    const overlapY = Math.min(rect.y + rect.height, dy + dh) - Math.max(rect.y, dy);
    if (overlapX < 100 || overlapY < 100) return null;

    return rect;
}

/**
 * Opens the main window unless it is open or opening. Callers overlapping the
 * settings fetch share one window instead of each building their own.
 */
function createWindow(): Promise<void> {
    if (mainWindow) return Promise.resolve();
    windowCreation ??= buildWindow().finally(() => {
        windowCreation = null;
    });
    return windowCreation;
}

async function buildWindow(): Promise<void> {
    const appPath = app.getAppPath();
    const saved = await fetchSavedLayout();
    const validBounds = saved ? validateBounds(saved) : null;

    const macOptions: Partial<Electron.BrowserWindowConstructorOptions> =
        process.platform === "darwin"
            ? {
                  titleBarStyle: "hiddenInset",
                  backgroundColor: "#00000000",
                  vibrancy: "under-window",
                  visualEffectState: "active",
              }
            : {
                  backgroundColor: "#1e1e1e",
                  autoHideMenuBar: true,
              };

    const windowOptions: Electron.BrowserWindowConstructorOptions = {
        width: validBounds?.width ?? 1400,
        height: validBounds?.height ?? 900,
        ...(validBounds ? { x: validBounds.x, y: validBounds.y } : {}),
        minWidth: 800,
        minHeight: 600,
        ...macOptions,
        webPreferences: {
            preload: join(appPath, "dist", "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: true,
        },
    };

    const window = new BrowserWindow(windowOptions);
    mainWindow = window;

    mainWindow.webContents.on(
        "did-start-navigation",
        (_event, _url, isSameDocument, isMainFrame) => {
            if (isMainFrame && !isSameDocument) browserHost.detachAll();
        },
    );
    mainWindow.webContents.on("render-process-gone", (_event, details) => {
        browserHost.detachAll();
        deps.onRendererGone(details);
    });
    mainWindow.webContents.on("console-message", (event) => {
        const { level, message, sourceId, lineNumber, frame } = event;
        // Frames inside the page show what agents made: their words don't belong in a report.
        if (level !== "error" || frame !== window.webContents.mainFrame) return;
        deps.onPageError(`${message} (${sourceId}:${lineNumber})`);
    });

    mainWindow.webContents.on("will-attach-webview", (event, webPreferences, params) => {
        if (params.src && !isNavigableScheme(params.src)) {
            event.preventDefault();
            console.warn("Refused webview attachment to a non-web scheme", params.src);
            return;
        }
        webPreferences.nodeIntegration = false;
        webPreferences.nodeIntegrationInSubFrames = false;
        webPreferences.contextIsolation = true;
        webPreferences.sandbox = true;
        webPreferences.webSecurity = true;
        params.partition = browserHost.BROWSER_PARTITION;
        // Replace the app preload with a minimal browser preload that patches
        // automation fingerprints (e.g. navigator.webdriver).
        webPreferences.preload = join(appPath, "dist", "browser-preload.js");
    });

    // Before maximizing: where maximize is synchronous, the bounds after it are the
    // screen's, and a quit while still maximized would save them as the normal size.
    lastNonMaximizedBounds = mainWindow.getBounds();
    if (saved?.isMaximized) {
        mainWindow.maximize();
    }

    const broadcastFullscreenState = () => {
        mainWindow?.webContents.send("window-fullscreen-changed", {
            fullscreen: mainWindow.isFullScreen(),
        });
    };
    mainWindow.on("focus", () => {
        mainWindow?.webContents.send("window-focus-changed", { focused: true });
    });
    mainWindow.on("blur", () => {
        mainWindow?.webContents.send("window-focus-changed", { focused: false });
    });
    mainWindow.on("enter-full-screen", broadcastFullscreenState);
    mainWindow.on("leave-full-screen", broadcastFullscreenState);

    mainWindow.on("moved", () => {
        if (mainWindow && !mainWindow.isMaximized()) {
            lastNonMaximizedBounds = mainWindow.getBounds();
        }
    });
    mainWindow.on("resize", () => {
        if (mainWindow && !mainWindow.isMaximized()) {
            lastNonMaximizedBounds = mainWindow.getBounds();
        }
    });

    mainWindow.on("close", () => {
        browserHost.detachAll();
        void saveWindowState();
    });

    const devUrl = deps.getUIDevServerURL();
    const allowedOrigin = devUrl ? new URL(devUrl).origin : null;
    const normalizeFsPath = (filePath: string) =>
        process.platform === "win32" ? resolve(filePath).toLowerCase() : resolve(filePath);
    const allowedFilePath = devUrl ? null : normalizeFsPath(deps.getUIPath());
    const isAllowedMainNavigation = (url: string): boolean => {
        try {
            const parsed = new URL(url);
            if (allowedOrigin !== null) {
                return parsed.origin === allowedOrigin;
            }
            if (allowedFilePath !== null && parsed.protocol === "file:") {
                return normalizeFsPath(fileURLToPath(parsed)) === allowedFilePath;
            }
        } catch {
            return false;
        }
        return false;
    };

    const guardMainNavigation = (event: Electron.Event, url: string) => {
        if (isAllowedMainNavigation(url)) return;
        event.preventDefault();
        if (url.startsWith("http://") || url.startsWith("https://")) {
            openExternalUrl(url).catch((error: unknown) => {
                console.error("Could not open a link in the system browser", error);
            });
        }
    };

    // Only allow the main window to navigate within the app UI itself so
    // external pages never inherit the privileged preload IPC bridge.
    mainWindow.webContents.on("will-navigate", guardMainNavigation);
    mainWindow.webContents.on("will-redirect", guardMainNavigation);

    // Without this, a link with `target="_blank"` opens as a bare window of the app.
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        openExternalUrl(url).catch((error: unknown) => {
            console.error("Could not open a link in the system browser", error);
        });
        return { action: "deny" };
    });

    if (devUrl) {
        void mainWindow.loadURL(devUrl);
    } else {
        void mainWindow.loadFile(deps.getUIPath());
    }

    window.on("closed", () => {
        if (mainWindow === window) mainWindow = null;
        deps.onWindowClosed();
    });
}

/**
 * Sends the main window's bounds to the backend. Quit calls it before stopping
 * the backend, because `before-quit` comes before the windows' `close`.
 */
function saveWindowState(): Promise<Response | undefined> | null {
    const port = deps.getBackendPort();
    if (!mainWindow || !port) return null;
    const isMaximized = mainWindow.isMaximized();
    const bounds =
        isMaximized && lastNonMaximizedBounds ? lastNonMaximizedBounds : mainWindow.getBounds();
    windowSavePromise = deps
        .backendFetch(backendOrigin(port), "/api/settings", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                layout: {
                    window: {
                        x: bounds.x,
                        y: bounds.y,
                        width: bounds.width,
                        height: bounds.height,
                        isMaximized,
                    },
                },
            }),
            signal: AbortSignal.timeout(1000),
        })
        .catch(() => undefined);
    return windowSavePromise;
}

function showDockIcon(): void {
    if (process.platform === "darwin") {
        void app.dock?.show();
    }
}

function hideDockIcon(): void {
    if (process.platform === "darwin") {
        app.dock?.hide();
    }
}

async function showMainWindow(): Promise<void> {
    // During startup `whenReady` opens the window once the backend is up; a window
    // built earlier has no backend to connect to and never retries.
    if (!mainWindow && deps.getBackendPort() === null) return;
    showDockIcon();

    if (!mainWindow) {
        await createWindow();
    }

    if (!mainWindow) return;
    // It kept crashing and was left as it was.
    if (mainWindow.webContents.isCrashed()) mainWindow.webContents.reload();
    if (mainWindow.isMinimized()) {
        mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
}

function getMainWindow(): BrowserWindow | null {
    return mainWindow;
}

function getWindowSavePromise(): Promise<Response | undefined> | null {
    return windowSavePromise;
}

function clearWindowSavePromise(): void {
    windowSavePromise = null;
}

export {
    initWindowManager,
    createWindow,
    showMainWindow,
    hideDockIcon,
    getMainWindow,
    getWindowSavePromise,
    clearWindowSavePromise,
    saveWindowState,
};
