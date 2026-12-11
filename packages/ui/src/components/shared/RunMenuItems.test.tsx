import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ActionDefinition, AgentAvailability } from "@taskflow/shared";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RunMenuItems, type MenuComponents } from "@/components/shared/RunMenuItems";
import type { RunActionOverride, RunMenuCallbacks, RunMenuData } from "@/lib/run-menu";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const dropdownComponents: MenuComponents = {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Item: DropdownMenuItem,
    Separator: DropdownMenuSeparator,
};

const claudeAction: ActionDefinition = {
    id: "act-review",
    name: "Code Review",
    prompt: "Review the diff",
    sessionType: "claude",
    agentOptions: { type: "claude", model: "opus", effort: "high" },
    standalone: true,
    createdAt: "",
    updatedAt: "",
};

const shellAction: ActionDefinition = {
    id: "act-lint",
    name: "Run Lint",
    prompt: "bun run lint",
    sessionType: "shell",
    standalone: true,
    createdAt: "",
    updatedAt: "",
};

const allAgents: AgentAvailability[] = [
    { type: "claude", available: true, path: "/usr/local/bin/claude", version: "2.1.300" },
    { type: "codex", available: true, path: "/usr/local/bin/codex", version: "0.177.1" },
    { type: "opencode", available: true, path: "/usr/local/bin/opencode", version: "1.0.0" },
    { type: "pi", available: true, path: "/usr/local/bin/pi", version: "1.0.0" },
    { type: "kimi", available: false, path: "", version: "" },
    { type: "antigravity", available: true, path: "/usr/local/bin/agy", version: "1.0.0" },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.replaceChildren();
});

function keyDown(target: Element, key: string, init: KeyboardEventInit = {}) {
    target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
}

function findMenuItem(text: string): HTMLElement | undefined {
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.startsWith(text),
    );
}

function makeData(overrides: Partial<RunMenuData> = {}): RunMenuData {
    return {
        backendId: "b1",
        projectId: "p1",
        scripts: {},
        defaultRuntime: "bun",
        agentCommands: [],
        flows: [],
        standaloneActions: [claudeAction, shellAction],
        activeFlowRun: null,
        agents: allAgents,
        online: true,
        ...overrides,
    };
}

describe("RunMenuItems action-agent options flow", () => {
    test("clicking an action row launches with default agent and closes the menu", async () => {
        const calls: Array<{ action: ActionDefinition; override?: RunActionOverride }> = [];
        const callbacks: RunMenuCallbacks = {
            onRunScript: () => {},
            onRunAgentCommand: () => {},
            onStartFlow: () => {},
            onRunAction: (action, override) => calls.push({ action, override }),
        };

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <RunMenuItems
                            data={makeData()}
                            callbacks={callbacks}
                            components={dropdownComponents}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        const actionsTrigger = findMenuItem("Actions");
        expect(actionsTrigger).toBeDefined();
        await act(async () => {
            actionsTrigger?.focus();
            if (actionsTrigger) keyDown(actionsTrigger, "ArrowRight");
            await Bun.sleep(10);
        });

        const reviewRow = findMenuItem("Code Review");
        expect(reviewRow).toBeDefined();
        await act(async () => {
            reviewRow?.click();
        });

        expect(calls).toEqual([{ action: claudeAction, override: undefined }]);
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
    });

    test("drilling into an action shows default agent and other models, all clickable, and opens inline options", async () => {
        const calls: Array<{ action: ActionDefinition; override?: RunActionOverride }> = [];
        const callbacks: RunMenuCallbacks = {
            onRunScript: () => {},
            onRunAgentCommand: () => {},
            onStartFlow: () => {},
            onRunAction: (action, override) => calls.push({ action, override }),
        };

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <RunMenuItems
                            data={makeData()}
                            callbacks={callbacks}
                            components={dropdownComponents}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        // Open Actions -> Code Review
        const actionsTrigger = findMenuItem("Actions");
        await act(async () => {
            actionsTrigger?.focus();
            if (actionsTrigger) keyDown(actionsTrigger, "ArrowRight");
            await Bun.sleep(10);
        });
        const reviewRow = findMenuItem("Code Review");
        await act(async () => {
            reviewRow?.focus();
            if (reviewRow) keyDown(reviewRow, "ArrowRight");
            await Bun.sleep(10);
        });

        // Default agent is badged "default", Kimi is disabled ("not installed"), Codex is clickable.
        const claudeRow = findMenuItem("Claude");
        const codexRow = findMenuItem("Codex");
        const kimiRow = findMenuItem("Kimi");
        expect(claudeRow?.textContent).toContain("default");
        expect(kimiRow?.getAttribute("aria-disabled")).toBe("true");
        expect(kimiRow?.textContent).toContain("not installed");

        // Click Codex directly -> launches with agentType: "codex" and closes menu.
        await act(async () => {
            codexRow?.click();
        });
        expect(calls).toEqual([{ action: claudeAction, override: { agentType: "codex" } }]);
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
    });

    test("opening an agent's inline options panel lets the user run with custom options", async () => {
        const calls: Array<{ action: ActionDefinition; override?: RunActionOverride }> = [];
        const callbacks: RunMenuCallbacks = {
            onRunScript: () => {},
            onRunAgentCommand: () => {},
            onStartFlow: () => {},
            onRunAction: (action, override) => calls.push({ action, override }),
        };

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <RunMenuItems
                            data={makeData()}
                            callbacks={callbacks}
                            components={dropdownComponents}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        // Open Actions -> Code Review -> Claude (default) -> Claude options panel
        const actionsTrigger = findMenuItem("Actions");
        await act(async () => {
            actionsTrigger?.focus();
            if (actionsTrigger) keyDown(actionsTrigger, "ArrowRight");
            await Bun.sleep(10);
        });
        const reviewRow = findMenuItem("Code Review");
        await act(async () => {
            reviewRow?.focus();
            if (reviewRow) keyDown(reviewRow, "ArrowRight");
            await Bun.sleep(10);
        });
        const claudeRow = findMenuItem("Claude");
        await act(async () => {
            claudeRow?.focus();
            if (claudeRow) keyDown(claudeRow, "ArrowRight");
            await Bun.sleep(10);
        });

        expect(document.body.textContent).toContain("Claude options");
        const subContents = [
            ...document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-content"]'),
        ];
        const optionsSubContent = subContents.at(-1);
        const runBtn = [
            ...(optionsSubContent?.querySelectorAll<HTMLButtonElement>("button") ?? []),
        ].find((btn) => btn.textContent?.trim() === "Run");
        expect(runBtn).toBeDefined();

        await act(async () => {
            runBtn?.click();
        });

        expect(calls).toHaveLength(1);
        expect(calls[0]?.action.id).toBe("act-review");
        expect(calls[0]?.override?.agentType).toBe("claude");
        // Preserves action's saved Claude options as the panel's initial values.
        expect(calls[0]?.override?.agentOptions).toEqual({
            type: "claude",
            model: "opus",
            effort: "high",
            permissionMode: undefined,
            account: undefined,
        });
        expect(document.querySelector('[data-slot="dropdown-menu-content"]')).toBeNull();
    });

    test("shell actions stay enabled offline while agent actions disable, and loading state renders cleanly", async () => {
        const calls: ActionDefinition[] = [];
        const callbacks: RunMenuCallbacks = {
            onRunScript: () => {},
            onRunAgentCommand: () => {},
            onStartFlow: () => {},
            onRunAction: (action) => calls.push(action),
        };

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <RunMenuItems
                            data={makeData({ online: false, loading: true })}
                            callbacks={callbacks}
                            components={dropdownComponents}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        expect(document.body.textContent).toContain("Loading scripts...");

        const actionsTrigger = findMenuItem("Actions");
        expect(actionsTrigger?.getAttribute("aria-disabled")).not.toBe("true");
        await act(async () => {
            actionsTrigger?.focus();
            if (actionsTrigger) keyDown(actionsTrigger, "ArrowRight");
            await Bun.sleep(10);
        });

        const reviewRow = findMenuItem("Code Review");
        const lintRow = findMenuItem("Run Lint");
        expect(reviewRow?.getAttribute("aria-disabled")).toBe("true");
        expect(lintRow?.getAttribute("aria-disabled")).not.toBe("true");

        await act(async () => {
            lintRow?.click();
        });
        expect(calls).toEqual([shellAction]);
    });

    test("renders an empty state row when loading completes with no runnable entries", async () => {
        const callbacks: RunMenuCallbacks = {
            onRunScript: () => {},
            onRunAgentCommand: () => {},
            onStartFlow: () => {},
            onRunAction: () => {},
        };

        await act(async () => {
            root.render(
                <DropdownMenu defaultOpen modal={false}>
                    <DropdownMenuTrigger>Run</DropdownMenuTrigger>
                    <DropdownMenuContent>
                        <RunMenuItems
                            data={makeData({ standaloneActions: [], loading: false })}
                            callbacks={callbacks}
                            components={dropdownComponents}
                        />
                    </DropdownMenuContent>
                </DropdownMenu>,
            );
        });

        const emptyRow = findMenuItem("Nothing to run");
        expect(emptyRow).toBeDefined();
        expect(emptyRow?.getAttribute("aria-disabled")).toBe("true");
    });
});
