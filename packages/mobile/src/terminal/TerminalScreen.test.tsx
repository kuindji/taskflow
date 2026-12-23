import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, MSG, terminalExitLine, type WsEvent } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import { appStateListeners, device, resetDevice } from "./test-terminal";

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { TerminalScreen } = await import("./TerminalScreen");

const theme = buildMobileTheme(bundledThemes[0].source);
const otherTheme = buildMobileTheme(bundledThemes[1].source);

interface Sent {
    type: string;
    payload: Record<string, unknown>;
}

let sent: Sent[] = [];
let refuse: string | null = null;
const handlers = new Set<(event: WsEvent) => void>();
const transport: SdkTransport = {
    sendRequest: <TRes,>(type: string, payload: unknown) => {
        sent.push({ type, payload: payload as Record<string, unknown> });
        if (refuse !== null) return Promise.reject(new Error(refuse));
        const reply =
            type === MSG.SESSION_SNAPSHOT
                ? {
                      snapshot: "screen",
                      lastSequence: 0,
                      cursorHidden: false,
                      kittyStack: [],
                      mouseEncoding: "x10",
                      grid: { cols: 54, rows: 30, revision: 1 },
                  }
                : { grid: { cols: 54, rows: 30 } };
        return Promise.resolve(reply as TRes);
    },
    subscribeEvents: (handler) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
    },
};

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

interface Options {
    epoch?: number;
    supported?: boolean;
    obscured?: boolean;
    theme?: typeof theme;
}

async function render(options: Options = {}): Promise<void> {
    const connection = {
        backendId: "b1",
        transport,
        readyEpoch: options.epoch ?? 1,
        terminalsSupported: options.supported ?? true,
        platform: "darwin",
    } as unknown as ConnectionContextValue;
    await act(async () => {
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={options.theme ?? theme}>
                    <TerminalScreen
                        sessionId="s1"
                        transport={transport}
                        obscured={options.obscured ?? false}
                        topInset={100}
                        topInsetReady
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        );
    });
    await act(async () => {
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });
}

async function open(options: Options = {}): Promise<void> {
    await render(options);
    await act(async () => {
        device.view?.onSize({ cols: 54, rows: 30 });
        for (let i = 0; i < 40; i += 1) await Promise.resolve();
    });
}

const settle = () =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });

const button = (label: string): HTMLButtonElement => {
    const found = Array.from(container.querySelectorAll("button")).find(
        (element) => element.getAttribute("aria-label") === label,
    );
    if (!found) throw new Error(`No "${label}" button`);
    return found;
};
const press = async (label: string) => {
    await act(async () => button(label).click());
    await settle();
};
const text = () => container.textContent ?? "";
const types = () => sent.map((request) => request.type);
const inputs = () =>
    sent.filter((request) => request.type === MSG.SESSION_INPUT).map(({ payload }) => payload.data);
const attaches = () =>
    sent.filter((request) => request.type === MSG.TERMINAL_ATTACH).map(({ payload }) => payload);

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    resetDevice();
    sent = [];
    refuse = null;
});
afterEach(() => act(() => root.unmount()));

describe("TerminalScreen", () => {
    test("opens at the saved text size, in the machine's colours, without the keyboard", async () => {
        await open();
        expect(device.view?.fontSize).toBe(13);
        expect(device.view?.theme.background).toBe(theme.terminal.background);
        expect(device.viewCalls).toEqual(["grid 54x30", "reset screen"]);
        expect(attaches()).toEqual([
            { sessionId: "s1", cols: 54, rows: 30, colors: theme.terminal },
        ]);
        const before = device.view?.focusRequest;
        await press("Show keyboard");
        expect(device.view?.focusRequest).not.toBe(before);
    });

    test("the keyboard button hides a keyboard that is up, and goes with a hardware keyboard", async () => {
        device.isKeyboardUp = true;
        await open();
        await press("Hide keyboard");
        expect(device.viewCalls.at(-1)).toBe("dismiss keyboard");
        await act(async () => device.view?.onHardwareKeyboard(true));
        expect(() => button("Hide keyboard")).toThrow();
        expect(() => button("Paste")).not.toThrow();
    });

    test("ctrl stays lit until the next key, then clears", async () => {
        await open();
        await press("Control");
        expect(button("Control").getAttribute("aria-pressed")).toBe("true");
        await act(async () => device.view?.onInput("c"));
        expect(button("Control").getAttribute("aria-pressed")).toBe("false");
        await act(async () => device.view?.onInput("c"));
        expect(inputs()).toEqual(["\x03", "c"]);
        await press("Control");
        await press("Up");
        expect(inputs().at(-1)).toBe("\x1b[1;5A");
        await press("Control");
        await press("Control");
        await act(async () => device.view?.onInput("d"));
        expect(inputs().at(-1)).toBe("d");
    });

    test("a scroll while ctrl is lit goes out as it is and leaves it lit", async () => {
        await open();
        await press("Control");
        await act(async () => device.view?.onInput("\x1b[<64;1;1M"));
        expect(inputs()).toEqual(["\x1b[<64;1;1M"]);
        expect(button("Control").getAttribute("aria-pressed")).toBe("true");
    });

    test("keys of the bar don't mix with a half-typed syllable", async () => {
        await open();
        await press("Escape");
        expect(device.viewCalls.at(-1)).toBe("reset input");
        expect(inputs()).toEqual(["\x1b"]);
    });

    test("every way to paste is one bracketed paste", async () => {
        await open();
        device.clipboard = "a\nb";
        await press("Paste");
        await act(async () => device.view?.onPaste("c\nd"));
        await settle();
        await press("Command");
        await act(async () => device.view?.onInput("v"));
        await settle();
        expect(inputs()).toEqual([
            "\x1b[200~a\rb\x1b[201~",
            "\x1b[200~c\rd\x1b[201~",
            "\x1b[200~a\rb\x1b[201~",
        ]);
    });

    test("shows 'Reconnecting…' over the last screen", async () => {
        await open();
        await render({ epoch: 0 });
        expect(text()).toContain("Reconnecting…");
        expect(container.querySelector("[data-terminal]")).not.toBeNull();
        expect(device.viewCalls).toEqual(["grid 54x30", "reset screen"]);
        await render({ epoch: 2 });
        expect(text()).not.toContain("Reconnecting…");
        expect(attaches()).toHaveLength(2);
    });

    test("a machine without terminals is asked for nothing", async () => {
        await render({ supported: false });
        expect(text()).toBe("Update Taskflow on this machine to open terminals here.");
        expect(sent).toEqual([]);
    });

    test("shows why it failed and tries again", async () => {
        refuse = "This terminal isn't running";
        await open();
        expect(text()).toContain("This terminal isn't running");
        refuse = null;
        await press("Try again");
        expect(text()).not.toContain("This terminal isn't running");
        expect(device.viewCalls.at(-1)).toBe("reset screen");
    });

    test("detaches in the background event itself, but not for Control Center", async () => {
        await open();
        const emit = (state: string) => {
            device.appState = state;
            for (const listener of appStateListeners) listener(state);
        };
        act(() => emit("inactive"));
        expect(types()).not.toContain(MSG.TERMINAL_DETACH);
        // Not in an effect: nothing may run between the event and this check.
        emit("background");
        expect(types().at(-1)).toBe(MSG.TERMINAL_DETACH);
        await act(async () => emit("active"));
        await settle();
        expect(attaches()).toHaveLength(2);
    });

    test("detaches and drops the keyboard under another screen or a sheet", async () => {
        await open();
        await render({ obscured: true });
        expect(types().at(-1)).toBe(MSG.TERMINAL_DETACH);
        expect(device.viewCalls.at(-1)).toBe("dismiss keyboard");
        await render();
        expect(attaches()).toHaveLength(2);
        device.isFocused = false;
        await render();
        expect(types().at(-1)).toBe(MSG.TERMINAL_DETACH);
    });

    test("sizes reported while the keyboard moves count as one", async () => {
        await open();
        await act(async () => {
            for (let rows = 29; rows >= 14; rows -= 1) device.view?.onSize({ cols: 54, rows });
        });
        expect(attaches()).toHaveLength(1);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 250));
        });
        expect(attaches().map(({ rows }) => rows)).toEqual([30, 14]);
    });

    test("follows the machine's theme", async () => {
        await open();
        await render({ theme: otherTheme });
        expect(device.view?.theme.background).toBe(otherTheme.terminal.background);
        expect(attaches().at(-1)?.colors).toEqual(otherTheme.terminal);
        expect(attaches()).toHaveLength(2);
    });

    test("an ended terminal keeps its screen, read-only and without the key bar", async () => {
        await open();
        await act(async () => {
            for (const handler of handlers) {
                handler({
                    type: MSG.SESSION_EXITED,
                    payload: { sessionId: "s1", exitCode: 0 },
                });
            }
        });
        expect(device.viewCalls.at(-1)).toBe(`write ${terminalExitLine(0)}`);
        expect(device.view?.readOnly).toBe(true);
        expect(() => button("Paste")).toThrow();
    });
});
