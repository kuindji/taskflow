import { describe, expect, test } from "bun:test";
import { MSG, type AppSettings, type SystemInfo } from "@taskflow/shared";
import type { NetLike } from "../net/client";
import { SettingsStore } from "./store";

function settings(): AppSettings {
    return {
        general: {
            fontFamily: "system",
            fontSize: 14,
            defaultAgent: "codex",
            defaultSessionMode: "cli",
            defaultRuntime: "bun",
            favoriteAgents: [],
            confirmBeforeExit: false,
        },
        terminal: { fontFamily: "system", fontSize: 14, defaultShell: "system" },
        editor: {
            fontFamily: "system",
            fontSize: 14,
            wordWrap: true,
            internalEditor: "default",
            externalEditor: "system",
            markdownWidth: "medium",
        },
        chat: { fontFamily: "", fontSize: 14, hideWorkDetails: false, followUpBehavior: "queue" },
        layout: {
            window: { width: 1000, height: 700, isMaximized: false },
            panels: {
                sidebarWidth: 240,
                fileExplorerWidth: 240,
                taskInfoWidth: 300,
                flowPanelWidth: 300,
                compactSidebar: false,
                collapsedProjectIds: [],
                wikiRailOpen: false,
                wikiRailWidth: 300,
            },
        },
        claude: {
            defaultModel: "default",
            defaultEffort: "default",
            permissionMode: "default",
            accounts: [],
            defaultAccount: "default",
            useBuiltInSdk: false,
            neverAskInBypass: false,
        },
        codex: {
            defaultModel: "gpt-current",
            defaultReasoningEffort: "default",
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
            dangerouslyBypassApprovalsAndSandbox: false,
            accounts: [],
            defaultAccount: "default",
        },
        opencode: { defaultModel: "", autoApprove: false },
        pi: { defaultModel: "", thinking: "off", tools: "" },
        kimi: { defaultModel: "", permissionMode: "manual" },
        antigravity: {
            defaultModel: "",
            defaultEffort: "default",
            mode: "manual",
            sandbox: false,
            dangerouslySkipPermissions: false,
            remoteControl: false,
        },
        appearance: { theme: "default" },
        remoteAgent: { autoStart: false, appName: "", headless: false, permissionMode: "default" },
        network: { discoverable: true, displayName: "" },
        mobileAccess: { enabled: false, tailscalePort: 443 },
    };
}

function fakeNet(
    editors: SystemInfo["editors"] = [
        { id: "vim", name: "Vim", command: "vim", type: "internal" },
        { id: "zed", name: "Zed", command: "zed", type: "external" },
    ],
): NetLike & {
    requests: Array<{ type: string; payload: unknown }>;
    emit(type: string, payload: unknown): void;
    holdNext(type: string): () => void;
} {
    const requests: Array<{ type: string; payload: unknown }> = [];
    const handlers = new Map<string, Set<(payload: unknown) => void>>();
    const held = new Map<string, Promise<void>>();
    const current = settings();
    return {
        requests,
        emit(type, payload) {
            for (const handler of handlers.get(type) ?? []) handler(payload);
        },
        holdNext(type) {
            let release!: () => void;
            held.set(
                type,
                new Promise<void>((resolve) => {
                    release = resolve;
                }),
            );
            return () => release();
        },
        async request<T>(type: string, payload?: unknown): Promise<T> {
            requests.push({ type, payload });
            const hold = held.get(type);
            if (hold) {
                held.delete(type);
                await hold;
            }
            if (type === MSG.SETTINGS_GET) return current as T;
            if (type === MSG.SETTINGS_UPDATE) {
                const update = payload as { editor?: { externalEditor?: string } };
                return {
                    ...current,
                    editor: { ...current.editor, ...update.editor },
                } as T;
            }
            if (type === MSG.AGENTS_LIST) {
                return {
                    agents: [
                        { type: "codex", available: true, path: "/codex", version: "1" },
                        { type: "claude", available: false, path: "", version: "" },
                    ],
                } as T;
            }
            if (type === MSG.RUNTIMES_LIST) {
                return { runtimes: [{ name: "bun", path: "/bun", version: "1.4" }] } as T;
            }
            if (type === MSG.SHELLS_LIST) {
                return {
                    shells: [{ name: "zsh", path: "/bin/zsh" }],
                    systemShellPath: "/bin/zsh",
                } as T;
            }
            if (type === MSG.SYSTEM_INFO) {
                return {
                    editors,
                    homedir: "/tmp",
                    schedulerEnabled: true,
                } as T;
            }
            if (type === MSG.CODEX_MODELS) {
                return {
                    models: [
                        {
                            id: "gpt-current",
                            model: "gpt-current",
                            displayName: "GPT Current",
                            description: "",
                            hidden: false,
                            supportedReasoningEfforts: [],
                            defaultReasoningEffort: "medium",
                            inputModalities: ["text"],
                            isDefault: true,
                        },
                    ],
                } as T;
            }
            if (
                type === MSG.OPENCODE_MODELS ||
                type === MSG.PI_MODELS ||
                type === MSG.KIMI_MODELS ||
                type === MSG.ANTIGRAVITY_MODELS
            ) {
                return { models: [] } as T;
            }
            throw new Error(`Unexpected request: ${type}`);
        },
        on(type, handler) {
            const set = handlers.get(type) ?? new Set();
            set.add(handler);
            handlers.set(type, set);
            return () => set.delete(handler);
        },
        onStatusChange: () => () => undefined,
    };
}

describe("SettingsStore", () => {
    test("loads settings and installed choices in parallel", async () => {
        const net = fakeNet();
        const store = new SettingsStore(net, (command) => command === "vim");
        await store.load();
        expect(store.settings?.general.defaultAgent).toBe("codex");
        expect(store.choices.agents).toEqual([{ value: "codex", label: "Codex" }]);
        expect(store.choices.runtimes[0]?.value).toBe("bun");
        expect(store.choices.editors[1]).toEqual({ value: "vim", label: "Vim" });
        expect(store.choices.editors.some((editor) => editor.value === "zed")).toBe(false);
        expect(store.terminalEditor()).toEqual({ command: '"vim"', name: "Vim" });
        expect(store.choices.models.codex).toEqual([
            { value: "gpt-current", label: "GPT Current" },
        ]);
        expect(net.requests.map((request) => request.type)).toContain(MSG.KIMI_MODELS);
        expect(net.requests.map((request) => request.type)).toContain(MSG.ANTIGRAVITY_MODELS);
        store.dispose();
    });

    test("picks a terminal editor installed on this machine, not only on the backend's", async () => {
        const net = fakeNet([
            { id: "micro", name: "Micro", command: "micro", type: "internal" },
            { id: "nvim", name: "Neovim", command: "nvim", type: "internal" },
            { id: "vi", name: "Vi", command: "vi", type: "internal" },
        ]);
        const store = new SettingsStore(net, (command) => command === "vi");
        await store.loadSettings();
        await store.update({ editor: { internalEditor: "micro" } });
        expect(store.terminalEditor()).toEqual({ command: '"vi"', name: "Vi" });
        store.dispose();
    });

    test("picks a local terminal editor the backend's machine does not have", async () => {
        const net = fakeNet([{ id: "nano", name: "Nano", command: "nano", type: "internal" }]);
        const store = new SettingsStore(net, (command) => command === "vi");
        await store.loadSettings();
        expect(store.terminalEditor()).toEqual({ command: '"vi"', name: "Vi" });
        store.dispose();
    });

    test("does not fall back to a detected GUI editor", async () => {
        const net = fakeNet([{ id: "zed", name: "Zed", command: "zed", type: "external" }]);
        const store = new SettingsStore(net, (command) => command === "zed");
        await store.loadSettings();
        expect(store.choices.editors).toEqual([
            { value: "monaco", label: "Automatic terminal editor" },
        ]);
        expect(store.terminalEditor()).toBeNull();
        store.dispose();
    });

    test("saves one partial payload without replacing unrelated settings", async () => {
        const net = fakeNet();
        const store = new SettingsStore(net);
        await store.loadSettings();
        await store.update({ editor: { internalEditor: "vim" } });
        expect(net.requests.at(-1)).toEqual({
            type: MSG.SETTINGS_UPDATE,
            payload: { editor: { internalEditor: "vim" } },
        });
        expect(store.settings?.general.defaultRuntime).toBe("bun");
        expect(store.settings?.editor.internalEditor).toBe("vim");
        store.dispose();
    });

    test("follows settings another client saved", async () => {
        const net = fakeNet();
        const store = new SettingsStore(net);
        await store.loadSettings();
        let changes = 0;
        store.onChange(() => changes++);
        const next = settings();
        next.claude.defaultModel = "haiku";
        net.emit(MSG.SETTINGS_UPDATED, { settings: next });
        expect(store.settings?.claude.defaultModel).toBe("haiku");
        expect(changes).toBe(1);
        store.dispose();
        net.emit(MSG.SETTINGS_UPDATED, { settings: settings() });
        expect(store.settings?.claude.defaultModel).toBe("haiku");
    });

    test("a load that finishes after a broadcast keeps the broadcast settings", async () => {
        const net = fakeNet();
        const store = new SettingsStore(net);
        const release = net.holdNext(MSG.SYSTEM_INFO);
        const loading = store.load();
        const next = settings();
        next.claude.defaultModel = "haiku";
        net.emit(MSG.SETTINGS_UPDATED, { settings: next });
        release();
        await loading;
        expect(store.settings?.claude.defaultModel).toBe("haiku");
        expect(store.choices.runtimes[0]?.value).toBe("bun");
        store.dispose();
    });
});
