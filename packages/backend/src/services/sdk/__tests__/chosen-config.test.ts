import { describe, expect, test } from "bun:test";
import { normalizeClaudeLaunchOptions } from "../../claude-options";
import { withChosenConfig } from "../chosen-config";

describe("withChosenConfig", () => {
    test("a Claude chat resumes with the mode, model and effort chosen in it", () => {
        expect(
            withChosenConfig(
                "claude",
                { type: "claude", model: "opus", permissionMode: "auto" },
                {
                    model: "sonnet",
                    effort: "high",
                    permissionMode: "plan",
                },
            ),
        ).toEqual({ type: "claude", model: "sonnet", effort: "high", permissionMode: "plan" });
    });

    test("Claude's own word for asking is stored as the launch option for it", () => {
        expect(withChosenConfig("claude", undefined, { permissionMode: "default" })).toEqual({
            type: "claude",
            permissionMode: "manual",
        });
    });

    test("a Claude chat that leaves bypass can return to it after a resume", () => {
        const plan = withChosenConfig(
            "claude",
            { type: "claude", permissionMode: "bypassPermissions" },
            { permissionMode: "plan" },
        );
        expect(normalizeClaudeLaunchOptions(plan)).toEqual({
            type: "claude",
            permissionMode: "plan",
            allowBypass: true,
        });
    });

    test("a reset takes the launch model away", () => {
        expect(
            withChosenConfig("claude", { type: "claude", model: "opus" }, { model: "" }),
        ).toEqual({ type: "claude" });
        expect(
            withChosenConfig(
                "codex",
                { type: "codex", model: "gpt-6", reasoningEffort: "high" },
                { model: "", effort: "default" },
            ),
        ).toEqual({ type: "codex" });
    });

    test("restricting one half of a Codex bypass keeps the other as it was", () => {
        const bypass = { type: "codex", dangerouslyBypassApprovalsAndSandbox: true } as const;
        expect(withChosenConfig("codex", bypass, { sandbox: "read-only" })).toEqual({
            type: "codex",
            approvalPolicy: "never",
            sandbox: "read-only",
        });
        expect(withChosenConfig("codex", bypass, { approvalPolicy: "on-request" })).toEqual({
            type: "codex",
            approvalPolicy: "on-request",
            sandbox: "danger-full-access",
        });
        expect(withChosenConfig("codex", bypass, { model: "gpt-6" })).toEqual({
            ...bypass,
            model: "gpt-6",
        });
    });

    test("agents that restore their own config are left alone", () => {
        const options = { type: "kimi", permissionMode: "manual" } as const;
        expect(withChosenConfig("kimi", options, { permissionMode: "auto" })).toBe(options);
    });
});
