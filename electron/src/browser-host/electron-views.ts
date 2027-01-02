import {
    app,
    BrowserWindow,
    session,
    WebContentsView,
    webContents,
    type WebContents,
    type WebPreferences,
} from "electron";
import { join } from "node:path";
import { createCaptureQueue } from "./capture-queue";
import { isNavigableScheme, isPermissionAllowed } from "./permission-policy";
import { postBodyHeaders } from "./post-body-headers";
import type { Bounds, HostedView, TabHost, ViewFactory } from "./tab-host";

/** The session every browser tab runs in. */
export const BROWSER_PARTITION = "persist:browser";

const parkedBounds: Bounds = { x: 0, y: 0, width: 1280, height: 800 };

function isWebContents(value: unknown): value is WebContents {
    return (
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        typeof value.id === "number" &&
        webContents.fromId(value.id) === value
    );
}

export function createElectronViewFactory(deps: {
    getMainWindow(): BrowserWindow | null;
    getTabHost(): TabHost;
}): ViewFactory & {
    installPolicy(): void;
    isParkWindow(window: BrowserWindow): boolean;
    shutdown(): void;
} {
    let parkWindow: BrowserWindow | null = null;
    let policyInstalled = false;
    let shuttingDown = false;
    const targets = new Map<number, Promise<string>>();

    function preferences(includePartition: boolean): WebPreferences {
        return {
            ...(includePartition ? { partition: BROWSER_PARTITION } : {}),
            preload: join(app.getAppPath(), "dist", "browser-preload.js"),
            backgroundThrottling: false,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        };
    }

    function installPolicy(): void {
        if (policyInstalled) return;
        const browserSession = session.fromPartition(BROWSER_PARTITION);
        browserSession.setPermissionRequestHandler((_wc, permission, callback) => {
            callback(isPermissionAllowed(permission));
        });
        browserSession.setPermissionCheckHandler((_wc, permission) =>
            isPermissionAllowed(permission),
        );
        browserSession.setDevicePermissionHandler(() => false);
        policyInstalled = true;
    }

    function park(): BrowserWindow {
        if (!parkWindow || parkWindow.isDestroyed()) {
            parkWindow = new BrowserWindow({
                show: false,
                paintWhenInitiallyHidden: true,
                width: 1280,
                height: 800,
            });
        }
        return parkWindow;
    }

    function targetIdOf(wc: WebContents): Promise<string> {
        const existing = targets.get(wc.id);
        if (existing) return existing;
        const result = (async () => {
            const debuggerApi = wc.debugger;
            const alreadyAttached = debuggerApi.isAttached();
            if (!alreadyAttached) debuggerApi.attach("1.3");
            try {
                const result = (await debuggerApi.sendCommand("Target.getTargetInfo")) as {
                    targetInfo: { targetId: string };
                };
                return result.targetInfo.targetId;
            } finally {
                if (!alreadyAttached && !wc.isDestroyed() && debuggerApi.isAttached())
                    debuggerApi.detach();
            }
        })();
        targets.set(wc.id, result);
        wc.once("destroyed", () => {
            targets.delete(wc.id);
        });
        void result.catch(() => {
            targets.delete(wc.id);
        });
        return result;
    }

    function wrap(nativeView: WebContentsView, getTabId: () => string | undefined): HostedView {
        const wc = nativeView.webContents;
        let parent: BrowserWindow | null = null;
        const enqueueCapture = createCaptureQueue(3000);

        function detach(): void {
            if (parent && !parent.isDestroyed()) parent.contentView.removeChildView(nativeView);
            parent = null;
        }

        function move(window: BrowserWindow, bounds: Bounds): void {
            if (wc.isDestroyed()) return;
            if (parent !== window) {
                detach();
                window.contentView.addChildView(nativeView);
                parent = window;
            }
            nativeView.setBounds(bounds);
        }

        const hosted: HostedView = {
            targetId: "",
            url: () => (wc.isDestroyed() ? "" : wc.getURL()),
            title: () => (wc.isDestroyed() ? "" : wc.getTitle()),
            show(bounds) {
                const mainWindow = deps.getMainWindow();
                if (!mainWindow || mainWindow.isDestroyed()) return;
                const zoom = mainWindow.webContents.getZoomFactor();
                move(mainWindow, {
                    x: Math.round(bounds.x * zoom),
                    y: Math.round(bounds.y * zoom),
                    width: Math.round(bounds.width * zoom),
                    height: Math.round(bounds.height * zoom),
                });
            },
            hide() {
                if (shuttingDown) {
                    detach();
                    return;
                }
                if (!wc.isDestroyed()) move(park(), parkedBounds);
            },
            navigate(url) {
                if (!wc.isDestroyed()) void load(wc, url);
            },
            back() {
                if (!wc.isDestroyed() && wc.navigationHistory.canGoBack())
                    wc.navigationHistory.goBack();
            },
            forward() {
                if (!wc.isDestroyed() && wc.navigationHistory.canGoForward())
                    wc.navigationHistory.goForward();
            },
            reload() {
                if (!wc.isDestroyed()) wc.reload();
            },
            navState: () => ({
                canGoBack: !wc.isDestroyed() && wc.navigationHistory.canGoBack(),
                canGoForward: !wc.isDestroyed() && wc.navigationHistory.canGoForward(),
            }),
            capture() {
                return enqueueCapture(async () => {
                    if (wc.isDestroyed()) return "";
                    const image = await wc.capturePage();
                    return wc.isDestroyed() ? "" : image.toDataURL();
                });
            },
            destroy() {
                detach();
                if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
            },
        };

        wc.on("will-navigate", (event, url) => {
            refuseNavigation(event, url);
        });
        wc.on("will-frame-navigate", (event) => {
            refuseNavigation(event, event.url);
        });
        const navigated = () => {
            const tabId = getTabId();
            if (tabId) deps.getTabHost().reportNavigated(tabId);
        };
        wc.on("did-navigate", navigated);
        wc.on("did-navigate-in-page", navigated);
        wc.on("page-title-updated", navigated);
        wc.once("destroyed", () => {
            detach();
            const tabId = getTabId();
            if (tabId) deps.getTabHost().reportClosed(tabId);
        });
        const CRASH_WINDOW_MS = 2 * 60_000;
        const MAX_CRASH_RELOADS = 3;
        const crashTimestamps: number[] = [];
        wc.on("render-process-gone", (_event, details) => {
            if (details.reason === "clean-exit") return;
            if (wc.isDestroyed()) {
                const tabId = getTabId();
                if (tabId) deps.getTabHost().reportClosed(tabId);
                return;
            }
            const now = Date.now();
            while (crashTimestamps.length > 0 && now - crashTimestamps[0] > CRASH_WINDOW_MS) {
                crashTimestamps.shift();
            }
            if (crashTimestamps.length >= MAX_CRASH_RELOADS) {
                console.error(
                    `Browser renderer crashed ${MAX_CRASH_RELOADS} times in ${CRASH_WINDOW_MS}ms; stopping reload`,
                );
                const tabId = getTabId();
                if (tabId) deps.getTabHost().reportClosed(tabId);
                hosted.destroy();
                return;
            }
            crashTimestamps.push(now);
            void wc.loadURL(hosted.url() || "about:blank").catch((error: unknown) => {
                if (
                    error instanceof Error &&
                    "code" in error &&
                    (error as { code?: unknown }).code === "ERR_ABORTED"
                ) {
                    return;
                }
                console.error("Browser renderer could not reload", error);
                const tabId = getTabId();
                if (tabId) deps.getTabHost().reportClosed(tabId);
                hosted.destroy();
            });
        });
        wc.setWindowOpenHandler((details) => {
            const parentId = getTabId();
            if (
                !parentId ||
                !isNavigableScheme(details.url) ||
                !deps.getTabHost().claimPopupName(parentId, details.frameName)
            )
                return { action: "deny" };
            return {
                action: "allow",
                overrideBrowserWindowOptions: { webPreferences: preferences(true) },
                createWindow(options) {
                    const guest = "webContents" in options ? options.webContents : undefined;
                    const childNative = isWebContents(guest)
                        ? new WebContentsView({
                              webContents: guest,
                              webPreferences: preferences(false),
                          })
                        : new WebContentsView({ webPreferences: preferences(true) });
                    let childId: string | undefined;
                    const child = wrap(childNative, () => childId);
                    if (!isWebContents(guest))
                        void load(childNative.webContents, details.url, {
                            httpReferrer: details.referrer,
                            postData: details.postBody?.data,
                            extraHeaders: postBodyHeaders(details.postBody),
                        });
                    void targetIdOf(childNative.webContents)
                        .then((targetId) => {
                            if (childNative.webContents.isDestroyed()) {
                                deps.getTabHost().releasePopupName(parentId, details.frameName);
                                return;
                            }
                            if (
                                !deps
                                    .getTabHost()
                                    .loaded()
                                    .some((tab) => tab.tabId === parentId)
                            ) {
                                deps.getTabHost().releasePopupName(parentId, details.frameName);
                                child.destroy();
                                return;
                            }
                            child.targetId = targetId;
                            childId = deps
                                .getTabHost()
                                .reportChildOpened(parentId, child, details.frameName);
                        })
                        .catch((error: unknown) => {
                            deps.getTabHost().releasePopupName(parentId, details.frameName);
                            console.error("Could not register browser popup", error);
                            child.destroy();
                        });
                    return childNative.webContents;
                },
            };
        });
        hosted.hide();
        return hosted;
    }

    function refuseNavigation(event: { preventDefault(): void }, url: string): void {
        if (isNavigableScheme(url)) return;
        event.preventDefault();
        console.warn("Refused browser navigation to a non-web scheme", url);
    }

    function load(wc: WebContents, url: string, options?: Electron.LoadURLOptions): Promise<void> {
        if (!isNavigableScheme(url)) {
            console.warn("Refused browser navigation to a non-web scheme", url);
            return Promise.resolve();
        }
        return wc.loadURL(url, options).catch((error: unknown) => {
            console.error("Browser navigation failed", error);
        });
    }

    return {
        async create(req) {
            installPolicy();
            const nativeView = new WebContentsView({ webPreferences: preferences(true) });
            const view = wrap(nativeView, () => req.tabId);
            try {
                const loading = load(nativeView.webContents, req.url);
                if (req.url === "about:blank") await loading;
                view.targetId = await targetIdOf(nativeView.webContents);
                return view;
            } catch (error) {
                view.destroy();
                throw error;
            }
        },
        async appTargetIds() {
            const ids = await Promise.all(
                BrowserWindow.getAllWindows()
                    .filter((window) => !window.isDestroyed())
                    .map((window) => targetIdOf(window.webContents).catch(() => null)),
            );
            return ids.filter((id): id is string => id !== null);
        },
        installPolicy,
        isParkWindow: (window) => window === parkWindow,
        shutdown() {
            shuttingDown = true;
            if (parkWindow && !parkWindow.isDestroyed()) {
                parkWindow.destroy();
            }
            parkWindow = null;
        },
    };
}
