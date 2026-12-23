import { afterEach, expect, it, mock } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { SessionSnapshotResponse, TerminalGrid } from "@taskflow/shared";

/** What the terminal asked of its backend, in order. */
const sent: { type: string; payload: Record<string, unknown> }[] = [];
const listeners = new Map<string, Set<(payload: unknown, backendId: string) => void>>();
let answer: (type: string) => unknown = () => ({});

const real = await import("@/lib/connection-registry");
void mock.module("@/lib/connection-registry", () => ({
    ...real,
    sendRequest: async (_backendId: string, type: string, payload: Record<string, unknown>) => {
        sent.push({ type, payload });
        return answer(type);
    },
    sendFireAndForget: (_backendId: string, type: string, payload: Record<string, unknown>) => {
        sent.push({ type, payload });
        return true;
    },
    onEvent(type: string, handler: (payload: unknown, backendId: string) => void) {
        const handlers = listeners.get(type) ?? new Set();
        listeners.set(type, handlers.add(handler));
        return () => handlers.delete(handler);
    },
}));
// Neither draws without a real canvas.
class NoRenderer {
    activate(): void {}
    dispose(): void {}
    onContextLoss() {
        return { dispose() {} };
    }
}
void mock.module("@xterm/addon-canvas", () => ({ CanvasAddon: NoRenderer }));
void mock.module("@xterm/addon-webgl", () => ({ WebglAddon: NoRenderer }));

const { getOrCreateTerminal, destroyTerminal } = await import("./terminal-lifecycle");
const { noteSessionBackend } = await import("@/stores/session-activity");
const { useThemeStore } = await import("@/stores/theme-store");
const { notifyBackendReady } = await import("@/lib/backend-ready");
const { useSessionStore } = await import("@/stores/session-store");

useSessionStore.setState({ lastTerminalSize: { cols: 80, rows: 24 } });

const big = { cols: 180, rows: 50 };
const narrow = { cols: 54, rows: 40 };
const snapshot = (grid?: TerminalGrid, revision = 1): SessionSnapshotResponse => ({
    snapshot: "screen",
    lastSequence: 1,
    cursorHidden: false,
    kittyStack: [],
    mouseEncoding: "x10",
    ...(grid && { grid: { ...grid, revision } }),
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const emit = (type: string, payload: unknown, backendId = "b1") => {
    for (const listener of listeners.get(type) ?? []) listener(payload, backendId);
};
const attaches = () =>
    sent
        .filter(({ type }) => type === MSG.TERMINAL_ATTACH)
        .map(({ payload }) => (payload.cols === undefined ? null : [payload.cols, payload.rows]));

/** A terminal whose backend draws it at `grid`, or is too old to know about it. */
async function open(grid: TerminalGrid | "old backend") {
    answer = (type) => {
        if (type === MSG.SESSION_SNAPSHOT)
            return snapshot(grid === "old backend" ? undefined : grid);
        if (type !== MSG.TERMINAL_ATTACH) return {};
        if (grid === "old backend") throw new Error(`No handler for message type: ${type}`);
        return { grid };
    };
    noteSessionBackend("s1", "b1");
    const cached = getOrCreateTerminal("s1");
    document.body.appendChild(cached.element);
    await cached.ensureHistoryLoaded();
    await settle();
    const size = () => ({ cols: cached.term.cols, rows: cached.term.rows });
    const fit = async (own: TerminalGrid) => {
        cached.sizing.setOwn(own);
        cached.show();
        await settle();
    };
    return { cached, size, fit };
}

afterEach(() => {
    destroyTerminal("s1");
    sent.length = 0;
    document.body.replaceChildren();
});

it("attaches before it asks for the screen, and detaches when it is destroyed", async () => {
    await open(narrow);
    expect(sent.map(({ type }) => type)).toEqual([MSG.TERMINAL_ATTACH, MSG.SESSION_SNAPSHOT]);
    expect(sent[0].payload.colors).toEqual(useThemeStore.getState().resolved.source.colors);
    destroyTerminal("s1");
    expect(sent.at(-1)).toEqual({ type: MSG.TERMINAL_DETACH, payload: { sessionId: "s1" } });
});

it("draws the shared grid and reports its own size", async () => {
    const { size, fit, cached } = await open(narrow);
    await fit(big);
    expect(size()).toEqual(narrow);
    expect(attaches()).toEqual([null, [180, 50]]);
    emit(MSG.TERMINAL_GRID, { sessionId: "s1", ...big, sequence: 1, revision: 2 }, "other");
    await settle();
    expect(size()).toEqual(narrow);
    emit(MSG.TERMINAL_GRID, { sessionId: "s1", ...big, sequence: 1, revision: 2 });
    await settle();
    expect(size()).toEqual(big);
    expect(cached.sizing.limited()).toBe(false);
});

it("a hidden terminal is attached without a size", async () => {
    const { cached, fit } = await open(big);
    await fit(big);
    cached.writer.visible = false;
    cached.show();
    expect(attaches().at(-1)).toBeNull();
});

it("gets its width back after a lost connection when the phone is gone", async () => {
    const { size, fit } = await open(narrow);
    await fit(big);
    sent.length = 0;
    answer = (type) => (type === MSG.TERMINAL_ATTACH ? { grid: big } : snapshot(big, 3));
    notifyBackendReady("b1");
    await settle();
    expect(attaches()).toEqual([[180, 50]]);
    expect(size()).toEqual(big);
});

it("attaches again with the colours of a new theme", async () => {
    const { fit } = await open(big);
    await fit(big);
    sent.length = 0;
    const { resolved } = useThemeStore.getState();
    const colors = { ...resolved.source.colors, background: "#123456" };
    try {
        useThemeStore.setState({
            resolved: { ...resolved, source: { ...resolved.source, colors } },
        });
        expect(sent).toMatchObject([
            {
                type: MSG.TERMINAL_ATTACH,
                payload: { cols: 180, colors: { background: "#123456" } },
            },
        ]);
    } finally {
        useThemeStore.setState({ resolved });
    }
});

it("an older backend is resized as before", async () => {
    const { size, fit } = await open("old backend");
    await fit(big);
    expect(size()).toEqual(big);
    expect(sent.at(-1)).toEqual({
        type: MSG.TERMINAL_RESIZE,
        payload: { sessionId: "s1", ...big },
    });
    destroyTerminal("s1");
    expect(sent.at(-1)?.type).toBe(MSG.TERMINAL_RESIZE);
});

it("a terminal that isn't running has its pane's size, then the one it starts with", async () => {
    answer = (type) =>
        type === MSG.TERMINAL_ATTACH
            ? { grid: null }
            : type === MSG.SESSION_SNAPSHOT
              ? { ...snapshot(), snapshot: null }
              : { data: "old output", lastSequence: 4 };
    noteSessionBackend("s1", "b1");
    const cached = getOrCreateTerminal("s1");
    await cached.ensureHistoryLoaded();
    cached.sizing.setOwn(big);
    expect(cached.term.cols).toBe(180);
    emit(MSG.TERMINAL_GRID, { sessionId: "s1", ...narrow, sequence: 4, revision: 1 });
    await settle();
    expect(cached.term.cols).toBe(54);
    expect(cached.sizing.limited()).toBe(true);
});
