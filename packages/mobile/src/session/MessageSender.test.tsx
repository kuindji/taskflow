import { afterEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import { bundledThemes, type SdkMessageSender, type SdkSteerState } from "@taskflow/shared";

import type { FeedRow } from "../lib/feed-rows";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { SessionActions } from "./SessionContexts";

interface FakeProps {
    children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
    style?: unknown;
    onPress?: () => void;
    accessibilityLabel?: string;
}

/** Draws the element with its style as JSON, for the colours. */
const fake = (tag: string) => (props: FakeProps) =>
    createElement(
        tag,
        {
            "aria-label": props.accessibilityLabel,
            "data-style": JSON.stringify(props.style),
            onClick: props.onPress,
        },
        typeof props.children === "function" ? props.children({ pressed: false }) : props.children,
    );

await mock.module("react-native", () => ({
    Pressable: fake("button"),
    StyleSheet: { create: <T extends Record<string, unknown>>(styles: T): T => styles },
    Text: fake("span"),
    View: fake("div"),
}));
await mock.module("./media/ChatImage", () => ({ ChatImage: () => null }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { SessionActionsContext } = await import("./SessionContexts");
const { UserTurn } = await import("./UserTurn");
const { QueuedRow } = await import("./QueuedRow");

const theme = buildMobileTheme(bundledThemes[0].source);
const SENDER: SdkMessageSender = { sessionId: "s2", label: "Astra: iPad", canReply: true };
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    useMobileStore.getState().reset();
});

const sent = (sender?: SdkMessageSender, steer?: SdkSteerState) => {
    const row: Extract<FeedRow, { kind: "user" }> = {
        kind: "user",
        id: "u1",
        text: "I need the iPad",
        truncated: false,
        attachments: undefined,
        sender,
        steer,
    };
    return <UserTurn row={row} />;
};
const queued = (sender?: SdkMessageSender) => {
    const row: Extract<FeedRow, { kind: "queued" }> = {
        kind: "queued",
        id: "queued:q1",
        promptId: "q1",
        text: "I need the iPad",
        pending: false,
        held: false,
        uncertain: false,
        canSendNow: false,
        readOnly: false,
        sender,
    };
    return <QueuedRow row={row} />;
};

function mount(row: ReactNode, chatOpener: SessionActions["chatOpener"]) {
    const actions: SessionActions = {
        sessionKey: "b:s1",
        readOnly: false,
        loadDetail: () => Promise.resolve(),
        respondApproval: () => Promise.resolve(),
        respondInput: () => Promise.resolve(),
        answerSecret: () => Promise.resolve(),
        promoteQueuedPrompt: () => Promise.resolve(),
        removeQueuedPrompt: () => Promise.resolve(),
        chatOpener,
    };
    const container = document.createElement("div");
    const root = createRoot(container);
    cleanups.push(() => act(() => root.unmount()));
    act(() =>
        root.render(
            <ThemeProvider theme={theme}>
                <SessionActionsContext.Provider value={actions}>
                    {row}
                </SessionActionsContext.Provider>
            </ThemeProvider>,
        ),
    );
    return {
        container,
        button: () =>
            container.querySelector<HTMLButtonElement>('[aria-label="Open chat Astra: iPad"]'),
    };
}

for (const [name, row] of [
    ["sent", sent],
    ["queued", queued],
] as const) {
    test(`a ${name} message names the agent, and the press opens its chat`, () => {
        const opened: string[] = [];
        const { container, button } = mount(row(SENDER), (id) => () => opened.push(id));
        expect(container.textContent).toContain("from Astra: iPad");
        act(() => button()?.click());
        expect(opened).toEqual(["s2"]);
    });

    test(`a ${name} message of a closed chat names the agent without a button`, () => {
        const { container, button } = mount(row(SENDER), () => null);
        expect(container.textContent).toContain("from Astra: iPad");
        expect(button()).toBeNull();
    });

    test(`the owner's ${name} message names nobody`, () => {
        const { container } = mount(row(), () => () => {});
        expect(container.textContent).not.toContain("from");
    });
}

test("the name follows its chat as it closes and opens again", () => {
    let isOpen = true;
    const { button } = mount(sent(SENDER), () => (isOpen ? () => {} : null));
    const change = (open: boolean) =>
        act(() => {
            isOpen = open;
            useMobileStore.setState({ projects: [] });
        });
    expect(button()).not.toBeNull();
    change(false);
    expect(button()).toBeNull();
    change(true);
    expect(button()).not.toBeNull();
});

test("a message sent into a turn says whether the agent has read it", () => {
    const textOf = (steer?: SdkSteerState) =>
        mount(sent(undefined, steer), () => null).container.textContent;
    expect(textOf("waiting")).toBe("I need the iPadSteer · waiting to be read");
    expect(textOf("sent")).toBe("I need the iPadSteer");
    expect(textOf()).toBe("I need the iPad");
});

test("an agent's message has a neutral bubble instead of the owner's", () => {
    const styleOf = (sender?: SdkMessageSender) =>
        mount(sent(sender), () => null).container.innerHTML;
    expect(styleOf()).toContain(theme.userBubble);
    const agents = styleOf(SENDER);
    expect(agents).not.toContain(theme.userBubble);
    expect(agents).toContain(theme.card);
    expect(agents).toContain(theme.border);
});
