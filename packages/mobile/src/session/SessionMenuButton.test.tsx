import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { forwardRef, useImperativeHandle, useLayoutEffect, type ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    SessionMediaContext,
    type MediaItem,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { bundledThemes, MSG, type ChatNotifications, type Project } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { sdkState } from "../lib/session-test-fixtures";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import { workspaceTarget } from "../navigation/workspace-target";
import { sessionUi } from "./session-ui-store";
import { useMessageMedia } from "./media/MessageMediaContext";

const closeCalls: { sessionId: string; interrupted: boolean }[] = [];
let mockTransport: SdkTransport | null = null;
const storedTextSize = 12;
const savedTextSizes: number[] = [];
const prompts: { current?: string; rename: (name: string) => void }[] = [];

await mock.module("react-native", () => {
    const View = forwardRef(function MockView(
        props: {
            children?: ReactNode;
            accessibilityRole?: string;
            accessibilityLabel?: string;
            onLayout?: (event: {
                nativeEvent: { layout: { width: number; height: number } };
            }) => void;
        },
        ref,
    ) {
        const { onLayout } = props;
        useLayoutEffect(() => {
            onLayout?.({ nativeEvent: { layout: { width: 390, height: 600 } } });
        }, [onLayout]);
        useImperativeHandle(ref, () => ({
            measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
                cb(336, 54, 40, 40),
        }));
        return createElement(
            "div",
            { role: props.accessibilityRole, "aria-label": props.accessibilityLabel },
            props.children,
        );
    });
    const Pressable = forwardRef(function MockPressable(
        props: {
            children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
            onPress?: () => void;
            disabled?: boolean;
            accessibilityLabel?: string;
            accessibilityRole?: string;
            accessibilityState?: { expanded?: boolean; disabled?: boolean; checked?: boolean };
        },
        ref,
    ) {
        useImperativeHandle(ref, () => ({}));
        return createElement(
            "button",
            {
                type: "button",
                role: props.accessibilityRole,
                "aria-checked": props.accessibilityState?.checked,
                "aria-label": props.accessibilityLabel,
                "aria-expanded": props.accessibilityState?.expanded ? "true" : undefined,
                disabled: props.disabled,
                onClick: props.disabled ? undefined : props.onPress,
            },
            typeof props.children === "function"
                ? props.children({ pressed: false })
                : props.children,
        );
    });
    return {
        AccessibilityInfo: {
            isReduceTransparencyEnabled: () => Promise.resolve(false),
            addEventListener: () => ({ remove: () => {} }),
            sendAccessibilityEvent: () => {},
        },
        Alert: {
            alert: () => {},
            prompt: (
                _title: string,
                _message: string | undefined,
                buttons: { text: string; onPress?: (name: string) => void }[],
                _type: string,
                current: string,
            ) => {
                const rename = buttons.find((button) => button.text === "Rename")?.onPress;
                prompts.push({ current, rename: rename ?? (() => {}) });
            },
        },
        Keyboard: {
            addListener: () => ({ remove: () => {} }),
            dismiss: () => {},
        },
        Modal: (props: { children?: ReactNode; visible: boolean }) =>
            createElement(
                "div",
                { "data-options-sheet": props.visible ? "open" : "closed" },
                props.visible ? props.children : null,
            ),
        Platform: { OS: "ios", Version: "18.4", isPad: false },
        Pressable,
        FlatList: ({
            data,
            renderItem,
        }: {
            data: MediaItem[];
            renderItem: (row: { item: MediaItem }) => ReactNode;
        }) => data.map((item) => createElement("div", { key: item.key }, renderItem({ item }))),
        ScrollView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
        StyleSheet: {
            absoluteFill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
            create: <T extends Record<string, unknown>>(styles: T): T => styles,
            hairlineWidth: 1,
        },
        Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
        View,
    };
});

await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

await mock.module("expo-haptics", () => ({
    selectionAsync: () => Promise.resolve(),
}));

await mock.module("expo-glass-effect", () => ({
    GlassView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));

await mock.module("react-native-svg", () => ({
    default: (props: { children?: ReactNode }) => createElement("svg", null, props.children),
    Defs: () => null,
    LinearGradient: () => null,
    RadialGradient: () => null,
    Rect: () => null,
    Stop: () => null,
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => createElement("svg", null),
}));

await mock.module("../native/preferences", () => ({
    loadTerminalFontSize: () => Promise.resolve(storedTextSize),
    saveTerminalFontSize: (size: number) => {
        savedTextSizes.push(size);
        return Promise.resolve();
    },
}));

let activePreview: MediaItem[] | null = null;
const previews: { names: string[]; index: number }[] = [];
await mock.module("./media/MediaProvider", () => ({
    MediaProvider: ({ sessionId, children }: { sessionId: string; children: ReactNode }) =>
        createElement(
            SessionMediaContext.Provider,
            {
                value: {
                    sessionId,
                    cache: null,
                    attachmentsSupported: true,
                    htmlRenderSupported: false,
                    host: {},
                    openViewer: (items, index) => {
                        activePreview = items;
                        previews.push({ names: items.map((item) => item.name), index });
                    },
                    closeViewer: (items) => {
                        if (activePreview === items) activePreview = null;
                    },
                },
            },
            children,
        ),
}));
await mock.module("./media/ChatImage", () => ({
    ChatImage: ({ item }: { item: MediaItem }) => {
        const { openItem } = useMessageMedia();
        return createElement("button", { "aria-label": item.name, onClick: () => openItem(item) });
    },
}));

await mock.module("./close-session", () => ({
    confirmAndCloseSession: ({ session }: { session: { id: string; state?: string } }) => {
        closeCalls.push({
            sessionId: session.id,
            interrupted: session.state === "interrupted",
        });
    },
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { DropdownHost } = await import("../ui/Dropdown");
const { ChatGalleryHost } = await import("./media/ChatGallerySheet");
const { SessionMenuButton } = await import("./SessionMenuButton");

const theme = buildMobileTheme(bundledThemes[0].source);
const cleanups: (() => void)[] = [];

function seedProject(session: Omit<Project["sessions"][number], "createdAt">): void {
    useMobileStore.setState({
        projects: [
            {
                id: "p1",
                name: "Taskflow",
                path: "/tmp/tf",
                sessions: [{ createdAt: "2026-12-22T00:00:00Z", ...session }],
                attributes: [],
                createdAt: "2026-12-22T00:00:00Z",
            },
        ],
        tasks: [],
        sessionStatuses: { [session.id]: "working" },
    });
}

function seedLiveSdkSession(sessionId: string, activeTurnId: string | null): string {
    const key = makeSdkSessionKey("b1", sessionId);
    const base = sdkState([]);
    useSdkSessionStore.setState({
        sessions: {
            [key]: {
                ...base,
                sessionId,
                backendId: "b1",
                connectionState: "ready",
                snapshotMeta: {
                    ...base.snapshotMeta,
                    state: activeTurnId ? "working" : "idle",
                    activeTurnId,
                    agentType: "claude",
                },
            },
        },
    });
    sessionUi.setSynced(key, true);
    return key;
}

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    jest.useRealTimers();
    workspaceTarget.clear();
    document.body.innerHTML = "";
    closeCalls.length = 0;
    previews.length = 0;
    activePreview = null;
    mockTransport = null;
    useMobileStore.setState({ projects: [], tasks: [], sessionStatuses: {} });
    useSdkSessionStore.setState({ sessions: {} });
    sessionUi.clearAll();
});

async function mountMenu(sessionId: string, onChats?: () => void, terminalsSupported = true) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const connection = {
        backendId: "b1",
        transport: mockTransport,
        terminalsSupported,
    } as unknown as ConnectionContextValue;
    await act(async () => {
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <ChatGalleryHost>
                        <DropdownHost>
                            <SessionMenuButton sessionId={sessionId} onChats={onChats} />
                        </DropdownHost>
                    </ChatGalleryHost>
                </ThemeProvider>
            </ConnectionContext.Provider>,
        );
        await Promise.resolve();
    });
    cleanups.push(() => act(() => root.unmount()));
    return { container, root };
}

async function openMenu(container: HTMLElement) {
    const trigger = container.querySelector('button[aria-label="Session actions"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
        trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe("SessionMenuButton", () => {
    test("Chat gallery opens the SDK chat's unique images and disappears when it has none", async () => {
        mockTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s1", type: "claude", mode: "sdk", label: "Claude" });
        const key = seedLiveSdkSession("s1", null);
        const { container } = await mountMenu("s1");
        await openMenu(container);
        const gallery = () =>
            container.querySelector<HTMLButtonElement>('button[aria-label="Chat gallery"]');
        expect(gallery()).toBeNull();
        await act(async () => {
            useSdkSessionStore.setState({
                sessions: {
                    [key]: sdkState([
                        {
                            id: "first",
                            kind: "file_read",
                            turnId: "t",
                            createdAt: "",
                            path: "/tmp/tf/a.png",
                            status: "completed",
                        },
                        {
                            id: "second",
                            kind: "assistant_message",
                            turnId: "t",
                            createdAt: "",
                            text: "![a](./a.png) ![b](/b.jpg)",
                            streaming: false,
                        },
                    ]),
                },
            });
        });
        expect(gallery()).toBeTruthy();
        await act(async () => gallery()?.click());
        await act(async () =>
            container.querySelector<HTMLButtonElement>('button[aria-label="b.jpg"]')?.click(),
        );
        expect(previews).toEqual([{ names: ["a.png", "b.jpg"], index: 1 }]);
        // The first snapshot after reconnect can have no images until older pages arrive.
        await act(async () => {
            useSdkSessionStore.setState({
                sessions: { [key]: sdkState([], [], { snapshotEpoch: 2 }) },
            });
        });
        expect(container.textContent).toContain("b.jpg");
        expect(activePreview).not.toBeNull();
        const close = container.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
        await act(async () => close?.click());
        expect(container.textContent).not.toContain("a.png");
        expect(activePreview).toBeNull();
        await act(async () => {
            seedLiveSdkSession("s1", null);
        });
        await openMenu(container);
        expect(gallery()).toBeNull();
    });

    test("a timed-out page retries on a live socket and a same-chat alert closes the gallery and pager", async () => {
        jest.useFakeTimers();
        const cursors: string[] = [];
        mockTransport = {
            sendRequest: async <TRes,>(type: string, payload: unknown) => {
                if (type !== MSG.SDK_SESSION_HISTORY_PAGE) return {} as TRes;
                cursors.push((payload as { cursor: string }).cursor);
                if (cursors.length === 2) throw new Error("Timeout");
                return (
                    cursors.length === 1
                        ? { items: [], hasMore: true, nextCursor: "5" }
                        : {
                              items: [
                                  { kind: "file_read", path: "/older.png", status: "completed" },
                              ],
                              hasMore: false,
                          }
                ) as TRes;
            },
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s1", type: "claude", mode: "sdk", label: "Claude" });
        const key = seedLiveSdkSession("s1", null);
        useSdkSessionStore.setState({
            sessions: { [key]: sdkState([], [], { hasMoreHistory: true, historyCursor: "12" }) },
        });
        const { container } = await mountMenu("s1");
        expect(cursors).toEqual([]);
        await openMenu(container);
        expect(cursors).toEqual(["12", "5"]);
        await act(async () => {
            jest.advanceTimersByTime(500);
        });
        expect(cursors).toEqual(["12", "5", "5"]);
        jest.useRealTimers();
        const tap = async (name: string) =>
            act(async () =>
                container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)?.click(),
            );
        await tap("Chat gallery");
        await tap("older.png");
        expect(activePreview).not.toBeNull();
        await act(async () => {
            workspaceTarget.post({
                workspaceId: "project:p1",
                sessionId: "s1",
                requestId: "r1",
                reveal: false,
            });
        });
        expect(container.textContent).not.toContain("older.png");
        expect(activePreview).toBeNull();
    });

    test("stops retrying a failing gallery page and cancels a pending retry on session reset", async () => {
        jest.useFakeTimers();
        let attempts = 0;
        mockTransport = {
            sendRequest: async <TRes,>(type: string) => {
                if (type !== MSG.SDK_SESSION_HISTORY_PAGE) return {} as TRes;
                attempts++;
                throw new Error("Timeout");
            },
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s1", type: "claude", mode: "sdk", label: "Claude" });
        const key = seedLiveSdkSession("s1", null);
        const older = sdkState([], [], { hasMoreHistory: true, historyCursor: "12" });
        useSdkSessionStore.setState({ sessions: { [key]: older } });
        const { container } = await mountMenu("s1");
        expect(attempts).toBe(0);
        await openMenu(container);
        const wait = async () =>
            act(async () => {
                jest.advanceTimersByTime(5000);
            });
        await wait();
        await wait();
        await wait();
        expect(attempts).toBe(3);
        await act(async () => {
            useSdkSessionStore.setState({ sessions: { [key]: { ...older, snapshotEpoch: 2 } } });
        });
        expect(attempts).toBe(4);
        await act(async () => {
            useSdkSessionStore.setState({ sessions: {} });
        });
        await wait();
        expect(attempts).toBe(4);
    });

    test("exposes Session options, Stop (when working), and Close session for a live SDK session", async () => {
        const requests: { type: string; payload: unknown }[] = [];
        mockTransport = {
            sendRequest: async <TRes,>(type: string, payload: unknown) => {
                requests.push({ type, payload });
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s1", type: "claude", mode: "sdk", label: "Claude" });
        seedLiveSdkSession("s1", "turn-1");

        const { container } = await mountMenu("s1");
        await openMenu(container);

        expect(container.querySelector('button[aria-label="Session options"]')).not.toBeNull();
        expect(container.querySelector('button[aria-label="Stop"]')).not.toBeNull();
        expect(container.querySelector('button[aria-label="Close session"]')).not.toBeNull();

        // Tap Stop -> sends soft interrupt for turn-1.
        await act(async () => {
            container
                .querySelector('button[aria-label="Stop"]')
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(requests).toEqual([
            {
                type: MSG.SDK_SESSION_INTERRUPT,
                payload: { sessionId: "s1", force: false, turnId: "turn-1" },
            },
        ]);

        // Re-open -> Stop is now Stopping… (disabled) and Session options opens the sheet.
        await openMenu(container);
        const stopping = container.querySelector<HTMLButtonElement>(
            'button[aria-label="Stopping…"]',
        );
        expect(stopping?.disabled).toBe(true);
        await act(async () => {
            container
                .querySelector('button[aria-label="Session options"]')
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(container.querySelector('[data-options-sheet="open"]')).not.toBeNull();

        // Close session triggers confirmation helper.
        await openMenu(container);
        await act(async () => {
            container
                .querySelector('button[aria-label="Close session"]')
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(closeCalls).toEqual([{ sessionId: "s1", interrupted: false }]);
    });

    test("disables Stop until synced and ignores stale-turn Stop taps", async () => {
        const requests: unknown[] = [];
        mockTransport = {
            sendRequest: async <TRes,>(type: string, payload: unknown) => {
                requests.push({ type, payload });
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s1", type: "claude", mode: "sdk", label: "Claude" });
        const key = seedLiveSdkSession("s1", "turn-1");
        sessionUi.setSynced(key, false);

        const { container } = await mountMenu("s1");
        await openMenu(container);
        const stopBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
        expect(stopBtn?.disabled).toBe(true);

        // Once synced, Stop enables; if turn changes before the click lands, interrupt is ignored.
        await act(async () => {
            sessionUi.setSynced(key, true);
            await Promise.resolve();
        });
        const enabledStop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
        expect(enabledStop?.disabled).toBe(false);

        // Advance activeTurnId in the store directly before the handler runs to simulate a race.
        const current = useSdkSessionStore.getState().sessions[key];
        if (!current) throw new Error("missing session");
        await act(async () => {
            useSdkSessionStore.setState({
                sessions: {
                    [key]: {
                        ...current,
                        snapshotMeta: { ...current.snapshotMeta, activeTurnId: "turn-2" },
                    },
                },
            });
            enabledStop?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(requests).toHaveLength(0);
    });

    test("hides Session options and Stop for interrupted SDK sessions", async () => {
        mockTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        seedProject({
            id: "s-int",
            type: "claude",
            mode: "sdk",
            state: "interrupted",
            label: "Claude",
        });

        const { container } = await mountMenu("s-int");
        await openMenu(container);
        expect(container.querySelector('button[aria-label="Session options"]')).toBeNull();
        expect(container.querySelector('button[aria-label="Stop"]')).toBeNull();
        expect(container.querySelector('button[aria-label="Close session"]')).not.toBeNull();
    });

    test("offers Chats first, only where the host can open them", async () => {
        mockTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        seedProject({
            id: "s-chats",
            type: "claude",
            mode: "sdk",
            state: "interrupted",
            label: "Claude",
        });
        const labels = (container: HTMLElement) =>
            Array.from(container.querySelectorAll("button"))
                .map((button) => button.getAttribute("aria-label"))
                .filter((label) => label === "Chats" || label === "Close session");

        const pane = await mountMenu("s-chats");
        await openMenu(pane.container);
        expect(labels(pane.container)).toEqual(["Close session"]);

        let opened = 0;
        const phone = await mountMenu("s-chats", () => {
            opened += 1;
        });
        await openMenu(phone.container);
        expect(labels(phone.container)).toEqual(["Chats", "Close session"]);
        await act(async () => {
            phone.container
                .querySelector('button[aria-label="Chats"]')
                ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
        expect(opened).toBe(1);
    });

    describe("the notification setting", () => {
        let answer: () => Promise<unknown>;
        let requests: { type: string; payload: unknown }[];

        beforeEach(() => {
            answer = () => Promise.resolve({ ok: true });
            requests = [];
            mockTransport = {
                sendRequest: async <TRes,>(type: string, payload: unknown) => {
                    if (type !== MSG.SESSION_SET_NOTIFICATIONS) return {} as TRes;
                    requests.push({ type, payload });
                    return (await answer()) as TRes;
                },
                subscribeEvents: () => () => {},
            };
        });

        const seedChat = (notifications?: ChatNotifications) =>
            seedProject({
                id: "s1",
                type: "claude",
                mode: "sdk",
                label: "Claude",
                ...(notifications ? { notifications } : {}),
            });

        async function press(button: Element | null | undefined) {
            expect(button).toBeTruthy();
            await act(async () => {
                button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
                await Promise.resolve();
                await Promise.resolve();
            });
        }

        async function openOptions(notifications?: ChatNotifications) {
            seedChat(notifications);
            seedLiveSdkSession("s1", null);
            const { container } = await mountMenu("s1");
            await openMenu(container);
            await press(container.querySelector('button[aria-label="Session options"]'));
            const chips = () =>
                Array.from(
                    container.querySelectorAll(
                        '[role="radiogroup"][aria-label="Notifications"] [role="radio"]',
                    ),
                );
            return {
                container,
                chip: (label: string) => chips().find((c) => c.textContent === label),
                labels: () => chips().map((c) => c.textContent),
                chosen: () =>
                    chips()
                        .filter((c) => c.getAttribute("aria-checked") === "true")
                        .map((c) => c.textContent),
            };
        }

        test("shows the chat's value, Default when it has none", async () => {
            const { labels, chosen, container } = await openOptions();
            expect(labels()).toEqual(["Default", "On", "Off"]);
            expect(chosen()).toEqual(["Default"]);
            expect(container.textContent).toContain(
                "Chats started from this one get the same setting.",
            );
            await act(async () => seedChat("on"));
            expect(chosen()).toEqual(["On"]);
            await act(async () => seedChat("off"));
            expect(chosen()).toEqual(["Off"]);
        });

        test("each choice is sent, and shows once the chat has it", async () => {
            const { chip, chosen } = await openOptions("on");
            await press(chip("Default"));
            await press(chip("On"));
            await press(chip("Off"));
            expect(requests.map((r) => r.payload)).toEqual([
                { sessionId: "s1", notifications: null },
                { sessionId: "s1", notifications: "on" },
                { sessionId: "s1", notifications: "off" },
            ]);
            expect(chosen()).toEqual(["On"]);
        });

        test("a failure shows in the sheet until the next choice", async () => {
            const { chip, container } = await openOptions();
            answer = () => Promise.reject(new Error("Session not found"));
            await press(chip("On"));
            const alert = () => container.querySelector('[role="alert"]')?.textContent;
            expect(alert()).toBe("Session not found");
            answer = () => Promise.resolve({ ok: true });
            await press(chip("On"));
            expect(alert()).toBeUndefined();
        });

        test("an older Mac's refusal says to update it", async () => {
            const { chip, container } = await openOptions();
            answer = () =>
                Promise.reject(
                    new Error(
                        'Message type "session:set-notifications" is not permitted for mobile',
                    ),
                );
            await press(chip("On"));
            expect(container.querySelector('[role="alert"]')?.textContent).toBe(
                "Update Taskflow on this machine to use this.",
            );
        });
    });

    const menuLabels = (container: HTMLElement) =>
        Array.from(container.querySelectorAll<HTMLButtonElement>("button"))
            .filter((button) => !button.getAttribute("aria-label")?.startsWith("Session actions"))
            .map((button) => button.getAttribute("aria-label"));
    const item = (container: HTMLElement, label: string) => {
        const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
        if (!found) throw new Error(`No "${label}"`);
        return found;
    };
    const pick = async (container: HTMLElement, label: string) => {
        await openMenu(container);
        await act(async () => {
            item(container, label).dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });
    };

    test("a terminal's menu has Chats, text size, Rename and Close", async () => {
        const requests: { type: string; payload: unknown }[] = [];
        mockTransport = {
            sendRequest: async <TRes,>(type: string, payload: unknown) => {
                requests.push({ type, payload });
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s-cli", type: "shell", mode: "cli", label: "zsh" });
        const pane = await mountMenu("s-cli");
        await openMenu(pane.container);
        const own = ["Smaller text", "Larger text", "Rename", "Close session"];
        expect(menuLabels(pane.container).filter((label) => own.includes(label ?? ""))).toEqual(
            own,
        );
        expect(menuLabels(pane.container)).not.toContain("Chats");
        const phone = await mountMenu("s-cli", () => {});
        await openMenu(phone.container);
        expect(menuLabels(phone.container)).toContain("Chats");

        const { container } = await mountMenu("s-cli");
        await pick(container, "Rename");
        expect(prompts.at(-1)?.current).toBe("zsh");
        prompts.at(-1)?.rename("   ");
        expect(requests).toEqual([]);
        prompts.at(-1)?.rename("  build ");
        expect(requests).toEqual([
            { type: MSG.SESSION_RENAME, payload: { sessionId: "s-cli", label: "build" } },
        ]);

        await pick(container, "Close session");
        expect(closeCalls).toEqual([{ sessionId: "s-cli", interrupted: false }]);
    });

    test("a chat can be renamed while it works and once it is interrupted", async () => {
        const requests: { type: string; payload: unknown }[] = [];
        mockTransport = {
            sendRequest: async <TRes,>(type: string, payload: unknown) => {
                requests.push({ type, payload });
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };
        const chat = { id: "s1", type: "claude", mode: "sdk", label: "Fix login" } as const;
        seedProject(chat);
        seedLiveSdkSession("s1", "turn-1");
        const live = await mountMenu("s1");
        await openMenu(live.container);
        const own = ["Rename", "Session options", "Stop", "Close session"];
        expect(menuLabels(live.container).filter((label) => own.includes(label ?? ""))).toEqual(
            own,
        );
        await act(async () => item(live.container, "Rename").click());
        expect(prompts.at(-1)?.current).toBe("Fix login");
        prompts.at(-1)?.rename(" Login page ");
        expect(requests).toEqual([
            { type: MSG.SESSION_RENAME, payload: { sessionId: "s1", label: "Login page" } },
        ]);

        useSdkSessionStore.setState({ sessions: {} });
        seedProject({ ...chat, state: "interrupted" });
        const interrupted = await mountMenu("s1");
        await openMenu(interrupted.container);
        expect(menuLabels(interrupted.container)).toContain("Rename");
    });

    test("confirming a chat's default name keeps it, and any other unchanged name sends nothing", async () => {
        const requests: { type: string; payload: unknown }[] = [];
        mockTransport = {
            sendRequest: async <TRes,>(type: string, payload: unknown) => {
                requests.push({ type, payload });
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };
        const chat = { id: "s1", type: "claude", mode: "sdk", label: "Claude" } as const;
        seedProject({ ...chat, labelSource: "generated" });
        const named = await mountMenu("s1");
        await pick(named.container, "Rename");
        prompts.at(-1)?.rename("Claude");
        expect(requests).toEqual([]);

        seedProject({ ...chat, labelSource: "default" });
        const unnamed = await mountMenu("s1");
        await pick(unnamed.container, "Rename");
        prompts.at(-1)?.rename("Claude");
        expect(requests).toEqual([
            { type: MSG.SESSION_RENAME, payload: { sessionId: "s1", label: "Claude" } },
        ]);
    });

    test("text size stops at 8 and 20", async () => {
        mockTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s-cli", type: "shell", mode: "cli", label: "zsh" });
        const { container } = await mountMenu("s-cli");
        for (let size = 13; size <= 20; size += 1) await pick(container, "Larger text");
        expect(savedTextSizes.at(-1)).toBe(20);
        await openMenu(container);
        expect(item(container, "Larger text").disabled).toBe(true);
        expect(item(container, "Smaller text").disabled).toBe(false);
        await openMenu(container);
        for (let size = 19; size >= 8; size -= 1) await pick(container, "Smaller text");
        expect(savedTextSizes.at(-1)).toBe(8);
        await openMenu(container);
        expect(item(container, "Smaller text").disabled).toBe(true);
    });

    test("a terminal on an older machine has nothing but Chats", async () => {
        mockTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        seedProject({ id: "s-cli", type: "claude", mode: "cli", label: "Claude" });
        const pane = await mountMenu("s-cli", undefined, false);
        expect(pane.container.querySelector('button[aria-label="Session actions"]')).toBeNull();
        const phone = await mountMenu("s-cli", () => {}, false);
        await openMenu(phone.container);
        expect(menuLabels(phone.container)).toContain("Chats");
        expect(menuLabels(phone.container)).not.toContain("Close session");
    });
});
