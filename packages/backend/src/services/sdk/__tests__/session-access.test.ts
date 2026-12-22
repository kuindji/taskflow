import { describe, expect, test } from "bun:test";
import type { AgentLaunchOptions, AgentType, SdkSessionConfig } from "@taskflow/shared";
import { limitToStartingSession } from "../session-access";

const parent = (agentType: AgentType, config: SdkSessionConfig) => ({ agentType, config });

/** Null when refused. */
function start(
    from: ReturnType<typeof parent>,
    explicit: AgentLaunchOptions,
    settings: Partial<AgentLaunchOptions> = {},
): AgentLaunchOptions | null {
    try {
        const merged = { ...settings, ...explicit } as AgentLaunchOptions;
        return limitToStartingSession(merged, explicit, from);
    } catch {
        return null;
    }
}

describe("limitToStartingSession", () => {
    test("the same agent carries on with the current access, not the one from Settings", () => {
        const asks = parent("claude", { permissionMode: "default" });
        expect(
            start(asks, { type: "claude", model: "opus" }, { permissionMode: "bypassPermissions" }),
        ).toEqual({ type: "claude", model: "opus", permissionMode: "manual" });
        expect(
            start(parent("claude", { permissionMode: "bypassPermissions" }), { type: "claude" }),
        ).toEqual({ type: "claude", permissionMode: "bypassPermissions" });
        expect(
            start(
                parent("codex", { sandbox: "workspace-write", approvalPolicy: "on-request" }),
                { type: "codex" },
                { dangerouslyBypassApprovalsAndSandbox: true },
            ),
        ).toMatchObject({
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
            dangerouslyBypassApprovalsAndSandbox: undefined,
        });
        expect(start(parent("kimi", { permissionMode: "yolo" }), { type: "kimi" })).toMatchObject({
            permissionMode: "yolo",
        });
        expect(
            start(
                parent("antigravity", { mode: "plan", permissionMode: "auto" }),
                { type: "antigravity" },
                { dangerouslySkipPermissions: true },
            ),
        ).toMatchObject({ mode: "plan", dangerouslySkipPermissions: false });
        expect(
            start(
                parent("opencode", { permissionMode: "manual" }),
                { type: "opencode" },
                { autoApprove: true },
            ),
        ).toMatchObject({ autoApprove: false });
    });

    test("a looser launch is refused, whether asked for or from another agent's Settings", () => {
        const edits = parent("claude", { permissionMode: "acceptEdits" });
        const refused: AgentLaunchOptions[] = [
            { type: "claude", permissionMode: "bypassPermissions" },
            { type: "claude", permissionMode: "auto" },
            { type: "codex", dangerouslyBypassApprovalsAndSandbox: true },
            { type: "codex", sandbox: "danger-full-access", approvalPolicy: "never" },
            { type: "codex", sandbox: "workspace-write" },
            { type: "kimi", permissionMode: "yolo" },
            { type: "antigravity", mode: "plan", dangerouslySkipPermissions: true },
        ];
        for (const options of refused) expect(start(edits, options)).toBeNull();
        expect(
            start(edits, { type: "antigravity" }, { dangerouslySkipPermissions: true }),
        ).toBeNull();
    });

    test("Codex's sandbox and approval policy are compared apart", () => {
        const from = (sandbox: string, approvalPolicy?: string) =>
            parent("codex", { sandbox, approvalPolicy });
        const untrusted = from("read-only", "untrusted");
        expect(
            start(untrusted, {
                type: "codex",
                sandbox: "danger-full-access",
                approvalPolicy: "untrusted",
            }),
        ).toBeNull();
        expect(
            start(untrusted, { type: "codex", sandbox: "read-only", approvalPolicy: "never" }),
        ).toBeNull();
        expect(
            start(from("read-only"), {
                type: "codex",
                sandbox: "read-only",
                approvalPolicy: "never",
            }),
        ).toBeNull();
        // The driver leaves an empty or unknown sandbox to Codex's own config.
        for (const sandbox of ["", "none"]) {
            const options = { type: "codex", sandbox, approvalPolicy: "untrusted" };
            expect(start(untrusted, options as AgentLaunchOptions)).toBeNull();
        }
        for (const approvalPolicy of ["", "none"]) {
            const options = { type: "codex", sandbox: "workspace-write", approvalPolicy };
            const from = parent("codex", {
                sandbox: "workspace-write",
                approvalPolicy: "on-request",
            });
            expect(start(from, options as AgentLaunchOptions)).toBeNull();
        }
        // What the parent has is passed on, known or not.
        expect(start(from("workspace-write", "on-failure"), { type: "codex" })).toMatchObject({
            sandbox: "workspace-write",
        });
        expect(start(from("", "untrusted"), { type: "codex" })).toMatchObject({
            approvalPolicy: "untrusted",
        });
        expect(start(untrusted, { type: "codex" })).toMatchObject({ approvalPolicy: "untrusted" });
        expect(start(from("read-only"), { type: "codex" })).toMatchObject({ sandbox: "read-only" });
        // "never" can't leave the sandbox, so it is no looser than "on-request".
        expect(
            start(from("workspace-write", "on-request"), {
                type: "codex",
                sandbox: "workspace-write",
                approvalPolicy: "never",
            }),
        ).not.toBeNull();
    });

    test("Auto lets only Claude and Codex run commands unasked", () => {
        const codex: AgentLaunchOptions = {
            type: "codex",
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
        };
        for (const agent of ["kimi", "opencode", "antigravity"] as const) {
            const auto = parent(agent, { permissionMode: "auto" });
            expect(start(auto, { type: "codex" }, codex)).toBeNull();
            expect(start(auto, { type: "claude", permissionMode: "auto" })).toBeNull();
            expect(start(auto, { type: "claude", permissionMode: "acceptEdits" })).not.toBeNull();
        }
        const auto = parent("claude", { permissionMode: "auto" });
        expect(start(auto, codex)).toEqual(codex);
        const kimi: AgentLaunchOptions = { type: "kimi", permissionMode: "auto" };
        expect(start(parent("claude", { permissionMode: "acceptEdits" }), kimi)).toEqual(kimi);
    });

    test("Antigravity's sandbox stays on", () => {
        const sandboxed = parent("antigravity", { permissionMode: "auto", sandbox: "sandbox" });
        const open = parent("antigravity", { permissionMode: "auto", sandbox: "none" });
        const unknown = parent("antigravity", { permissionMode: "auto" });
        const type = "antigravity";
        expect(start(sandboxed, { type }, { sandbox: false })).toMatchObject({ sandbox: true });
        expect(start(sandboxed, { type, mode: "plan" }, { sandbox: false })).toMatchObject({
            mode: "plan",
            sandbox: true,
        });
        expect(start(unknown, { type }, { sandbox: false })?.type).toBe(type);
        expect(start(unknown, { type }, { sandbox: false })).not.toMatchObject({ sandbox: false });
        expect(start(sandboxed, { type, sandbox: false })).toBeNull();
        expect(start(unknown, { type, sandbox: false })).toBeNull();
        expect(start(open, { type, sandbox: false })).toMatchObject({ sandbox: false });
        expect(start(open, { type }, { sandbox: true })).toMatchObject({ sandbox: true });

        // Approving everything inside a sandbox isn't full access for an agent without one.
        const bypass = parent("antigravity", {
            permissionMode: "bypassPermissions",
            sandbox: "sandbox",
        });
        expect(start(bypass, { type })).toMatchObject({
            sandbox: true,
            dangerouslySkipPermissions: true,
        });
        expect(start(bypass, { type: "claude", permissionMode: "bypassPermissions" })).toBeNull();
    });

    test("a sandboxed session can't start one that runs commands outside a sandbox", () => {
        const claudeAuto: AgentLaunchOptions = { type: "claude", permissionMode: "auto" };
        const codex: AgentLaunchOptions = {
            type: "codex",
            sandbox: "workspace-write",
            approvalPolicy: "never",
        };
        const sandboxed = [
            parent("codex", { sandbox: "workspace-write", approvalPolicy: "never" }),
            parent("antigravity", { permissionMode: "bypassPermissions", sandbox: "sandbox" }),
            parent("antigravity", { permissionMode: "bypassPermissions" }),
        ];
        for (const from of sandboxed) {
            expect(start(from, claudeAuto)).toBeNull();
            expect(start(from, { type: "claude", permissionMode: "acceptEdits" })).not.toBeNull();
            expect(start(from, codex)).toEqual(codex);
        }
        const open = parent("codex", { sandbox: "danger-full-access", approvalPolicy: "never" });
        expect(start(open, claudeAuto)).toEqual(claudeAuto);
    });

    test("an equal or stricter launch passes unchanged", () => {
        const edits = parent("claude", { permissionMode: "acceptEdits" });
        const full = parent("claude", { permissionMode: "bypassPermissions" });
        const allowed: Array<[ReturnType<typeof parent>, AgentLaunchOptions]> = [
            [edits, { type: "claude", permissionMode: "acceptEdits" }],
            [edits, { type: "claude", permissionMode: "plan" }],
            [edits, { type: "codex", sandbox: "read-only", approvalPolicy: "never" }],
            [edits, { type: "opencode", autoApprove: true }],
            [full, { type: "codex", dangerouslyBypassApprovalsAndSandbox: true }],
            [full, { type: "antigravity", dangerouslySkipPermissions: true }],
        ];
        for (const [from, options] of allowed) expect(start(from, options)).toEqual(options);
    });

    test("unknown access counts as full for the new session and as none for the running one", () => {
        const asks = parent("codex", { sandbox: "read-only" });
        // No mode anywhere: Claude's own settings file would decide.
        expect(start(asks, { type: "claude" })).toBeNull();
        expect(
            start(parent("claude", {}), { type: "claude", permissionMode: "acceptEdits" }),
        ).toBeNull();
        expect(
            start(parent("claude", { permissionMode: "bypassPermissions" }), { type: "codex" }),
        ).toEqual({ type: "codex" });
    });
});
