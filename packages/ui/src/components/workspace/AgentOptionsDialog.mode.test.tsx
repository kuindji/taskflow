import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentLaunchOptions, AgentType, SessionMode } from "@taskflow/shared";
import { useBackendStore } from "@/stores/backend-store";
import { useSettingsStore } from "@/stores/settings-store";
import { settingsWith } from "@/lib/test-settings";
import { AgentOptionsDialog } from "./AgentOptionsDialog";
import { AgentOptionsPanel } from "./AgentOptionsPanel";

// @ts-expect-error React test environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let restore: (() => void) | null = null;

beforeEach(() => {
    const backend = useBackendStore.getState();
    const settings = useSettingsStore.getState();
    const config = settingsWith("monaco");
    config.general.defaultSessionMode = "sdk";
    useBackendStore.setState({ primaryId: "primary" });
    useSettingsStore.setState({ settings: config, byBackend: { primary: config } });
    restore = () => {
        useBackendStore.setState(backend);
        useSettingsStore.setState(settings);
    };
});

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
    restore?.();
});

async function flush() {
    await act(async () => {
        await Promise.resolve();
    });
}

async function render(node: ReactNode) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const target = root;
    act(() => target.render(node));
    await flush();
}

function modePicker(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>("#agent-session-mode");
}

async function choose(trigger: HTMLElement, label: string) {
    act(() => {
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await flush();
    const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (o) => o.textContent?.trim() === label,
    );
    if (!option) throw new Error(`no option ${label}`);
    act(() => {
        option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
}

function clickRun() {
    const run = [...document.body.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === "Run",
    );
    if (!run) throw new Error("no Run button");
    act(() => run.click());
}

async function renderDialog(
    agentType: AgentType,
    runs: Array<{ options: AgentLaunchOptions; mode?: SessionMode }>,
) {
    await render(
        <AgentOptionsDialog
            open
            backendId="primary"
            title="Run with options"
            agentType={agentType}
            onOpenChange={() => {}}
            onRun={(_type, options, mode) => runs.push({ options, mode })}
        />,
    );
}

test("shows the Session Mode selector for Claude with the machine default labelled", async () => {
    await renderDialog("claude", []);
    expect(modePicker()?.textContent?.trim()).toBe("Default (SDK)");
});

test("shows the Session Mode selector for Codex", async () => {
    await render(
        <AgentOptionsPanel
            backendId="primary"
            agentType="codex"
            showSessionMode
            loadDiscovery={async () => ({ models: [], account: { state: "unknown" } })}
            onRun={() => {}}
        />,
    );
    expect(modePicker()).not.toBeNull();
});

test("hides the selector for Pi, headless panels, and panels that do not ask for it", async () => {
    await renderDialog("pi", []);
    expect(modePicker()).toBeNull();
    act(() => root?.unmount());
    root = null;

    await render(
        <AgentOptionsPanel agentType="claude" showSessionMode headless onRun={() => {}} />,
    );
    expect(modePicker()).toBeNull();
    act(() => root?.unmount());
    root = null;

    await render(<AgentOptionsPanel agentType="claude" onRun={() => {}} />);
    expect(modePicker()).toBeNull();
});

test("Default omits the mode; SDK and CLI forward the exact override", async () => {
    const runs: Array<{ options: AgentLaunchOptions; mode?: SessionMode }> = [];
    await renderDialog("claude", runs);
    clickRun();
    expect(runs.at(-1)?.mode).toBeUndefined();
    expect(runs.at(-1)?.options.type).toBe("claude");
    act(() => root?.unmount());
    root = null;

    await renderDialog("claude", runs);
    const picker = modePicker();
    if (!picker) throw new Error("no mode picker");
    await choose(picker, "SDK (Chat)");
    clickRun();
    expect(runs.at(-1)?.mode).toBe("sdk");

    const pickerAgain = modePicker();
    if (!pickerAgain) throw new Error("no mode picker");
    await choose(pickerAgain, "CLI (Terminal)");
    clickRun();
    expect(runs.at(-1)?.mode).toBe("cli");
    expect(runs.every((run) => !("mode" in run.options))).toBe(true);
});
