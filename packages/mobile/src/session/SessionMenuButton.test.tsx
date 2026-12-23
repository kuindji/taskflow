import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { forwardRef, useImperativeHandle, type ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { bundledThemes, MSG, type ChatNotifications, type Project } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { sdkState } from "../lib/session-test-fixtures";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import { sessionUi } from "./session-ui-store";

const closeCalls: { sessionId: string; interrupted: boolean }[] = [];
let mockTransport: SdkTransport | null = null;

await mock.module("react-native", () => {
    const View = forwardRef(function MockView(
        props: { children?: ReactNode; accessibilityRole?: string; accessibilityLabel?: string },
        ref,
    ) {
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

await mock.module("./close-session", () => ({
    confirmAndCloseSession: (args: { sessionId: string; interrupted: boolean }) => {
        closeCalls.push({ sessionId: args.sessionId, interrupted: args.interrupted });
    },
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { DropdownHost } = await import("../ui/Dropdown");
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
    document.body.innerHTML = "";
    closeCalls.length = 0;
    mockTransport = null;
    useMobileStore.setState({ projects: [], tasks: [], sessionStatuses: {} });
    useSdkSessionStore.setState({ sessions: {} });
    sessionUi.clearAll();
});

async function mountMenu(sessionId: string, onChats?: () => void) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const connection = {
        backendId: "b1",
        transport: mockTransport,
    } as unknown as ConnectionContextValue;
    await act(async () => {
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <DropdownHost>
                        <SessionMenuButton sessionId={sessionId} onChats={onChats} />
                    </DropdownHost>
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

    test("shows only Close session for interrupted SDK sessions and renders nothing for CLI sessions", async () => {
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

        act(() => {
            seedProject({ id: "s-cli", type: "shell", mode: "cli", label: "zsh" });
        });
        const cliMount = await mountMenu("s-cli");
        expect(cliMount.container.querySelector('button[aria-label="Session actions"]')).toBeNull();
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
});
