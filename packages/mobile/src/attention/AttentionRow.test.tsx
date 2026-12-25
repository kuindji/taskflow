import { afterEach, expect, mock, test } from "bun:test";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    bundledThemes,
    type AttentionReason,
    type SdkPendingApprovalRequest,
} from "@taskflow/shared";
import type { ReactNode } from "react";

import type { AttentionRow as AttentionRowModel } from "../lib/attention-list";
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
await mock.module("../sidebar/StatusDot", () => ({
    StatusDot: () => createElement("i", { "data-dot": "" }),
}));
await mock.module("../ui/PenIcon", () => ({
    PenIcon: (props: { name: string }) => createElement("i", { "data-icon": props.name }),
}));
await mock.module("../ui/AppText", () => ({
    AppText: (props: { children?: ReactNode; weight?: string; style?: unknown }) =>
        createElement(
            "span",
            { "data-weight": props.weight, "data-style": JSON.stringify(props.style) },
            props.children,
        ),
}));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { AttentionRow } = await import("./AttentionRow");

const theme = buildMobileTheme(bundledThemes[0].source);
const container = document.createElement("div");
let root = createRoot(container);
afterEach(() => {
    act(() => root.unmount());
    root = createRoot(container);
});

function show(
    reason: AttentionReason,
    approval?: SdkPendingApprovalRequest,
    transport: SdkTransport | null = null,
): void {
    const row = {
        sessionId: "s1",
        pill: { type: "claude", label: "Export to CSV", status: "idle" },
        place: "Usage Tray",
        attention: { reason, since: "2026-12-24T10:00:00.000Z", approval },
    } as AttentionRowModel;
    act(() =>
        root.render(
            <ThemeProvider theme={theme}>
                <AttentionRow
                    row={row}
                    now={new Date("2026-12-24T10:03:00.000Z")}
                    transport={transport}
                    isSettled={() => true}
                    onPress={() => {}}
                />
            </ThemeProvider>,
        ),
    );
}
const reasonStyle = () =>
    Array.from(container.querySelectorAll("span")).at(-1)?.getAttribute("data-style") ?? "";

test("an unsent answer has the pencil instead of the dot, and a quiet reason", () => {
    show("unsent");
    expect(container.textContent).toBe("Export to CSV3mUsage Trayunsent answer");
    expect(container.querySelector('[data-icon="edit"]')).not.toBeNull();
    expect(container.querySelector("[data-dot]")).toBeNull();
    expect(reasonStyle()).toContain(theme.cardMutedForeground);

    show("approval");
    expect(container.querySelector('[data-icon="edit"]')).toBeNull();
    expect(container.querySelector("[data-dot]")).not.toBeNull();
    expect(reasonStyle()).toContain(theme.warning);
});

test("an approval is answered from the row, but not while nothing can be sent", async () => {
    const approval: SdkPendingApprovalRequest = {
        requestId: "r1",
        sessionId: "s1",
        turnId: "t1",
        kind: "approval",
        requestKind: "command",
        title: "Run command",
        command: "bun run build",
        createdAt: "2026-12-24T10:00:00.000Z",
        options: ["allow_once", "deny"],
    };
    const sent: unknown[] = [];
    const transport = {
        sendRequest: (_type: string, payload: unknown) => {
            sent.push(payload);
            return Promise.resolve({});
        },
    } as unknown as SdkTransport;
    const press = (label: string) =>
        act(async () =>
            container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click(),
        );

    show("approval", approval);
    expect(container.textContent).toContain("needs approval · Run command");
    expect(container.textContent).toContain("bun run build");
    await press("Allow once");
    expect(sent).toEqual([]);

    show("approval", approval, transport);
    await press("Deny");
    expect(sent).toEqual([{ sessionId: "s1", requestId: "r1", decision: "deny" }]);
});
