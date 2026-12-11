import { describe, expect, it } from "bun:test";
import type { AgentLaunchOptions } from "@taskflow/shared";
import { normalizeAgentOptions } from "./normalize-agent-options";

describe("normalizeAgentOptions Claude migrations", () => {
    it("maps a legacy dangerous toggle to bypassPermissions", () => {
        const legacy = {
            type: "claude",
            dangerouslySkipPermissions: true,
        } as unknown as AgentLaunchOptions;

        expect(normalizeAgentOptions("claude", legacy)).toEqual({
            type: "claude",
            permissionMode: "bypassPermissions",
            model: undefined,
            effort: undefined,
        });
    });

    it("prefers an explicit permission mode over the legacy toggle", () => {
        const legacy = {
            type: "claude",
            dangerouslySkipPermissions: true,
            permissionMode: "manual",
        } as unknown as AgentLaunchOptions;

        const normalized = normalizeAgentOptions("claude", legacy);
        expect(normalized?.type).toBe("claude");
        if (normalized?.type !== "claude") throw new Error("Expected Claude options");
        expect(normalized.permissionMode).toBe("manual");
    });
});

describe("normalizeAgentOptions legacy data tolerance", () => {
    it("drops options for removed agent types", () => {
        const legacy = {
            type: "gemini",
            approvalMode: "yolo",
        } as unknown as AgentLaunchOptions;

        expect(normalizeAgentOptions("gemini" as never, legacy)).toBeUndefined();
    });

    it("drops the retired opencode variant field from persisted options", () => {
        const legacy = {
            type: "opencode",
            model: "opencode/big-pickle",
            variant: "high",
        } as unknown as AgentLaunchOptions;

        expect(normalizeAgentOptions("opencode", legacy)).toEqual({
            type: "opencode",
            model: "opencode/big-pickle",
            autoApprove: undefined,
        });
    });

    it("keeps an explicit false so it overrides the machine default", () => {
        expect(
            normalizeAgentOptions("codex", {
                type: "codex",
                dangerouslyBypassApprovalsAndSandbox: false,
            }),
        ).toMatchObject({ dangerouslyBypassApprovalsAndSandbox: false });
        expect(normalizeAgentOptions("opencode", { type: "opencode", autoApprove: false })).toEqual(
            { type: "opencode", model: undefined, autoApprove: false },
        );
        expect(
            normalizeAgentOptions("antigravity", {
                type: "antigravity",
                remoteControl: false,
            }),
        ).toMatchObject({ remoteControl: false });
    });
});

describe("normalizeAgentOptions accounts", () => {
    it("keeps the account for Claude and Codex", () => {
        expect(normalizeAgentOptions("claude", { type: "claude", account: "a1" })).toMatchObject({
            account: "a1",
        });
        expect(normalizeAgentOptions("codex", { type: "codex", account: "default" })).toMatchObject(
            { account: "default" },
        );
    });

    it("leaves account undefined when inheriting", () => {
        const normalized = normalizeAgentOptions("codex", { type: "codex" });
        expect(normalized?.type === "codex" ? normalized.account : "wrong").toBeUndefined();
    });
});
