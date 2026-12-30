import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, type SdkPendingApprovalRequest } from "@taskflow/shared";
import type { ReactNode } from "react";

import type { ChatRow as ChatRowModel } from "../lib/chat-list";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
await mock.module("react-native", () => ({
    Pressable: (props: {
        children?: ReactNode;
        accessibilityLabel?: string;
        disabled?: boolean;
        onPress?: () => void;
    }) =>
        createElement(
            "button",
            {
                "aria-label": props.accessibilityLabel,
                disabled: props.disabled,
                onClick: props.onPress,
            },
            props.children,
        ),
    StyleSheet: { create: <T,>(styles: T): T => styles },
    View: Box,
}));
await mock.module("./StatusDot", () => ({
    StatusDot: (props: { status: string }) => createElement("i", { "data-dot": props.status }),
}));
await mock.module("../ui/PenIcon", () => ({
    PenIcon: (props: { name: string }) => createElement("i", { "data-icon": props.name }),
}));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Button", () => {
    const Press = (props: { label: string; disabled?: boolean; onPress: () => void }) =>
        createElement("button", { disabled: props.disabled, onClick: props.onPress }, props.label);
    return { Button: Press, TextButton: Press };
});

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { ChatRow } = await import("./ChatRow");

const theme = buildMobileTheme(bundledThemes[0].source);
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let opened = 0;
beforeEach(() => {
    opened = 0;
    container = document.createElement("div");
    root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const row = (patch: Partial<ChatRowModel> = {}): ChatRowModel => ({
    sessionId: "s1",
    createdAt: "2026-12-24T10:00:00.000Z",
    state: { group: "working", text: "working", status: "working" },
    pill: {
        sessionId: "s1",
        type: "claude",
        label: "Export to CSV",
        createdAt: "2026-12-24T10:00:00.000Z",
        mode: "sdk",
        state: "live",
        status: "working",
        pending: 0,
        pendingKind: null,
        attention: null,
    },
    workspaceId: "t1",
    project: "Usage Tray",
    task: "Reports",
    branch: "task/reports",
    ...patch,
});
function asking(approval: Partial<SdkPendingApprovalRequest>): ChatRowModel {
    const { pill } = row();
    const request = {
        sessionId: "s1",
        requestId: "r1",
        title: "Run a command",
        options: ["deny", "allow_once"],
        ...approval,
    } as SdkPendingApprovalRequest;
    return row({
        state: { group: "needs-you", text: "needs approval", status: "input" },
        pill: { ...pill, attention: { reason: "approval", since: null, approval: request } },
    });
}
const show = (model: ChatRowModel, transport: SdkTransport | null = null) =>
    act(() =>
        root.render(
            <ThemeProvider theme={theme}>
                <ChatRow
                    row={model}
                    now={new Date("2026-12-24T10:03:00.000Z")}
                    selected={false}
                    transport={transport}
                    isSettled={() => true}
                    onPress={() => (opened += 1)}
                />
            </ThemeProvider>,
        ),
    );
const icon = (name: string) => container.querySelector(`[data-icon="${name}"]`);
const press = (label: string) =>
    act(async () => {
        const button = Array.from(container.querySelectorAll("button")).find(
            (element) => element.textContent === label,
        );
        if (!button) throw new Error(`No "${label}" in ${container.textContent}`);
        button.click();
    });

test("says where the chat is, its branch and what it does", () => {
    show(row());
    expect(container.textContent).toBe("Export to CSV3mUsage Tray / Reportstask/reportsworking");
    expect(icon("git-branch")).not.toBeNull();
    expect(container.querySelector("[data-dot]")?.getAttribute("data-dot")).toBe("working");
    act(() => container.querySelector("button")?.click());
    expect(opened).toBe(1);
});

test("without a task and a branch, only the project and the state are there", () => {
    show(row({ task: null, branch: null }));
    expect(container.textContent).toBe("Export to CSV3mUsage Trayworking");
    expect(icon("git-branch")).toBeNull();
});

test("an unsent answer has the pencil instead of the dot", () => {
    show(row({ state: { group: "unsent", text: "unsent answer", status: undefined } }));
    expect(icon("edit")).not.toBeNull();
    expect(container.querySelector("[data-dot]")).toBeNull();
});

test("a request with nothing but a title shows it", () => {
    show(asking({}));
    expect(container.textContent).toContain("task/reportsneeds approval · Run a command");
});

test("an answer goes to the row's own chat and doesn't open it", async () => {
    const sent: { type: string; payload: unknown }[] = [];
    const transport: SdkTransport = {
        sendRequest: async <TRes,>(type: string, payload: unknown) => {
            sent.push({ type, payload });
            return {} as TRes;
        },
        subscribeEvents: () => () => {},
    };
    show(asking({ command: "bun test" }), transport);
    await press("Allow once");
    expect(sent).toMatchObject([{ payload: { sessionId: "s1", requestId: "r1" } }]);
    expect(opened).toBe(0);
});
