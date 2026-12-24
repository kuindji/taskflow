import { beforeEach, expect, mock, test } from "bun:test";

type Listener = (...args: unknown[]) => void;

const created: FakeWindow[] = [];
const appListeners = new Map<string, Listener>();
const openedExternally: string[] = [];

class FakeWindow {
    private listeners = new Map<string, Listener[]>();
    private contentListeners = new Map<string, Listener>();
    openWindow: ((details: { url: string }) => { action: string }) | null = null;
    webContents = {
        setWindowOpenHandler: (handler: (details: { url: string }) => { action: string }) => {
            this.openWindow = handler;
        },
        on: (event: string, listener: Listener) => void this.contentListeners.set(event, listener),
        mainFrame: {},
        send: () => undefined,
        isCrashed: () => this.crashed,
        reload: () => {
            this.crashed = false;
        },
    };
    emitFromContent(event: string, ...args: unknown[]): void {
        this.contentListeners.get(event)?.(...args);
    }
    constructor() {
        created.push(this);
    }
    on(event: string, listener: Listener): void {
        this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    }
    emit(event: string): void {
        for (const listener of this.listeners.get(event) ?? []) listener();
    }
    crashed = false;
    private maximized = false;
    maximize() {
        this.maximized = true;
    }
    getBounds() {
        return this.maximized
            ? { x: 0, y: 0, width: 1920, height: 1080 }
            : { x: 10, y: 20, width: 1000, height: 700 };
    }
    isMaximized() {
        return this.maximized;
    }
    isMinimized() {
        return false;
    }
    loadURL() {
        return Promise.resolve();
    }
    loadFile() {
        return Promise.resolve();
    }
    show() {}
    focus() {}
}

void mock.module("electron", () => ({
    app: {
        getAppPath: () => "/app",
        dock: { show: () => Promise.resolve(), hide: () => {} },
        on: (event: string, listener: Listener) => void appListeners.set(event, listener),
    },
    BrowserWindow: FakeWindow,
    screen: {},
    shell: {
        openExternal: (url: string) => {
            openedExternally.push(url);
            return Promise.resolve();
        },
    },
}));
void mock.module("./browser-host", () => ({ detachAll: () => {} }));

const { initWindowManager, createWindow, getMainWindow, saveWindowState, showMainWindow } =
    await import("./window-manager");

let requests: { path: string; init?: RequestInit }[];
let releaseSettings: () => void;
let backendPort: number | null;
let settingsBody: string;
let keyPresses: number;
let gone: string[];
let pageErrors: string[];

beforeEach(() => {
    created.length = 0;
    openedExternally.length = 0;
    requests = [];
    backendPort = 4100;
    settingsBody = "{}";
    keyPresses = 0;
    gone = [];
    pageErrors = [];
    const settingsGate = new Promise<void>((resolve) => {
        releaseSettings = resolve;
    });
    initWindowManager({
        backendFetch: async (_origin, path, init) => {
            requests.push({ path, init });
            if (!init?.method) {
                const aborted = new Promise<never>((_resolve, reject) => {
                    const { signal } = init ?? {};
                    signal?.addEventListener("abort", () => reject(new Error("aborted")));
                });
                await Promise.race([settingsGate, aborted]);
            }
            return new Response(init?.method ? "{}" : settingsBody);
        },
        getBackendPort: () => backendPort,
        getUIDevServerURL: () => "http://localhost:5173",
        getUIPath: () => "/ui/index.html",
        onWindowClosed: () => {},
        onKeyPress: () => {
            keyPresses++;
        },
        onRendererGone: (details) => {
            gone.push(details.reason);
        },
        onPageError: (text) => {
            pageErrors.push(text);
        },
    });
});

test("reports key presses, not key releases, in the window and in its browser tabs", () => {
    for (const content of [new FakeWindow(), new FakeWindow()]) {
        appListeners.get("web-contents-created")?.({}, content.webContents);
        content.emitFromContent("before-input-event", {}, { type: "keyDown" });
        content.emitFromContent("before-input-event", {}, { type: "keyUp" });
    }
    expect(keyPresses).toBe(2);
});

test("a link's new window goes to the system browser, never to an app window", async () => {
    const opened = createWindow();
    releaseSettings();
    await opened;
    const page = created[0];
    for (const url of ["https://example.test/a", "mailto:a@example.test"]) {
        expect(page.openWindow?.({ url })).toEqual({ action: "deny" });
    }
    expect(openedExternally).toEqual(["https://example.test/a", "mailto:a@example.test"]);
    for (const url of ["about:blank", "file:///etc/hosts", "vscode://file/x", "not a url"]) {
        expect(page.openWindow?.({ url })).toEqual({ action: "deny" });
    }
    expect(openedExternally).toHaveLength(2);
    page.emit("closed");
});

test("reports a dead renderer and the errors in the page's console", async () => {
    const opened = createWindow();
    releaseSettings();
    await opened;
    const page = created[0];
    const frame = page.webContents.mainFrame;
    const error = { level: "error", message: "a", sourceId: "x.js", lineNumber: 3, frame };
    page.emitFromContent("console-message", error);
    page.emitFromContent("console-message", { ...error, level: "info" });
    page.emitFromContent("console-message", {
        ...error,
        message: "from an agent's page",
        frame: {},
    });
    page.emitFromContent("render-process-gone", {}, { reason: "oom", exitCode: 5 });
    expect(pageErrors).toEqual(["a (x.js:3)"]);
    expect(gone).toEqual(["oom"]);

    // Left dead after a crash loop, it is loaded again when it is opened.
    page.crashed = true;
    await showMainWindow();
    expect(page.crashed).toBe(false);
    page.emit("closed");
});

test("overlapping opens share one window", async () => {
    const first = createWindow();
    const second = createWindow();
    releaseSettings();
    await Promise.all([first, second]);

    expect(created).toHaveLength(1);
    expect(Object.is(getMainWindow(), created[0])).toBe(true);

    created[0]?.emit("closed");
    expect(getMainWindow()).toBeNull();
});

test("window state can be saved before the window closes", async () => {
    const opened = createWindow();
    releaseSettings();
    await opened;

    await saveWindowState();

    const patch = requests.find((r) => r.init?.method === "PATCH");
    expect(patch?.path).toBe("/api/settings");
    const body = patch?.init?.body;
    expect(typeof body === "string" ? JSON.parse(body) : body).toEqual({
        layout: { window: { x: 10, y: 20, width: 1000, height: 700, isMaximized: false } },
    });

    created[0]?.emit("closed");
});

test("showing the window before the backend is up leaves opening to startup", async () => {
    backendPort = null;
    await showMainWindow();
    expect(created).toHaveLength(0);

    backendPort = 4100;
    const opened = createWindow();
    releaseSettings();
    await opened;
    expect(created).toHaveLength(1);

    created[0]?.emit("closed");
});

test("a window reopened maximized keeps its normal bounds", async () => {
    settingsBody = JSON.stringify({
        layout: { window: { width: 1000, height: 700, isMaximized: true } },
    });
    const opened = createWindow();
    releaseSettings();
    await opened;

    await saveWindowState();

    const body = requests.find((r) => r.init?.method === "PATCH")?.init?.body;
    expect(typeof body === "string" ? JSON.parse(body) : body).toEqual({
        layout: { window: { x: 10, y: 20, width: 1000, height: 700, isMaximized: true } },
    });

    created[0]?.emit("closed");
});

test("the window opens although the backend doesn't answer", async () => {
    await createWindow();
    expect(created).toHaveLength(1);
    created[0].emit("closed");
});
