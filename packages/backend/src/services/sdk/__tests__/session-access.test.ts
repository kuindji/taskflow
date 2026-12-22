import { describe, expect, test } from "bun:test";
import type { AgentLaunchOptions, AgentType, SdkSessionConfig } from "@taskflow/shared";
import { assertAccessAllowed } from "../session-access";

const parent = (agentType: AgentType, config: SdkSessionConfig) => ({ agentType, config });

/** Whether a session `from` starts with these options is allowed, given the user's Settings. */
function allows(
    from: ReturnType<typeof parent>,
    explicit: AgentLaunchOptions,
    settings: Partial<AgentLaunchOptions> = {},
): boolean {
    const defaults = { type: explicit.type, ...settings } as AgentLaunchOptions;
    try {
        assertAccessAllowed(
            { ...defaults, ...explicit } as AgentLaunchOptions,
            explicit,
            defaults,
            from,
        );
        return true;
    } catch {
        return false;
    }
}

const asks = parent("claude", { permissionMode: "default" });
const edits = parent("claude", { permissionMode: "acceptEdits" });

describe("assertAccessAllowed", () => {
    test("Settings apply as they are, whatever the starting session may do", () => {
        const settings: AgentLaunchOptions[] = [
            { type: "claude", permissionMode: "bypassPermissions" },
            { type: "claude" },
            { type: "codex", dangerouslyBypassApprovalsAndSandbox: true },
            { type: "opencode", autoApprove: true },
            { type: "kimi", permissionMode: "yolo" },
            { type: "antigravity", dangerouslySkipPermissions: true, sandbox: false },
        ];
        for (const defaults of settings) {
            const { type } = defaults;
            expect(allows(asks, { type, model: "m" }, defaults)).toBe(true);
            // Asking for what Settings say already is no different.
            expect(allows(asks, defaults, defaults)).toBe(true);
        }
    });

    test("a request looser than both Settings and the starting session is refused", () => {
        const refused: AgentLaunchOptions[] = [
            { type: "claude", permissionMode: "bypassPermissions" },
            { type: "claude", permissionMode: "auto" },
            { type: "codex", dangerouslyBypassApprovalsAndSandbox: true },
            { type: "codex", sandbox: "danger-full-access", approvalPolicy: "never" },
            { type: "codex", sandbox: "workspace-write" },
            { type: "kimi", permissionMode: "yolo" },
            { type: "antigravity", mode: "plan", dangerouslySkipPermissions: true },
        ];
        for (const options of refused) expect(allows(edits, options)).toBe(false);
        expect(
            allows(
                asks,
                { type: "claude", permissionMode: "auto" },
                { permissionMode: "acceptEdits" },
            ),
        ).toBe(false);
    });

    test("a request within Settings or the starting session's access passes", () => {
        const full = parent("claude", { permissionMode: "bypassPermissions" });
        const allowed: Array<[ReturnType<typeof parent>, AgentLaunchOptions]> = [
            [edits, { type: "claude", permissionMode: "acceptEdits" }],
            [edits, { type: "claude", permissionMode: "plan" }],
            [edits, { type: "codex", sandbox: "read-only", approvalPolicy: "never" }],
            [edits, { type: "opencode", autoApprove: true }],
            [edits, { type: "kimi", permissionMode: "auto" }],
            [full, { type: "codex", dangerouslyBypassApprovalsAndSandbox: true }],
            [full, { type: "antigravity", dangerouslySkipPermissions: true }],
        ];
        for (const [from, options] of allowed) expect(allows(from, options)).toBe(true);
        expect(
            allows(
                asks,
                { type: "claude", permissionMode: "auto" },
                { permissionMode: "bypassPermissions" },
            ),
        ).toBe(true);
    });

    test("Codex's sandbox and approval policy are compared apart", () => {
        const from = (sandbox: string, approvalPolicy?: string) =>
            parent("codex", { sandbox, approvalPolicy });
        const codex = (sandbox: string, approvalPolicy: string) =>
            ({ type: "codex", sandbox, approvalPolicy }) as AgentLaunchOptions;
        const untrusted = from("read-only", "untrusted");
        expect(allows(untrusted, codex("danger-full-access", "untrusted"))).toBe(false);
        expect(allows(untrusted, codex("read-only", "never"))).toBe(false);
        expect(allows(from("read-only"), codex("read-only", "never"))).toBe(false);
        // The driver leaves an empty or unknown value to Codex's own config.
        const strict = { sandbox: "read-only", approvalPolicy: "untrusted" } as const;
        for (const value of ["", "none"]) {
            expect(allows(untrusted, codex(value, "untrusted"), strict)).toBe(false);
            const writes = from("workspace-write", "on-request");
            expect(allows(writes, codex("workspace-write", value), strict)).toBe(false);
        }
        // "never" can't leave the sandbox, so it is no looser than "on-request".
        expect(
            allows(from("workspace-write", "on-request"), codex("workspace-write", "never")),
        ).toBe(true);
    });

    test("Auto lets only Claude and Codex run commands unasked", () => {
        for (const agent of ["kimi", "opencode", "antigravity"] as const) {
            const auto = parent(agent, { permissionMode: "auto" });
            expect(allows(auto, { type: "codex", sandbox: "workspace-write" })).toBe(false);
            expect(allows(auto, { type: "claude", permissionMode: "auto" })).toBe(false);
            expect(allows(auto, { type: "claude", permissionMode: "acceptEdits" })).toBe(true);
        }
        const auto = parent("claude", { permissionMode: "auto" });
        expect(allows(auto, { type: "codex", sandbox: "workspace-write" })).toBe(true);
    });

    test("only Settings let a sandboxed session start one outside a sandbox", () => {
        const claudeAuto: AgentLaunchOptions = { type: "claude", permissionMode: "auto" };
        const sandboxed = [
            parent("codex", { sandbox: "workspace-write", approvalPolicy: "never" }),
            parent("antigravity", { permissionMode: "bypassPermissions", sandbox: "sandbox" }),
            parent("antigravity", { permissionMode: "bypassPermissions" }),
        ];
        for (const from of sandboxed) {
            expect(allows(from, claudeAuto)).toBe(false);
            expect(allows(from, claudeAuto, { permissionMode: "bypassPermissions" })).toBe(true);
            expect(
                allows(from, {
                    type: "codex",
                    sandbox: "workspace-write",
                    approvalPolicy: "never",
                }),
            ).toBe(true);
        }
        const open = parent("codex", { sandbox: "danger-full-access", approvalPolicy: "never" });
        expect(allows(open, claudeAuto)).toBe(true);

        const agy = (sandbox?: string) =>
            parent("antigravity", { permissionMode: "auto", sandbox });
        const leave: AgentLaunchOptions = { type: "antigravity", sandbox: false };
        expect(allows(agy("sandbox"), leave, { sandbox: true })).toBe(false);
        expect(allows(agy(), leave)).toBe(false);
        // A request can carry any JSON; the driver leaves these to Antigravity's own config.
        for (const sandbox of [null, "off"]) {
            const odd = { type: "antigravity", sandbox } as unknown as AgentLaunchOptions;
            expect(allows(agy("sandbox"), odd, { sandbox: true })).toBe(false);
            expect(allows(agy(), odd)).toBe(false);
        }
        expect(allows(agy("none"), leave, { sandbox: true })).toBe(true);
        expect(allows(agy("sandbox"), leave, { sandbox: false })).toBe(true);
    });

    test("unknown access counts as full for the request and as none for what it is held to", () => {
        const odd = { type: "claude", permissionMode: "future" } as unknown as AgentLaunchOptions;
        expect(allows(edits, odd)).toBe(false);
        expect(
            allows(parent("claude", {}), { type: "claude", permissionMode: "acceptEdits" }),
        ).toBe(false);
    });
});
