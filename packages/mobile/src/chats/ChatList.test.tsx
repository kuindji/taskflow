import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, MSG, type ClosedChat, type Task } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

let alert: { title: string; buttons: { text: string; onPress?: () => void }[] } | null = null;
let longPress: (() => void) | undefined;

await mock.module("react-native", () => ({
    ActivityIndicator: () => null,
    Alert: {
        alert: (title: string, _message: string, buttons: { text: string }[]) => {
            alert = { title, buttons };
        },
    },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
    Pressable: (props: {
        children?: ReactNode;
        onPress?: () => void;
        onLongPress?: () => void;
        disabled?: boolean;
        accessibilityActions?: { name: string }[];
    }) => {
        longPress = props.disabled ? undefined : props.onLongPress;
        return createElement(
            "button",
            {
                type: "button",
                disabled: props.disabled,
                "data-actions": props.accessibilityActions?.map(({ name }) => name).join(),
                onClick: props.onPress,
            },
            props.children,
        );
    },
    RefreshControl: () => null,
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("@legendapp/list/react-native", () => ({
    LegendList: <T,>(props: {
        ListFooterComponent?: ReactNode;
        data: T[];
        keyExtractor: (item: T) => string;
        renderItem: (info: { item: T }) => ReactElement;
    }) => [
        ...props.data.map((item) =>
            createElement("div", { key: props.keyExtractor(item) }, props.renderItem({ item })),
        ),
        createElement("div", { key: "footer" }, props.ListFooterComponent),
    ],
}));
await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
await mock.module("../connection/useSocketUp", () => ({ useSocketUp: () => true }));
await mock.module("../session/attachment-drafts-store", () => ({
    attachmentDrafts: { disposeSession: () => {} },
}));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { ChatList } = await import("./ChatList");

const theme = buildMobileTheme(bundledThemes[0].source);

let sent: { type: string; payload: unknown }[] = [];
let opened: { id: string; restored: boolean }[] = [];
/** Answers instead of the usual reply. */
let answers: Record<string, () => Promise<unknown>> = {};
let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

const settle = () =>
    act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });

async function show(chat: Partial<ClosedChat>, terminalsSupported = true): Promise<void> {
    const closed: ClosedChat = {
        id: "s1",
        type: "claude",
        mode: "cli",
        label: "Fix login",
        createdAt: "2026-12-22T10:00:00Z",
        closedAt: "2026-12-22T11:00:00Z",
        restorable: true,
        ...chat,
    };
    const transport: SdkTransport = {
        sendRequest: async <TRes,>(type: string, payload: unknown) => {
            sent.push({ type, payload });
            const answer = answers[type];
            if (answer) return (await answer()) as TRes;
            const replies: Record<string, unknown> = {
                [MSG.CLOSED_CHAT_LIST]: { chats: [closed] },
                [MSG.CLOSED_CHAT_RESTORE]: { sessionId: "s1", outcome: "resumed" },
                [MSG.TASK_LIST]: { tasks: [] },
            };
            return (replies[type] ?? {}) as TRes;
        },
        subscribeEvents: () => () => {},
    };
    const connection = {
        backendId: "b1",
        transport,
        readyEpoch: 1,
        terminalsSupported,
    } as unknown as ConnectionContextValue;
    await act(async () =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <ChatList
                        owner={{ taskId: "t1" }}
                        topInset={100}
                        onOpenChat={(id, restored) => opened.push({ id, restored })}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        ),
    );
    await settle();
}

const row = (): HTMLButtonElement => {
    const found = container.querySelector("button");
    if (!found) throw new Error("No row");
    return found;
};
const text = () => container.textContent ?? "";
const types = () => sent.map(({ type }) => type);
async function deleteRow(): Promise<void> {
    act(() => longPress?.());
    await act(async () => alert?.buttons.find((button) => button.text === "Delete")?.onPress?.());
    await settle();
}

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    sent = [];
    opened = [];
    answers = {};
    alert = null;
    longPress = undefined;
});
afterEach(() => {
    act(() => root.unmount());
    useMobileStore.getState().reset();
});

describe("an open chat", () => {
    const openTask: Task = {
        id: "t1",
        projectId: "p1",
        title: "t1",
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions: [
            { id: "s2", type: "claude", mode: "sdk", label: "Running", createdAt: "2026-12-22" },
        ],
        attributes: [],
        createdAt: "2026-12-22",
        status: "active",
        archivedAt: null,
        pinned: false,
    };

    test("is listed above the closed ones, and a tap shows it without a restore", async () => {
        useMobileStore.setState({ tasks: [openTask] });
        await show({});
        expect(text().indexOf("Running")).toBeLessThan(text().indexOf("Fix login"));
        expect(text().startsWith("Open")).toBe(true);
        expect(row().dataset.actions).toBeUndefined();
        await act(async () => row().click());
        expect(opened).toEqual([{ id: "s2", restored: false }]);
        expect(types()).not.toContain(MSG.CLOSED_CHAT_RESTORE);
    });

    test("doesn't wait for the closed ones", async () => {
        answers[MSG.CLOSED_CHAT_LIST] = () => new Promise(() => {});
        useMobileStore.setState({ tasks: [openTask] });
        await show({});
        expect(text()).toContain("Running");
    });

    test("is listed on a machine without chat history, with the note", async () => {
        answers[MSG.CLOSED_CHAT_LIST] = async () => {
            throw new Error(`No handler for message type: ${MSG.CLOSED_CHAT_LIST}`);
        };
        useMobileStore.setState({ tasks: [openTask] });
        await show({});
        expect(text()).toContain("Running");
        expect(text()).toContain("Update Taskflow on this machine to see closed chats.");
    });

    test("tapped during another chat's restore, it stays the one shown", async () => {
        const { promise, resolve } = Promise.withResolvers<unknown>();
        answers[MSG.CLOSED_CHAT_RESTORE] = () => promise;
        useMobileStore.setState({ tasks: [openTask] });
        await show({});
        const [running, closed] = Array.from(container.querySelectorAll("button"));
        await act(async () => closed?.click());
        await act(async () => running?.click());
        resolve({ sessionId: "s1", outcome: "resumed" });
        await settle();
        expect(opened).toEqual([{ id: "s2", restored: false }]);
    });
});

describe("a closed terminal chat", () => {
    test("comes back on a tap, in this device's colours", async () => {
        await show({});
        expect(text()).not.toContain("Desktop only");
        await act(async () => row().click());
        await settle();
        expect(sent.find(({ type }) => type === MSG.CLOSED_CHAT_RESTORE)?.payload).toEqual({
            sessionId: "s1",
            terminalColors: theme.terminal,
        });
        expect(opened).toEqual([{ id: "s1", restored: true }]);
    });

    test("can be deleted", async () => {
        await show({});
        expect(row().dataset.actions).toBe("delete");
        await deleteRow();
        expect(types()).toContain(MSG.CLOSED_CHAT_DELETE);
    });

    test("says why it can't be restored, and can still be deleted", async () => {
        await show({ restorable: false, reason: "The conversation is gone." });
        expect(text()).toContain("Can't be restored. The conversation is gone.");
        await deleteRow();
        expect(types()).toContain(MSG.CLOSED_CHAT_DELETE);
    });

    test("on a machine without terminals it asks for an update and does nothing", async () => {
        await show({}, false);
        expect(text()).toContain("Update Taskflow on this machine to open terminals here.");
        expect(row().disabled).toBe(true);
        expect(row().dataset.actions).toBeUndefined();
        expect(longPress).toBeUndefined();
    });

    test("an SDK chat isn't affected by that", async () => {
        await show({ mode: "sdk" }, false);
        expect(text()).not.toContain("Update Taskflow");
        expect(row().disabled).toBe(false);
    });
});
