import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentAccount, AgentLaunchOptions, AgentType } from "@taskflow/shared";
import { DEFAULT_AGENT_ACCOUNT_ID, INHERIT_AGENT_ACCOUNT } from "@taskflow/shared";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface MockAgentSettings {
    accounts: AgentAccount[];
    defaultModel?: string;
    permissionMode?: string;
    sandbox?: string;
    dangerouslyBypassApprovalsAndSandbox?: boolean;
}

interface MockAntigravitySettings {
    defaultModel: string;
    defaultEffort: string;
    mode: string;
    sandbox: boolean;
    dangerouslySkipPermissions: boolean;
    remoteControl: boolean;
}

interface MockSettings {
    claude: MockAgentSettings;
    codex: MockAgentSettings;
    antigravity: MockAntigravitySettings;
}

let settings: MockSettings = {
    claude: { accounts: [] },
    codex: { accounts: [] },
    antigravity: {
        defaultModel: "",
        defaultEffort: "default",
        mode: "manual",
        sandbox: false,
        dangerouslySkipPermissions: false,
        remoteControl: false,
    },
};

function useSettingsStore<T>(selector: (state: { settings: MockSettings }) => T): T {
    return selector({ settings });
}

await mock.module("@/stores/settings-store", () => ({ useSettingsStore }));

function useBackendStore<T>(selector: (state: { primaryId: string }) => T): T {
    return selector({ primaryId: "backend-1" });
}

await mock.module("@/stores/backend-store", () => ({ useBackendStore }));

await mock.module("@/hooks/useAgentAvailability", () => ({ useAgentAvailability: () => [] }));

// The per-agent option blocks render Radix selects and query backend models;
// this test only cares about the account -> launch-options mapping, so stand
// them in with inert placeholders.
await mock.module("@/components/shared/ClaudeOptions", () => ({
    ClaudeOptions: () => <div data-testid="claude-options" />,
}));
await mock.module("@/components/shared/CodexOptions", () => ({
    CodexOptions: () => <div data-testid="codex-options" />,
}));

// Same reason ProjectAgentAccountsSection.test.tsx stubs it: the real select is
// a Radix listbox that is awkward to drive from happy-dom. The buttons call
// `onChange` with exactly the values the real select can emit.
await mock.module("@/components/shared/AgentAccountSelect", () => ({
    AgentAccountSelect: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
        <div data-testid="account-select">
            <span>{`value: ${value}`}</span>
            <button onClick={() => onChange(INHERIT_AGENT_ACCOUNT)}>pick inherit</button>
            <button onClick={() => onChange(DEFAULT_AGENT_ACCOUNT_ID)}>
                pick built-in default
            </button>
            <button onClick={() => onChange("acc-1")}>pick acc-1</button>
        </div>
    ),
}));

const { AgentOptionsPanel } = await import("./AgentOptionsPanel");

let emitted: AgentLaunchOptions[] = [];
let container: HTMLDivElement;
let root: Root | null = null;

function mount(agentType: AgentType) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
        root?.render(
            <AgentOptionsPanel
                agentType={agentType}
                emitOnMount
                onChange={(options) => emitted.push(options)}
            />,
        );
    });
}

function mountWith(
    agentType: AgentType,
    props: { headless?: boolean; value?: AgentLaunchOptions },
) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
        root?.render(
            <AgentOptionsPanel
                agentType={agentType}
                emitOnMount
                headless={props.headless}
                value={props.value}
                onChange={(options) => emitted.push(options)}
            />,
        );
    });
}

function unmount() {
    if (!root) return;
    const current = root;
    act(() => {
        current.unmount();
    });
    root = null;
    container.remove();
}

function click(label: string) {
    const found = [...container.querySelectorAll("button")].find((b) => b.textContent === label);
    if (!found) throw new Error(`no button labelled ${label}`);
    act(() => {
        found.click();
    });
}

function lastEmitted(): AgentLaunchOptions {
    const options = emitted.at(-1);
    if (!options) throw new Error("nothing emitted");
    return options;
}

function account(options: AgentLaunchOptions): string | undefined {
    if (options.type !== "claude" && options.type !== "codex") {
        throw new Error(`${options.type} options carry no account`);
    }
    return options.account;
}

beforeEach(() => {
    unmount();
    emitted = [];
    settings = {
        claude: { accounts: [{ id: "acc-1", name: "personal", homeDir: "/homes/personal" }] },
        codex: { accounts: [{ id: "acc-1", name: "personal", homeDir: "/homes/personal" }] },
        antigravity: {
            defaultModel: "",
            defaultEffort: "default",
            mode: "manual",
            sandbox: false,
            dangerouslySkipPermissions: false,
            remoteControl: false,
        },
    };
});

afterAll(() => {
    unmount();
});

for (const agentType of ["claude", "codex"] as const) {
    test(`${agentType}: the inherit sentinel is never sent to the backend`, () => {
        mount(agentType);

        // The panel starts on "inherit", which is what the project level of the
        // precedence chain depends on: the field must be present and undefined,
        // never the literal "inherit".
        const onMount = lastEmitted();
        expect(onMount.type).toBe(agentType);
        expect(account(onMount)).toBeUndefined();
        expect("account" in onMount).toBe(true);

        click("pick acc-1");
        expect(account(lastEmitted())).toBe("acc-1");

        click("pick inherit");
        expect(account(lastEmitted())).toBeUndefined();
    });

    test(`${agentType}: a chosen account id is forwarded verbatim`, () => {
        mount(agentType);

        click("pick acc-1");
        expect(account(lastEmitted())).toBe("acc-1");

        click("pick built-in default");
        expect(account(lastEmitted())).toBe(DEFAULT_AGENT_ACCOUNT_ID);
    });
}

test("agents without accounts build options with no account field", () => {
    mount("pi");
    expect(container.querySelector('[data-testid="account-select"]')).toBeNull();
    expect(lastEmitted()).not.toHaveProperty("account");
});

test("session mode leaves unset fields out so launch-time Settings fill them", () => {
    // Saved actions, flow steps and schedules store this payload: a Settings
    // value copied in would outlive later Settings changes.
    settings.claude.defaultModel = "opus";
    settings.claude.permissionMode = "bypassPermissions";
    mountWith("claude", {});
    const claude = lastEmitted();
    if (claude.type !== "claude") throw new Error("expected claude options");
    expect(claude.model).toBeUndefined();
    expect(claude.permissionMode).toBeUndefined();
    expect(claude.effort).toBeUndefined();
    unmount();

    settings.codex.defaultModel = "gpt-test";
    settings.codex.sandbox = "danger-full-access";
    settings.codex.dangerouslyBypassApprovalsAndSandbox = true;
    mountWith("codex", {});
    expect(lastEmitted()).toEqual({ type: "codex" });
    unmount();

    for (const agentType of ["opencode", "pi", "kimi", "antigravity"] as const) {
        mountWith(agentType, {});
        expect(JSON.parse(JSON.stringify(lastEmitted()))).toEqual({ type: agentType });
        unmount();
    }
});

test("stored fields load as chosen and stay explicit", () => {
    settings.codex.sandbox = "danger-full-access";
    mountWith("codex", {
        value: { type: "codex", model: "gpt-saved", sandbox: "read-only", reasoningEffort: "low" },
    });
    expect(JSON.parse(JSON.stringify(lastEmitted()))).toEqual({
        type: "codex",
        model: "gpt-saved",
        sandbox: "read-only",
        reasoningEffort: "low",
    });
});

test("headless mode ignores session defaults and omits session-only fields", () => {
    settings.claude.defaultModel = "opus";
    settings.claude.permissionMode = "bypassPermissions";
    mountWith("claude", { headless: true });
    const options = lastEmitted();
    if (options.type !== "claude") throw new Error("expected claude options");
    expect(options.model).toBeUndefined();
    expect(options.permissionMode).toBeUndefined();
});

test("headless mode keeps the saved model and account", () => {
    settings.claude.permissionMode = "bypassPermissions";
    mountWith("claude", {
        headless: true,
        value: { type: "claude", model: "haiku", account: "acc-1", permissionMode: "plan" },
    });
    const options = lastEmitted();
    if (options.type !== "claude") throw new Error("expected claude options");
    expect(options.model).toBe("haiku");
    expect(account(options)).toBe("acc-1");
    expect(options.permissionMode).toBeUndefined();
});

test("headless codex drops sandbox, approval and bypass", () => {
    settings.codex.sandbox = "danger-full-access";
    mountWith("codex", {
        headless: true,
        value: { type: "codex", model: "gpt-5.6-luna", approvalPolicy: "never" },
    });
    const options = lastEmitted();
    if (options.type !== "codex") throw new Error("expected codex options");
    expect(options.model).toBe("gpt-5.6-luna");
    expect(options.sandbox).toBeUndefined();
    expect(options.approvalPolicy).toBeUndefined();
    expect(options.dangerouslyBypassApprovalsAndSandbox).toBeUndefined();
});

test("session mode sends an explicit off so the machine default cannot override it", () => {
    // The backend merges run options over the machine defaults, so an omitted
    // field would bring back the default's bypass.
    settings.codex.dangerouslyBypassApprovalsAndSandbox = true;
    mountWith("codex", {
        value: { type: "codex", dangerouslyBypassApprovalsAndSandbox: false },
    });
    const codex = lastEmitted();
    if (codex.type !== "codex") throw new Error("expected codex options");
    expect(codex.dangerouslyBypassApprovalsAndSandbox).toBe(false);
    unmount();

    mountWith("opencode", { value: { type: "opencode", autoApprove: false } });
    expect(lastEmitted()).toMatchObject({ type: "opencode", autoApprove: false });
    unmount();

    mountWith("pi", { value: { type: "pi", thinking: "off", tools: "" } });
    expect(lastEmitted()).toMatchObject({ type: "pi", thinking: "off", tools: "" });
    unmount();

    mountWith("kimi", { value: { type: "kimi", permissionMode: "manual" } });
    expect(lastEmitted()).toMatchObject({ type: "kimi", permissionMode: "manual" });
    unmount();

    mountWith("antigravity", {
        value: {
            type: "antigravity",
            mode: "manual",
            sandbox: false,
            dangerouslySkipPermissions: false,
            remoteControl: false,
        },
    });
    expect(lastEmitted()).toMatchObject({
        type: "antigravity",
        mode: "manual",
        sandbox: false,
        dangerouslySkipPermissions: false,
        remoteControl: false,
    });
});

test("headless antigravity keeps model and effort and drops interactive flags", () => {
    settings.antigravity.mode = "auto";
    settings.antigravity.sandbox = true;
    settings.antigravity.dangerouslySkipPermissions = true;
    settings.antigravity.remoteControl = true;
    mountWith("antigravity", {
        headless: true,
        value: {
            type: "antigravity",
            model: "gemini-3.8-flash-low",
            effort: "low",
            mode: "auto",
            sandbox: true,
            dangerouslySkipPermissions: true,
            remoteControl: true,
        },
    });
    const options = lastEmitted();
    if (options.type !== "antigravity") throw new Error("expected antigravity options");
    expect(options.model).toBe("gemini-3.8-flash-low");
    expect(options.effort).toBe("low");
    expect(options.mode).toBeUndefined();
    expect(options.sandbox).toBeUndefined();
    expect(options.dangerouslySkipPermissions).toBeUndefined();
    expect(options.remoteControl).toBeUndefined();
});

test("headless pi leaves thinking off unset", () => {
    mountWith("pi", { headless: true, value: { type: "pi", thinking: "off" } });
    const options = lastEmitted();
    if (options.type !== "pi") throw new Error("expected pi options");
    expect(options.thinking).toBeUndefined();
});

test("a legacy Claude action's skip-permissions flag survives being opened for edit", () => {
    // Saved before permission modes existed; the backend still honours the
    // field, so opening the action must not swap it for the machine default.
    settings.claude.permissionMode = "default";
    const legacy = { type: "claude" as const, dangerouslySkipPermissions: true };
    mountWith("claude", { value: legacy });
    const options = lastEmitted();
    if (options.type !== "claude") throw new Error("expected claude options");
    expect(options.permissionMode).toBe("bypassPermissions");
});
