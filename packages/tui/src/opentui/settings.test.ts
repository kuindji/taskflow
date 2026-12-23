import { afterEach, describe, expect, test } from "bun:test";
import { KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import type { AppSettings, Project } from "@taskflow/shared";
import { EMPTY_CHOICES } from "../settings/store";
import { optionsWithCurrent, Settings, settingsItems } from "./settings";

function key(name: string, sequence = name): KeyEvent {
    return new KeyEvent({
        name,
        sequence,
        raw: sequence,
        eventType: "press",
        source: "raw",
        ctrl: false,
        meta: false,
        shift: false,
        option: false,
        number: false,
    });
}

const settings = {
    general: { defaultAgent: "codex", defaultRuntime: "missing-runtime" },
    terminal: { defaultShell: "system" },
    editor: { internalEditor: "monaco", externalEditor: "system" },
    layout: { panels: { sidebarWidth: 240, collapsedProjectIds: [] } },
    claude: { defaultModel: "default", permissionMode: "default" },
    codex: {
        defaultModel: "missing-model",
        defaultReasoningEffort: "default",
        sandbox: "workspace-write",
        approvalPolicy: "on-request",
        dangerouslyBypassApprovalsAndSandbox: false,
    },
    opencode: { defaultModel: "", autoApprove: false },
    pi: { defaultModel: "" },
    kimi: { defaultModel: "", permissionMode: "manual" },
    antigravity: {
        defaultModel: "",
        defaultEffort: "default",
        mode: "manual",
        sandbox: false,
        dangerouslySkipPermissions: false,
        remoteControl: false,
    },
} as unknown as AppSettings;
const project: Project = {
    id: "p1",
    name: "Taskflow",
    path: "/repo",
    sessions: [],
    attributes: [],
    createdAt: "",
};
const choices = {
    ...EMPTY_CHOICES,
    agents: [{ value: "codex", label: "Codex" }],
    runtimes: [{ value: "bun", label: "bun 1.4" }],
    shells: [{ value: "system", label: "System default" }],
    editors: [{ value: "monaco", label: "Automatic terminal editor" }],
};

describe("Settings", () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) cleanup();
    });

    test("keeps unavailable saved choices visible", () => {
        expect(optionsWithCurrent([{ value: "bun", label: "Bun" }], "node")).toEqual([
            { value: "node", label: "node (unavailable)" },
            { value: "bun", label: "Bun" },
        ]);
        const items = settingsItems(settings, choices, [project]);
        expect(items.find((item) => item.id === "runtime")?.options[0]?.label).toBe(
            "missing-runtime (unavailable)",
        );
        expect(items.find((item) => item.id === "codex-model")?.options[0]?.label).toBe(
            "missing-model (unavailable)",
        );
        const editor = items.find((item) => item.id === "editor");
        expect(editor?.label).toBe("Terminal editor");
        expect(editor?.payload("nvim")).toEqual({ editor: { internalEditor: "nvim" } });
    });

    test("offers automatic compaction for Claude and Codex, any saved limit included", () => {
        const items = settingsItems(
            { ...settings, claude: { ...settings.claude, autoCompactTokens: 250_000 } },
            choices,
            [project],
        );
        const claude = items.find((item) => item.id === "claude-auto-compact");
        expect(claude?.value).toBe("250k");
        expect(claude?.options.map((option) => option.label)).toContain("250k");
        expect(claude?.payload("200k")).toEqual({ claude: { autoCompactTokens: 200_000 } });
        const codex = items.find((item) => item.id === "codex-auto-compact");
        expect(codex?.value).toBe("default");
        expect(codex?.payload("default")).toEqual({ codex: { autoCompactTokens: null } });
    });

    test("cycles a typed choice and saves one minimal payload", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const saves: unknown[] = [];
        const view = new Settings({
            renderer: test.renderer,
            settings,
            choices,
            projects: [project],
            onSave: (item, value) => saves.push(item.payload(value)),
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        view.handleKey(key("down"));
        view.handleKey(key("right"));
        view.handleKey(key("return", "\r"));
        expect(saves).toEqual([{ general: { defaultRuntime: "bun" } }]);
        expect(view.keyHints).toBe(" Saving...");
    });

    test("keeps an unsaved choice across an unrelated refresh", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const saves: unknown[] = [];
        const view = new Settings({
            renderer: test.renderer,
            settings,
            choices,
            projects: [project],
            onSave: (item, value) => saves.push(item.payload(value)),
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        view.handleKey(key("down"));
        view.handleKey(key("right"));
        view.update(settings, choices, [project]);
        view.handleKey(key("return", "\r"));
        expect(saves).toEqual([{ general: { defaultRuntime: "bun" } }]);
    });
});
