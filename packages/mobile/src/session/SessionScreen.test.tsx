import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import {
    bundledThemes,
    MSG,
    terminalExitLine,
    type Project,
    type SessionRef,
    type WsEvent,
} from "@taskflow/shared";

import type { ComponentProps } from "react";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { ChatBackground } from "../native/chat-background";
import { appStateListeners, Box, device, resetDevice } from "../terminal/test-terminal";

const Nothing = () => null;
let backgrounds: ComponentProps<typeof ChatBackground>[] = [];
await mock.module("../native/chat-background", () => ({
    ChatBackground: (props: ComponentProps<typeof ChatBackground>) => {
        backgrounds.push(props);
        return <div data-chat-background="">{props.children}</div>;
    },
}));
await mock.module("../connection/useSocketStatus", () => ({ useSocketStatus: () => "connected" }));
await mock.module("./attachment-drafts-store", () => ({ attachmentDrafts: {} }));
await mock.module("./ChatFeed", () => ({ ChatFeed: Nothing }));
await mock.module("./Composer", () => ({ Composer: Nothing }));
await mock.module("./media/MediaProvider", () => ({ MediaProvider: Box }));
await mock.module("./use-session-visit", () => ({ useSessionVisit: () => {} }));
await mock.module("./useSessionController", () => ({ useSessionController: () => ({}) }));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { SessionScreen } = await import("./SessionScreen");

const theme = buildMobileTheme(bundledThemes[0].source);
const GONE = "This session has ended.";
const EXIT_LINE = `write ${terminalExitLine(0)}`;

const cli = (overrides: Partial<SessionRef> = {}): SessionRef => ({
    id: "s1",
    type: "claude",
    label: "Claude",
    createdAt: "2026-12-23T00:00:00Z",
    mode: "cli",
    ...overrides,
});

function listSessions(...sessions: SessionRef[]): void {
    const project: Project = {
        id: "p1",
        name: "P",
        path: "/tmp/p",
        sessions,
        attributes: [],
        createdAt: "2026-12-23T00:00:00Z",
    };
    useMobileStore.setState({ initialLoaded: true, projects: [project], tasks: [] });
}

let sent: { type: string; payload: unknown }[] = [];
let refuseResume: string | null = null;
const handlers = new Set<(event: WsEvent) => void>();
const transport: SdkTransport = {
    sendRequest: async <TRes,>(type: string, payload: unknown) => {
        sent.push({ type, payload });
        if (type === MSG.SESSION_RESUME && refuseResume !== null) throw new Error(refuseResume);
        // A chat that is still loading.
        if (type.startsWith("sdk")) return new Promise<TRes>(() => {});
        const grid = { cols: 54, rows: 30, revision: 1 };
        const replies: Record<string, unknown> = {
            [MSG.SESSION_SNAPSHOT]: {
                snapshot: "screen",
                lastSequence: 0,
                cursorHidden: false,
                kittyStack: [],
                mouseEncoding: "x10",
                grid,
            },
            [MSG.TERMINAL_ATTACH]: { grid },
            [MSG.SESSION_HISTORY]: { data: "saved", lastSequence: 1 },
            [MSG.TASK_LIST]: { tasks: [] },
        };
        return (replies[type] ?? {}) as TRes;
    },
    subscribeEvents: (handler) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
    },
};

// The seconds the app waits are over at once.
const realSetTimeout = globalThis.setTimeout;
spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) =>
    realSetTimeout(run, ms >= 1000 ? 200 : ms)) as typeof setTimeout);

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let left = 0;
/** What the drafts were told, in order. */
let told: string[] = [];
const chatLeft = (sessionKey: string) => void told.push(`left ${sessionKey}`);
const chatShown = (sessionKey: string) => {
    told.push(`shown ${sessionKey}`);
    return () => void told.push(`hidden ${sessionKey}`);
};
const flushDrafts = async () => void told.push("flush");

const wait = (ms = 0) =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });

async function render({ sessionId = "s1", obscured = false } = {}): Promise<void> {
    const connection = {
        backendId: "b1",
        transport,
        state: { kind: "ready" },
        readyEpoch: 1,
        terminalsSupported: true,
        platform: "darwin",
        chatShown,
        chatLeft,
        flushDrafts,
    } as unknown as ConnectionContextValue;
    await act(async () => {
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <SessionScreen
                        key={sessionId}
                        sessionId={sessionId}
                        obscured={obscured}
                        topInset={100}
                        onGone={() => {
                            left += 1;
                        }}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        );
    });
    await wait();
}

async function open(session: SessionRef): Promise<void> {
    listSessions(session);
    await render();
    await act(async () => device.view?.onSize({ cols: 54, rows: 30 }));
    await wait();
}
const exit = () =>
    act(async () => {
        for (const handler of handlers) {
            handler({ type: MSG.SESSION_EXITED, payload: { sessionId: "s1", exitCode: 0 } });
        }
    });
const change = (...sessions: SessionRef[]) => act(async () => listSessions(...sessions));
const press = async (label: string) => {
    const found = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    if (!found) throw new Error(`No "${label}" button`);
    await act(async () => found.click());
    await wait();
};
const sentTypes = () => sent.map(({ type }) => type);

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    resetDevice();
    sent = [];
    refuseResume = null;
    left = 0;
    told = [];
    backgrounds = [];
});
afterEach(() => {
    act(() => root.unmount());
    useMobileStore.getState().reset();
    useSdkSessionStore.setState({ sessions: {}, draftsBySession: {}, draftRevisionsBySession: {} });
});

describe("SessionScreen for a terminal", () => {
    test("a terminal that ends stays on screen, whichever comes first", async () => {
        const orders = [
            [exit, () => change()],
            [() => change(), exit],
        ];
        for (const [first, second] of orders) {
            await open(cli());
            await first?.();
            await second?.();
            await wait(300);
            expect(device.viewCalls).toEqual(["grid 54x30", "reset screen", EXIT_LINE]);
            expect(device.views).toBe(1);
            expect(container.textContent).not.toContain(GONE);
            expect(left).toBe(0);

            // Opened again, there is nothing to show.
            act(() => root.unmount());
            root = createRoot(container);
            resetDevice();
        }
        await render();
        expect(device.view).toBeNull();
    });

    test("one that leaves the list without ending, archived or moved, is gone", async () => {
        await open(cli());
        await change();
        expect(container.textContent).not.toContain(GONE);
        await wait(300);
        expect(container.textContent).toContain(GONE);
    });

    test("one that is restored while its last screen is up starts afresh", async () => {
        await open(cli());
        await exit();
        await change();
        await change(cli());
        await wait();
        expect(device.views).toBe(2);
        expect(device.view?.readOnly).toBe(false);
        await act(async () => device.view?.onSize({ cols: 54, rows: 30 }));
        await wait();
        expect(device.viewCalls.at(-1)).toBe("reset screen");
    });

    test("an interrupted one shows its saved output, resumes at this size and becomes live", async () => {
        await open(cli({ state: "interrupted", nativeSessionId: "n1" }));
        expect(device.viewCalls).toEqual(["grid 54x30", "reset saved"]);
        await press("Resume");
        expect(sent.find(({ type }) => type === MSG.SESSION_RESUME)?.payload).toEqual({
            sessionId: "s1",
            cols: 54,
            rows: 30,
            terminalColors: theme.terminal,
        });
        await change(cli({ state: "resuming" }));
        await wait();
        // Nothing of a terminal goes through the chat's messages.
        expect(sentTypes().filter((type) => type.startsWith("sdk"))).toEqual([]);
        await change(cli({ state: "live" }));
        await act(async () => device.view?.onSize({ cols: 54, rows: 30 }));
        await wait();
        expect(sentTypes()).toContain(MSG.TERMINAL_ATTACH);
    });

    test("why a resume failed shows below the saved output", async () => {
        await open(cli({ state: "interrupted", nativeSessionId: "n1" }));
        refuseResume = "Session is not interrupted";
        await press("Resume");
        expect(container.textContent).toContain("Session is not interrupted");
    });

    test("closing a saved one asks first and then leaves", async () => {
        await open(cli({ state: "interrupted", nativeSessionId: "n1" }));
        await press("Close");
        expect(sentTypes()).not.toContain(MSG.SESSION_CLOSE);
        await act(async () =>
            device.alert?.buttons.find(({ text }) => text === "Close session")?.onPress?.(),
        );
        await wait();
        expect(sentTypes()).toContain(MSG.SESSION_CLOSE);
        expect(left).toBe(1);
    });
});

const chat = (overrides: Partial<SessionRef> = {}) => cli({ mode: "sdk", ...overrides });
const LEFT = `left ${makeSdkSessionKey("b1", "s1")}`;
const SHOWN = `shown ${makeSdkSessionKey("b1", "s1")}`;
const HIDDEN = `hidden ${makeSdkSessionKey("b1", "s1")}`;
const appBecomes = (state: string) =>
    act(async () => {
        device.appState = state;
        for (const listener of appStateListeners) listener(state);
    });

describe("leaving a chat", () => {
    test("the app in the background counts, the app switcher doesn't", async () => {
        listSessions(chat());
        await render();
        await appBecomes("inactive");
        expect(told).toEqual([SHOWN]);
        await appBecomes("background");
        // What leaving changes has to be stored too.
        expect(told).toEqual([SHOWN, LEFT, "flush"]);
    });

    test("a sheet over the chat isn't leaving, another screen is", async () => {
        listSessions(chat());
        await render();
        await render({ obscured: true });
        expect(told).toEqual([SHOWN]);
        device.isFocused = false;
        await render();
        expect(told).toEqual([SHOWN, HIDDEN]);
        // It was left already.
        await appBecomes("background");
        expect(told).toEqual([SHOWN, HIDDEN]);
    });

    test("another chat in the pane counts, and so does going back", async () => {
        listSessions(chat(), chat({ id: "s2" }));
        await render();
        told = [];
        await render({ sessionId: "s2" });
        const other = makeSdkSessionKey("b1", "s2");
        expect(told.sort()).toEqual([HIDDEN, `shown ${other}`]);
        told = [];
        act(() => root.unmount());
        expect(told).toEqual([`hidden ${other}`]);
        root = createRoot(container);
    });

    test("a terminal has no unsent answer", async () => {
        await open(cli());
        await appBecomes("background");
        expect(told).toEqual([]);
    });
});

describe("the tile behind a chat", () => {
    const tiles = () => container.querySelectorAll("[data-chat-background]").length;

    test("a live chat and a saved one have it, in the theme's colours", async () => {
        for (const session of [chat(), chat({ state: "interrupted", nativeSessionId: "n1" })]) {
            backgrounds = [];
            listSessions(session);
            await render();
            expect(tiles()).toBe(1);
            expect(backgrounds.at(-1)).toMatchObject({
                canvasColor: theme.background,
                tileColor: theme.accent,
                tileOpacity: theme.chatTileOpacity,
            });
        }
    });

    test("a terminal has none", async () => {
        await open(cli());
        expect(tiles()).toBe(0);
    });
});

describe("an interrupted chat", () => {
    const KEY = makeSdkSessionKey("b1", "s1");
    const setDraft = (text: string) =>
        act(async () => useSdkSessionStore.getState().setDraft(KEY, text));

    test("shows its unsent answer with Copy and Clear", async () => {
        listSessions(chat({ state: "interrupted", nativeSessionId: "n1" }));
        await render();
        expect(container.textContent).not.toContain("Unsent answer");
        await setDraft("  \n");
        expect(container.textContent).not.toContain("Unsent answer");
        await setDraft("Use the second option");
        expect(container.textContent).toContain("Unsent answer");
        expect(container.textContent).toContain("Use the second option");
        const text = container.textContent ?? "";
        expect(text.indexOf("Unsent answer")).toBeLessThan(text.indexOf("Resume"));

        await press("Copy");
        expect(device.clipboard).toBe("Use the second option");
        expect(container.textContent).toContain("Copied");
        await press("Clear");
        expect(useSdkSessionStore.getState().draftsBySession[KEY]).toBeUndefined();
        expect(container.textContent).not.toContain("Unsent answer");
    });

    test("shows it also when the chat can't be resumed", async () => {
        listSessions(chat({ state: "interrupted" }));
        await render();
        await setDraft("Still here");
        expect(container.textContent).toContain("Still here");
        expect(container.textContent).not.toContain("Resume");
    });
});
