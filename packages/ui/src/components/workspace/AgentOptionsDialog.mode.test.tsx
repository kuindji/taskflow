import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
    AgentLaunchOptions,
    AgentType,
    SavedSessionMode,
    SessionMode,
} from "@taskflow/shared";
import { useBackendStore } from "@/stores/backend-store";
import { useSettingsStore } from "@/stores/settings-store";
import { chooseOption, sessionModePicker } from "@/lib/test-select";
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
    expect(sessionModePicker()?.textContent?.trim()).toBe("Default (SDK)");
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
    expect(sessionModePicker()).not.toBeNull();
});

test("hides the selector for Pi, headless panels, and panels that do not ask for it", async () => {
    await renderDialog("pi", []);
    expect(sessionModePicker()).toBeNull();
    act(() => root?.unmount());
    root = null;

    await render(
        <AgentOptionsPanel agentType="claude" showSessionMode headless onRun={() => {}} />,
    );
    expect(sessionModePicker()).toBeNull();
    act(() => root?.unmount());
    root = null;

    await render(<AgentOptionsPanel agentType="claude" onRun={() => {}} />);
    expect(sessionModePicker()).toBeNull();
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
    const picker = sessionModePicker();
    if (!picker) throw new Error("no mode picker");
    await chooseOption(picker, "SDK (Chat)");
    clickRun();
    expect(runs.at(-1)?.mode).toBe("sdk");

    const pickerAgain = sessionModePicker();
    if (!pickerAgain) throw new Error("no mode picker");
    await chooseOption(pickerAgain, "CLI (Terminal)");
    clickRun();
    expect(runs.at(-1)?.mode).toBe("cli");
    expect(runs.every((run) => !("mode" in run.options))).toBe(true);
});

test("a saved mode is shown as given and every change is reported", async () => {
    const changes: SavedSessionMode[] = [];
    await render(
        <AgentOptionsPanel
            backendId="primary"
            agentType="claude"
            savedSessionMode={{ value: "cli", onChange: (mode) => changes.push(mode) }}
        />,
    );
    const picker = sessionModePicker();
    if (!picker) throw new Error("no mode picker");
    expect(picker.textContent?.trim()).toBe("CLI (Terminal)");
    await chooseOption(picker, "SDK (Chat)");
    await chooseOption(picker, "Default (SDK)");
    expect(changes).toEqual(["sdk", "default"]);
});

test("an agent without SDK has no saved mode to choose", async () => {
    await render(
        <AgentOptionsPanel
            backendId="primary"
            agentType="pi"
            savedSessionMode={{ value: "cli", onChange: () => {} }}
        />,
    );
    expect(sessionModePicker()).toBeNull();
});
