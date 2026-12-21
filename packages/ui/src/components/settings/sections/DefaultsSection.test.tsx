import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
    ALL_AGENT_TYPES,
    AGENT_DISPLAY_NAMES,
    type AgentAvailability,
    type AgentType,
} from "@taskflow/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { settingsWith } from "@/lib/test-settings";
import { DefaultsSection } from "./DefaultsSection";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];
afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
});

async function mount(options: {
    agents: AgentAvailability[];
    favoriteAgents?: AgentType[];
    hideWorkDetails?: boolean;
    onToggleFavoriteAgent?: (agent: AgentType, checked: boolean) => void;
    onHideChatWorkDetails?: (checked: boolean) => void;
}) {
    const settings = settingsWith("monaco");
    settings.general.favoriteAgents = options.favoriteAgents ?? [...ALL_AGENT_TYPES];
    settings.chat.hideWorkDetails = options.hideWorkDetails ?? false;

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const noop = () => {};

    await act(async () => {
        root.render(
            <TooltipProvider>
                <DefaultsSection
                    settings={settings}
                    shells={[]}
                    systemShellPath={null}
                    runtimes={[]}
                    systemEditors={[]}
                    agents={options.agents}
                    onInternalEditor={noop}
                    onExternalEditor={noop}
                    onMarkdownWidth={noop}
                    onDefaultAgent={noop}
                    onDefaultSessionMode={noop}
                    onHideChatWorkDetails={options.onHideChatWorkDetails ?? noop}
                    onToggleFavoriteAgent={options.onToggleFavoriteAgent ?? noop}
                    onDefaultShell={noop}
                    onDefaultRuntime={noop}
                />
            </TooltipProvider>,
        );
        await Promise.resolve();
    });

    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    return container;
}

test("toolbar agents lists uninstalled CLIs and lets the user toggle them off", async () => {
    const agents: AgentAvailability[] = ALL_AGENT_TYPES.map((type) => ({
        type,
        available: type === "claude",
        path: type === "claude" ? "/usr/local/bin/claude" : "",
        version: type === "claude" ? "1.0.0" : "",
    }));
    const toggles: [AgentType, boolean][] = [];

    const container = await mount({
        agents,
        favoriteAgents: [...ALL_AGENT_TYPES],
        onToggleFavoriteAgent: (agent, checked) => toggles.push([agent, checked]),
    });

    for (const agent of ALL_AGENT_TYPES) {
        const label = container.querySelector<HTMLLabelElement>(
            `label[for="toolbar-agent-${agent}"]`,
        );
        const toggle = container.querySelector<HTMLButtonElement>(`#toolbar-agent-${agent}`);

        expect(label).not.toBeNull();
        expect(toggle).not.toBeNull();
        expect(toggle?.disabled).toBe(false);
        expect(toggle?.getAttribute("aria-checked")).toBe("true");

        if (agent === "claude") {
            expect(label?.textContent).toBe(AGENT_DISPLAY_NAMES[agent]);
        } else {
            expect(label?.textContent).toBe(`${AGENT_DISPLAY_NAMES[agent]} (not installed)`);
        }
    }

    const codexToggle = container.querySelector<HTMLButtonElement>("#toolbar-agent-codex");
    await act(async () => {
        codexToggle?.click();
    });

    expect(toggles).toEqual([["codex", false]]);
});

test("hide agent work details switch reflects and updates the setting", async () => {
    const changes: boolean[] = [];
    const container = await mount({
        agents: [],
        hideWorkDetails: false,
        onHideChatWorkDetails: (checked) => changes.push(checked),
    });

    const toggle = container.querySelector<HTMLButtonElement>("#chat-hide-work-details");
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute("aria-label")).toBe("Hide agent work details");
    expect(toggle?.getAttribute("aria-checked")).toBe("false");

    await act(async () => {
        toggle?.click();
    });

    expect(changes).toEqual([true]);
});
