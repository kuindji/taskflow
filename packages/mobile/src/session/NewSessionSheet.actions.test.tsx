import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ComponentProps, ReactNode } from "react";
import {
    bundledThemes,
    MSG,
    type ActionDefinition,
    type AgentAvailability,
    type SessionCreatePayload,
} from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import type { WorkspaceModel } from "../lib/sidebar-model";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
const Footer = (props: { children?: ReactNode }) => createElement("footer", null, props.children);
const Nothing = () => null;

interface PressProps {
    children?: ReactNode;
    label?: string;
    disabled?: boolean;
    onPress?: () => void;
    accessibilityLabel?: string;
}
const Press = (props: PressProps) =>
    createElement(
        "button",
        {
            type: "button",
            disabled: props.disabled,
            "aria-label": props.accessibilityLabel,
            onClick: props.onPress,
        },
        props.label ?? props.children,
    );

await mock.module("react-native", () => ({
    Modal: (props: { visible: boolean; children?: ReactNode }) =>
        props.visible ? createElement("div", null, props.children) : null,
    Pressable: Press,
    ScrollView: Box,
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("react-native-safe-area-context", () => ({ SafeAreaView: Box }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Button", () => ({ Button: Press }));
await mock.module("../ui/Chrome", () => ({ BOTTOM_SKIRT_HEIGHT: 0 }));
await mock.module("../ui/Dropdown", () => ({ DropdownHost: Box, Dropdown: Nothing }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: Nothing }));
await mock.module("../ui/SheetChrome", () => ({ SheetHeader: Nothing, SheetFooter: Footer }));
await mock.module("../theme/useTheme", () => ({
    useTheme: () => buildMobileTheme(bundledThemes[0].source),
}));

const { useMobileStore } = await import("@taskflow/mobile-core");
const { ConnectionContext } = await import("../connection/useConnection");
const { NewSessionSheet } = await import("./NewSessionSheet");

const agent = (type: AgentAvailability["type"]): AgentAvailability => ({
    type,
    available: true,
    path: `/bin/${type}`,
    version: "1",
});
const action = (id: string, patch: Partial<ActionDefinition> = {}): ActionDefinition => ({
    id,
    name: `Action ${id}`,
    prompt: `Do ${id}`,
    sessionType: "claude",
    standalone: true,
    createdAt: "2026-12-16T00:00:00Z",
    updatedAt: "2026-12-16T00:00:00Z",
    ...patch,
});
const workspace: WorkspaceModel = {
    kind: "task",
    id: "t1",
    taskId: "t1",
    projectId: "p1",
    title: "Task",
    description: "",
    git: null,
    branch: null,
    canStart: true,
    recovery: null,
    pills: [],
    pinnedSeparatorBefore: false,
    collapsed: false,
};

let actions: ActionDefinition[] = [];
let listing: Promise<void> = Promise.resolve();
let launches: { payload: SessionCreatePayload; accept: () => void; lose: () => void }[] = [];
const connection = {
    terminalsSupported: true,
    transport: {
        sendRequest: (type: string, payload: unknown) => {
            if (type === MSG.FLOW_ACTIONS_LIST) return listing.then(() => ({ actions }));
            return new Promise((resolve, reject) => {
                launches.push({
                    payload: payload as SessionCreatePayload,
                    accept: () => resolve({ sessionId: "s1" }),
                    lose: () => reject(new Error("Connection lost")),
                });
            });
        },
        subscribeEvents: () => () => {},
    },
} as unknown as ConnectionContextValue;

const container = document.createElement("div");
const root = createRoot(container);
let created: string[] = [];

type SheetProps = ComponentProps<typeof NewSessionSheet>;
async function render(props: Partial<SheetProps> = {}) {
    await act(async () => {
        root.render(
            createElement(
                ConnectionContext.Provider,
                { value: connection },
                createElement(NewSessionSheet, {
                    workspace,
                    onClose: () => {},
                    onCreated: (id: string) => created.push(id),
                    ...props,
                }),
            ),
        );
    });
}
function button(text: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent.includes(text),
    );
    if (!found) throw new Error(`No "${text}" button in: ${container.textContent}`);
    return found;
}
const press = (text: string) => act(async () => button(text).click());
const settle = (run: () => void) => act(async () => run());

beforeEach(() => {
    actions = [action("review"), action("test")];
    listing = Promise.resolve();
    launches = [];
    created = [];
    useMobileStore.setState({ agents: [agent("claude"), agent("codex")] });
});
afterEach(async () => {
    await act(async () => root.render(null));
    useMobileStore.getState().reset();
});

test("asks for the actions when it opens and lists them", async () => {
    await render();
    expect(container.textContent).toContain("Actions");
    expect(button("Action review").textContent).toContain("Do review");
});

test("has no actions heading when there are none", async () => {
    actions = [];
    await render();
    expect(container.textContent).not.toContain("Actions");
});

test("a tap starts the action as a chat and holds everything else", async () => {
    await render();
    await press("Action review");
    expect(launches).toHaveLength(1);
    const { launchId, ...sent } = launches[0].payload;
    expect(launchId).toBeString();
    expect(sent).toEqual({
        taskId: "t1",
        type: "claude",
        mode: "sdk",
        label: "Action review",
        prompt: "Do review",
    });
    expect(button("Action review").textContent).toContain("Starting…");
    expect(button("Action test").textContent).not.toContain("Starting…");
    expect(Array.from(container.querySelectorAll("button")).every((b) => b.disabled)).toBe(true);
    await settle(() => launches[0]?.accept());
    expect(created).toEqual(["s1"]);
});

test("the master workspace offers the global actions and starts them there", async () => {
    actions = [action("review"), action("build", { projectId: "p1" })];
    await render({
        workspace: { ...workspace, kind: "master", id: "master", taskId: null, projectId: null },
    });
    expect(container.textContent).not.toContain("Action build");
    await press("Action review");
    expect(launches[0].payload).toMatchObject({ master: true, prompt: "Do review" });
    expect(launches[0].payload).not.toHaveProperty("taskId");
});

test("an action from an earlier list can't start until the machine confirmed it", async () => {
    const answer = Promise.withResolvers<undefined>();
    listing = answer.promise;
    useMobileStore.setState({ actions: [action("review", { prompt: "Old" }), action("gone")] });
    actions = [action("review", { prompt: "New" })];
    await render();
    expect(button("Action review").disabled).toBe(true);
    await settle(() => answer.resolve(undefined));
    expect(container.textContent).not.toContain("Action gone");
    await press("Action review");
    expect(launches[0].payload.prompt).toBe("New");
});

test("an action from an earlier list stays off when the machine didn't confirm it", async () => {
    listing = Promise.reject(new Error("Request timed out"));
    useMobileStore.setState({ actions: [action("review", { prompt: "Old" })] });
    await render();
    expect(button("Action review").disabled).toBe(true);
    expect(button("Start Claude session").disabled).toBe(false);
});

test("Try again repeats a failed action under its launch id, even after it was edited", async () => {
    await render();
    await press("Action review");
    await settle(() => launches[0]?.lose());
    expect(container.querySelector("footer")?.textContent).toContain(
        "Action review: Connection lost",
    );
    await settle(() => useMobileStore.setState({ actions: [action("review", { prompt: "New" })] }));
    await press("Try again");
    expect(launches).toHaveLength(2);
    expect(launches[1]?.payload).toEqual(launches[0].payload);
});

test("choosing an agent after a failed action starts that agent, not the action", async () => {
    await render();
    await press("Action review");
    await settle(() => launches[0]?.lose());
    await press("Codex");
    expect(container.textContent).not.toContain("Connection lost");
    await press("Start Codex session");
    expect(launches[1]?.payload).toMatchObject({ type: "codex" });
    expect(launches[1]?.payload.prompt).toBeUndefined();
    expect(launches[1]?.payload.launchId).not.toBe(launches[0]?.payload.launchId);
});

test("picking Terminal after a failed action starts a terminal, not the action", async () => {
    await render();
    await press("Action review");
    await settle(() => launches[0]?.lose());
    await press("Terminal");
    expect(container.textContent).not.toContain("Connection lost");
    await press("Start Claude terminal");
    expect(launches[1]?.payload).toMatchObject({ type: "claude", mode: "cli" });
    expect(launches[1]?.payload.prompt).toBeUndefined();
});
