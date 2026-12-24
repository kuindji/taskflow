import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { useMobileStore } from "@taskflow/mobile-core";
import type { SdkTransport } from "@taskflow/session-ui/core";
import {
    bundledThemes,
    MSG,
    type AgentType,
    type AppSettings,
    type SessionCreatePayload,
} from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import type { WorkspaceModel } from "../lib/sidebar-model";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

await mock.module("react-native", () => ({
    Modal: (props: { visible: boolean; children?: ReactNode }) =>
        props.visible ? createElement("div", null, props.children) : null,
    Pressable: (props: {
        children?: ReactNode;
        onPress?: () => void;
        disabled?: boolean;
        accessibilityRole?: string;
        accessibilityState?: { checked?: boolean };
    }) =>
        createElement(
            "button",
            {
                type: "button",
                role: props.accessibilityRole,
                "aria-checked": props.accessibilityState?.checked,
                disabled: props.disabled,
                onClick: props.onPress,
            },
            props.children,
        ),
    ScrollView: Box,
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: (props: { children?: ReactNode; accessibilityLabel?: string }) =>
        createElement("div", { "aria-label": props.accessibilityLabel }, props.children),
}));
await mock.module("react-native-safe-area-context", () => ({ SafeAreaView: Box }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));
await mock.module("../ui/Chrome", () => ({ BOTTOM_SKIRT_HEIGHT: 28 }));
await mock.module("../ui/SheetChrome", () => ({ SheetFooter: Box, SheetHeader: () => null }));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { NewSessionSheet } = await import("./NewSessionSheet");

const theme = buildMobileTheme(bundledThemes[0].source);
const workspace = {
    id: "t1",
    kind: "task",
    projectId: "p1",
    taskId: "t1",
    title: "Task",
} as WorkspaceModel;

let sent: SessionCreatePayload[] = [];
let refuse: string | null = null;
const transport: SdkTransport = {
    sendRequest: async <TRes,>(type: string, payload: unknown) => {
        if (type === MSG.FLOW_ACTIONS_LIST) return { actions: [] } as TRes;
        sent.push(payload as SessionCreatePayload);
        if (refuse !== null) throw new Error(refuse);
        return { sessionId: "new" } as TRes;
    },
    subscribeEvents: () => () => {},
};

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let created: string[] = [];

async function open(options: {
    installed: AgentType[];
    favorites?: AgentType[];
    supported?: boolean;
    owner?: WorkspaceModel;
}): Promise<void> {
    useMobileStore.setState({
        agents: options.installed.map((type) => ({ type, available: true, path: "", version: "" })),
        settings: {
            general: {
                defaultAgent: "claude",
                favoriteAgents: options.favorites ?? options.installed,
            },
        } as AppSettings,
    });
    const connection = {
        transport,
        terminalsSupported: options.supported ?? true,
    } as unknown as ConnectionContextValue;
    await act(async () =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <NewSessionSheet
                        workspace={options.owner ?? workspace}
                        onClose={() => {}}
                        onCreated={(sessionId) => created.push(sessionId)}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        ),
    );
}

const buttons = () => Array.from(container.querySelectorAll("button"));
const labels = (group: string) =>
    Array.from(container.querySelectorAll(`[aria-label="${group}"] button`)).map(
        (element) => element.textContent,
    );
const button = (label: string): HTMLButtonElement => {
    const found = buttons().find((element) => element.textContent === label);
    if (!found) throw new Error(`No "${label}" in ${container.textContent}`);
    return found;
};
const press = (label: string) => act(async () => button(label).click());
const isChecked = (label: string) => button(label).getAttribute("aria-checked") === "true";
/** The button at the bottom, the last one. */
const startLabel = () => buttons().at(-1)?.textContent;

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    sent = [];
    refuse = null;
    created = [];
});
afterEach(() => {
    act(() => root.unmount());
    useMobileStore.getState().reset();
});

describe("NewSessionSheet", () => {
    test("lists the toolbar's agents, Shell and then the other agents", async () => {
        await open({ installed: ["claude", "codex", "pi", "kimi"], favorites: ["pi", "claude"] });
        expect(labels("What to start")).toEqual(["Pi", "Claude", "Shell"]);
        await press("More agents (2)");
        expect(labels("What to start")).toEqual(["Pi", "Claude", "Shell", "Codex", "Kimi"]);
    });

    test("starts a chat unless Terminal is picked", async () => {
        await open({ installed: ["claude", "codex"] });
        expect(isChecked("Chat")).toBe(true);
        expect(startLabel()).toBe("Start Claude session");
        await press("Terminal");
        expect(startLabel()).toBe("Start Claude terminal");
        await press("Start Claude terminal");
        expect(sent).toEqual([
            {
                taskId: "t1",
                type: "claude",
                mode: "cli",
                launchId: sent[0]?.launchId,
                terminalColors: theme.terminal,
            },
        ]);
        expect(created).toEqual(["new"]);
    });

    test("an agent without chats is a terminal, and the next one a chat again", async () => {
        await open({ installed: ["claude", "pi"] });
        await press("Pi");
        expect(isChecked("Terminal")).toBe(true);
        expect(button("Chat").disabled).toBe(true);
        expect(startLabel()).toBe("Start Pi terminal");
        await press("Claude");
        expect(isChecked("Chat")).toBe(true);
    });

    test("a shell has no switch", async () => {
        await open({ installed: ["claude"] });
        await press("Shell");
        expect(labels("Open as")).toEqual([]);
        await press("Start shell");
        expect(sent[0]?.type).toBe("shell");
    });

    test("the master workspace takes terminals and shells too", async () => {
        const owner = { ...workspace, id: "master", kind: "master", projectId: null } as const;
        await open({ installed: ["claude"], owner });
        await press("Terminal");
        await press("Start Claude terminal");
        await press("Shell");
        await press("Start shell");
        expect(sent).toMatchObject([
            { master: true, type: "claude", mode: "cli" },
            { master: true, type: "shell" },
        ]);
        expect(sent[0]).not.toHaveProperty("taskId");
    });

    test("without any agent, a shell can still be started", async () => {
        await open({ installed: [] });
        expect(labels("What to start")).toEqual(["Shell"]);
        expect(startLabel()).toBe("Start shell");
    });

    test("a machine without terminals only starts chats", async () => {
        await open({ installed: ["claude", "pi", "codex"], supported: false });
        expect(labels("What to start")).toEqual(["Claude", "Codex"]);
        expect(labels("Open as")).toEqual([]);
        await press("Start Claude session");
        expect(sent[0]?.mode).toBe("sdk");
    });

    test("toolbar agents that are all hidden leave the others behind More", async () => {
        await open({ installed: ["claude", "codex"], favorites: [], supported: false });
        expect(button("Start session").disabled).toBe(true);
        await press("More agents (2)");
        expect(startLabel()).toBe("Start Claude session");
        await press("Codex");
        expect(startLabel()).toBe("Start Codex session");
        await press("Show fewer agents");
        expect(button("Start session").disabled).toBe(true);
    });

    test("a retry reuses the launch id, another target gets its own", async () => {
        await open({ installed: ["claude", "codex"] });
        refuse = "connection lost";
        await press("Start Claude session");
        expect(container.textContent).toContain("connection lost");
        await press("Try again");
        await press("Terminal");
        await press("Try again");
        await press("Try again");
        const ids = sent.map(({ launchId }) => launchId);
        expect(ids[1]).toBe(ids[0]);
        expect(ids[2]).not.toBe(ids[0]);
        expect(ids[3]).toBe(ids[2]);
    });
});
