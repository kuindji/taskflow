import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ReactElement, ReactNode } from "react";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    bundledThemes,
    MSG,
    type AgentType,
    type AppSettings,
    type GitBranchesPayload,
    type GitBranchesResult,
    type TaskCreatePayload,
} from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { makeProject } from "../lib/sidebar-test-fixtures";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { DropdownOption } from "../ui/dropdown-context";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
const Press = (props: {
    label?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean };
    disabled?: boolean;
    onPress: () => void;
    children?: ReactNode;
}) =>
    createElement(
        "button",
        {
            type: "button",
            role: props.accessibilityRole,
            "aria-label": props.accessibilityLabel,
            "aria-checked": props.accessibilityState?.checked,
            disabled: props.disabled,
            onClick: props.onPress,
        },
        props.label ?? props.children,
    );

const fields = new Map<string, (text: string) => void>();

await mock.module("react-native", () => ({
    ActivityIndicator: Box,
    FlatList: <T,>(props: {
        data: T[];
        keyExtractor: (item: T) => string;
        renderItem: (info: { item: T }) => ReactElement;
    }) =>
        createElement(
            "div",
            null,
            props.data.map((item) =>
                createElement("div", { key: props.keyExtractor(item) }, props.renderItem({ item })),
            ),
        ),
    KeyboardAvoidingView: Box,
    Modal: (props: { visible: boolean; children?: ReactNode }) =>
        props.visible ? createElement("div", null, props.children) : null,
    Platform: { OS: "ios" },
    Pressable: Press,
    ScrollView: Box,
    StyleSheet: { create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    Switch: (props: { value: boolean; onValueChange: (value: boolean) => void }) =>
        createElement(
            "button",
            { type: "button", onClick: () => props.onValueChange(!props.value) },
            "Switch",
        ),
    View: Box,
}));
await mock.module("react-native-safe-area-context", () => ({ SafeAreaView: Box }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/Button", () => ({ Button: Press }));
await mock.module("../ui/Chrome", () => ({ BOTTOM_SKIRT_HEIGHT: 0 }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));
await mock.module("../ui/Field", () => ({
    Field: (props: {
        label: string;
        placeholder?: string;
        value: string;
        onChangeText: (text: string) => void;
    }) => {
        fields.set(props.label, props.onChangeText);
        return createElement("textarea", {
            "aria-label": props.label,
            placeholder: props.placeholder,
            value: props.value,
            readOnly: true,
        });
    },
}));
await mock.module("../ui/Dropdown", () => ({
    DropdownHost: Box,
    Dropdown: (props: { options: DropdownOption[]; onSelect: (value: string) => void }) =>
        props.options.map((option) =>
            createElement(Press, {
                key: option.value,
                label: option.label,
                onPress: () => props.onSelect(option.value),
            }),
        ),
}));
await mock.module("../ui/SheetChrome", () => ({
    SheetFooter: Box,
    SheetHeader: (props: { title: string; onClose?: () => void; onBack?: () => void }) =>
        createElement(
            "header",
            null,
            props.title,
            props.onBack ? createElement(Press, { label: "Back", onPress: props.onBack }) : null,
        ),
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { NewTaskSheet } = await import("./NewTaskSheet");

const theme = buildMobileTheme(bundledThemes[0].source);

function answer(overrides: Partial<GitBranchesResult> = {}): GitBranchesResult {
    return {
        isGitRepo: true,
        base: "main",
        originReached: null,
        branches: [
            {
                name: "task/native-app",
                local: null,
                origin: "a1",
                committedAt: "2026-12-01T00:00:00Z",
                toPush: 0,
                toPull: 0,
                hold: null,
            },
        ],
        detachedWorktrees: [],
        ...overrides,
    };
}

let branchesAnswer: (payload: GitBranchesPayload) => Promise<GitBranchesResult>;
let asked: GitBranchesPayload[] = [];
let askedTimeouts: (number | undefined)[] = [];
let created: TaskCreatePayload[] = [];
let reconnect: (() => void) | undefined;
const transport: SdkTransport = {
    sendRequest: async <TRes,>(type: string, payload: unknown, timeoutMs?: number) => {
        if (type === MSG.GIT_BRANCHES) {
            asked.push(payload as GitBranchesPayload);
            askedTimeouts.push(timeoutMs);
            return (await branchesAnswer(payload as GitBranchesPayload)) as TRes;
        }
        if (type !== MSG.TASK_CREATE) throw new Error(`Unexpected ${type}`);
        created.push(payload as TaskCreatePayload);
        throw new Error("Branch is taken");
    },
    subscribeEvents: () => () => {},
    onReconnect: (handler) => {
        reconnect = handler;
        return () => {};
    },
};

let container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

async function render(open = true): Promise<void> {
    const connection = { transport } as unknown as ConnectionContextValue;
    await act(async () =>
        root.render(
            <ConnectionContext.Provider value={connection}>
                <ThemeProvider theme={theme}>
                    <NewTaskSheet
                        open={open}
                        defaultProjectId="p1"
                        onClose={() => {}}
                        onOpened={() => {}}
                    />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        ),
    );
}

const buttons = (start: string) =>
    Array.from(container.querySelectorAll("button")).filter((el) =>
        (el.getAttribute("aria-label") ?? el.textContent)?.startsWith(start),
    );
const press = async (start: string) => {
    const [found] = buttons(start);
    if (!found) throw new Error(`No "${start}" in ${container.textContent}`);
    await act(async () => found.click());
};
const type = (label: string, text: string) => act(async () => fields.get(label)?.(text));
const branchRow = () => buttons("Branch")[0]?.getAttribute("aria-label");
const pickBranch = async () => {
    await press("Branch");
    await press("task/native-app");
};

/** The agent tiles in order, the chosen one with a star. */
const agentTiles = () =>
    Array.from(container.querySelectorAll('button[role="radio"]')).map((el) =>
        el.getAttribute("aria-checked") === "true" ? `${el.textContent}*` : el.textContent,
    );
const setAgents = (
    installed: AgentType[],
    favoriteAgents: AgentType[],
    defaultAgent: AgentType = "claude",
) =>
    useMobileStore.setState({
        agents: installed.map((agent) => ({ type: agent, available: true, path: "", version: "" })),
        settings: { general: { defaultAgent, favoriteAgents } } as AppSettings,
    });

beforeEach(() => {
    container = document.createElement("div");
    root = createRoot(container);
    useMobileStore.setState({
        projects: ["p1", "p2"].map((id) => makeProject({ id, name: `Project ${id}` })),
        tasks: [],
        agents: [],
        settings: null,
    });
    branchesAnswer = async () => answer();
    asked = [];
    askedTimeouts = [];
    created = [];
});
afterEach(() => {
    act(() => root.unmount());
});

test("asks what the machine knows, then origin, and offers the branches", async () => {
    await render(false);
    expect(asked).toEqual([]);
    await render();
    expect(asked).toEqual([
        { projectId: "p1", fetch: false },
        { projectId: "p1", fetch: true },
    ]);
    expect(askedTimeouts).toEqual([120_000, 120_000]);
    expect(branchRow()).toBe("Branch: New branch");
    await pickBranch();
    expect(branchRow()).toBe("Branch: task/native-app");
});

test("the row needs a worktree, a machine that knows branches, and a git repository", async () => {
    await render();
    await press("Switch");
    expect(branchRow()).toBeUndefined();
    for (const text of [
        "No handler for message type: git:branches",
        'Message type "git:branches" is not permitted for mobile',
    ]) {
        branchesAnswer = () => Promise.reject(new Error(text));
        await render(false);
        await render();
        expect(branchRow()).toBeUndefined();
    }
    branchesAnswer = async () => answer({ isGitRepo: false, branches: [] });
    asked = [];
    await render(false);
    await render();
    expect(branchRow()).toBeUndefined();
    expect(asked).toHaveLength(1);
});

test("a branch is enough to create a task", async () => {
    await render();
    expect(buttons("Create task")[0]?.disabled).toBe(true);
    await pickBranch();
    expect(container.querySelector("textarea")?.placeholder).toBe("native-app");
    await press("Create task");
    expect(created).toMatchObject([
        { projectId: "p1", description: "", worktree: true, branch: "task/native-app" },
    ]);
    expect(container.textContent).toContain("Branch is taken");
    await press("Try again");
    expect(created[1]).toEqual(created[0]);
});

test("without a worktree the picked branch isn't sent", async () => {
    await render();
    await pickBranch();
    await press("Switch");
    expect(buttons("Create task")[0]?.disabled).toBe(true);
    await type("Description", "Do it");
    await press("Create task");
    expect(created[0]).toMatchObject({ description: "Do it", worktree: false });
    expect(created[0]).not.toHaveProperty("branch");
});

test("another project and a new sheet start with a new branch", async () => {
    await render();
    await pickBranch();
    await press("Project p1");
    expect(branchRow()).toBe("Branch: task/native-app");
    await press("Project p2");
    expect(asked.at(-1)).toEqual({ projectId: "p2", fetch: true });
    expect(branchRow()).toBe("Branch: New branch");

    await pickBranch();
    await render(false);
    await render();
    expect(branchRow()).toBe("Branch: New branch");
});

test("Back leaves the choice as it was, and the draft stays", async () => {
    await render();
    await type("Title (optional)", "Mine");
    await press("Branch");
    expect(container.querySelector("header")?.textContent).toContain("Branch");
    await press("Back");
    expect(branchRow()).toBe("Branch: New branch");
    expect(container.querySelector("textarea")?.value).toBe("Mine");
});

test("a late answer for another project is ignored", async () => {
    const late = Promise.withResolvers<GitBranchesResult>();
    branchesAnswer = ({ projectId }) =>
        projectId === "p1"
            ? late.promise
            : Promise.resolve(answer({ isGitRepo: false, branches: [] }));
    await render();
    await press("Project p2");
    await act(async () => late.resolve(answer()));
    expect(branchRow()).toBeUndefined();
});

test("asks again after a lost connection, and a failure keeps the list", async () => {
    branchesAnswer = () => Promise.reject(new Error("Connection lost"));
    await render();
    expect(branchRow()).toBeUndefined();
    branchesAnswer = async () => answer();
    await act(async () => reconnect?.());
    expect(branchRow()).toBe("Branch: New branch");
    branchesAnswer = () => Promise.reject(new Error("Connection lost"));
    await act(async () => reconnect?.());
    expect(branchRow()).toBe("Branch: New branch");
});

test("shows the toolbar's agents, and the others behind More", async () => {
    setAgents(["claude", "codex", "pi", "kimi", "antigravity"], ["codex", "pi", "claude"]);
    await render();
    expect(agentTiles()).toEqual(["Codex", "Claude*", "No agent"]);
    await press("More agents (2)");
    await press("Kimi");
    expect(agentTiles()).toEqual(["Codex", "Claude", "No agent", "Kimi*", "Antigravity"]);

    await press("Show fewer agents");
    expect(agentTiles()).toEqual(["Codex", "Claude*", "No agent"]);
    await press("No agent");
    expect(agentTiles()).toEqual(["Codex", "Claude", "No agent*"]);
    expect(buttons("Create task")[0]?.textContent).toBe("Create task");

    await press("More agents (2)");
    await render(false);
    await render();
    expect(agentTiles()).toEqual(["Codex", "Claude*", "No agent"]);
});

test("a hidden default agent gives way to the first of the toolbar's", async () => {
    setAgents(["claude", "codex", "kimi"], ["codex", "claude"], "kimi");
    await render();
    expect(agentTiles()).toEqual(["Codex*", "Claude", "No agent"]);
});

test("agents are not folded away when the toolbar has none of them", async () => {
    setAgents(["claude", "codex", "pi"], ["pi"], "codex");
    await render();
    expect(agentTiles()).toEqual(["No agent", "Claude", "Codex*"]);
    expect(buttons("More agents")).toEqual([]);
});

test("the default agent follows what loads late, a tapped one stays", async () => {
    await render();
    expect(agentTiles()).toEqual(["No agent*"]);
    await act(async () => {
        setAgents(["claude", "codex", "kimi"], []);
        useMobileStore.setState({ settings: null });
    });
    expect(agentTiles()).toEqual(["Claude*", "Codex", "Kimi", "No agent"]);
    await act(async () => setAgents(["claude", "codex", "kimi"], ["codex"]));
    expect(agentTiles()).toEqual(["Codex*", "No agent"]);
    await press("No agent");
    await act(async () => setAgents(["claude", "codex", "kimi"], ["claude", "codex"]));
    expect(agentTiles()).toEqual(["Claude", "Codex", "No agent*"]);

    await press("Codex");
    await act(async () => setAgents(["claude", "kimi"], ["claude"]));
    expect(agentTiles()).toEqual(["Claude*", "No agent"]);
});
