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
import type { ProjectSection, WorkspaceModel } from "../lib/sidebar-model";
import { act, createElement, createRoot, useState } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { DropdownOption } from "../ui/dropdown-context";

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
await mock.module("../ui/Dropdown", () => ({
    DropdownHost: Box,
    Dropdown: (props: {
        label: string;
        value: string | null;
        options: DropdownOption[];
        disabled?: boolean;
        onSelect: (value: string) => void;
    }) =>
        createElement(
            "div",
            { "aria-label": props.label },
            props.options.map((option) =>
                createElement(
                    "button",
                    {
                        key: option.value,
                        type: "button",
                        "aria-checked": option.value === props.value,
                        disabled: props.disabled || option.disabled,
                        onClick: () => props.onSelect(option.value),
                    },
                    [option.label, option.meta].filter(Boolean).join(" "),
                ),
            ),
        ),
}));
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

const place = (patch: Partial<WorkspaceModel> & { id: string }): WorkspaceModel => ({
    kind: "task",
    projectId: "p1",
    taskId: patch.id,
    title: patch.id,
    description: "",
    git: null,
    branch: null,
    canStart: true,
    recovery: null,
    pills: [],
    pinnedSeparatorBefore: false,
    collapsed: false,
    ...patch,
});
const section = (id: string, tasks: WorkspaceModel[]): ProjectSection => ({
    projectId: id,
    name: `Project ${id}`,
    branch: "main",
    taskCount: tasks.length,
    aggregate: "idle",
    workspace: place({
        id: `project:${id}`,
        kind: "project",
        projectId: id,
        taskId: null,
        branch: "main",
    }),
    tasks,
});
const master = place({
    id: "master",
    kind: "master",
    projectId: null,
    taskId: null,
    title: "Master",
});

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

interface PickerOptions {
    sections: ProjectSection[];
    start: WorkspaceModel;
}

/** The sheet as the chat view opens it: its owner keeps the chosen workspace. */
function PickingSheet(props: PickerOptions) {
    const [chosen, setChosen] = useState(props.start);
    return (
        <NewSessionSheet
            workspace={chosen}
            picker={{ sections: props.sections, master, onChange: setChosen }}
            onClose={() => {}}
            onCreated={(sessionId) => created.push(sessionId)}
        />
    );
}

async function open(options: {
    installed: AgentType[];
    favorites?: AgentType[];
    supported?: boolean;
    owner?: WorkspaceModel;
    picker?: PickerOptions;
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
                    {options.picker ? (
                        <PickingSheet {...options.picker} />
                    ) : (
                        <NewSessionSheet
                            workspace={options.owner ?? workspace}
                            onClose={() => {}}
                            onCreated={(sessionId) => created.push(sessionId)}
                        />
                    )}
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

describe("NewSessionSheet with a choice of workspace", () => {
    const first = section("p1", [
        place({ id: "t1", title: "Walls", branch: "task/walls" }),
        place({ id: "t2", title: "Roof", canStart: false }),
    ]);
    const second = section("p2", [place({ id: "t3", title: "Garden", projectId: "p2" })]);
    const sections = [first, second];
    const start = first.workspace;

    test("a project and one of its tasks", async () => {
        await open({ installed: ["claude"], picker: { sections, start } });
        expect(labels("Project")).toEqual(["Master", "Project p1 (main)", "Project p2 (main)"]);
        expect(labels("Task")).toEqual(["No task", "Walls (task/walls)", "Roof"]);
        expect(isChecked("No task")).toBe(true);
        await press("Project p2 (main)");
        expect(labels("Task")).toEqual(["No task", "Garden"]);
        await press("Garden");
        await press("Start Claude session");
        await press("No task");
        await press("Start Claude session");
        await press("Master");
        expect(labels("Task")).toEqual([]);
        await press("Start Claude session");
        expect(sent).toMatchObject([{ taskId: "t3" }, { projectId: "p2" }, { master: true }]);
    });

    test("only agents, the ones off the toolbar too when it has none", async () => {
        await open({ installed: ["claude", "codex"], picker: { sections, start } });
        expect(labels("What to start")).toEqual(["Claude", "Codex"]);
        await open({ installed: ["claude", "codex"], favorites: [], picker: { sections, start } });
        expect(labels("What to start")).toEqual(["Claude", "Codex"]);
        await press("Start Claude session");
        expect(sent[0]?.type).toBe("claude");
    });

    test("nothing starts while the worktree isn't there", async () => {
        const [walls, roof] = first.tasks;
        if (!walls || !roof) throw new Error("no tasks");
        await open({ installed: ["claude"], picker: { sections, start: roof } });
        expect(button("Roof").disabled).toBe(true);
        expect(button("Start Claude session").disabled).toBe(true);
        await press("Terminal");
        expect(button("Start Claude terminal").disabled).toBe(true);

        const ready = { ...first, tasks: [walls, { ...roof, canStart: true }] };
        await open({ installed: ["claude"], picker: { sections: [ready, second], start: roof } });
        await press("Start Claude terminal");
        await press("Chat");
        await press("Start Claude session");
        expect(sent).toMatchObject([
            { taskId: "t2", mode: "cli" },
            { taskId: "t2", mode: "sdk" },
        ]);
    });

    test("after a failed start, another project is a new start", async () => {
        await open({ installed: ["claude"], picker: { sections, start } });
        refuse = "connection lost";
        await press("Start Claude session");
        expect(startLabel()).toBe("Try again");
        await press("Project p2 (main)");
        expect(container.textContent).not.toContain("connection lost");
        await press("Start Claude session");
        expect(sent).toMatchObject([{ projectId: "p1" }, { projectId: "p2" }]);
        expect(sent[1]?.launchId).not.toBe(sent[0]?.launchId);
    });
});
