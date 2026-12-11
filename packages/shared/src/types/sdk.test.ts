import { describe, expect, test } from "bun:test";
import { ALL_AGENT_TYPES, SDK_SUPPORTED_AGENT_TYPES, supportsSdkMode } from "./agent";

describe("supportsSdkMode", () => {
    test("returns true for every supported SDK agent type", () => {
        for (const agent of SDK_SUPPORTED_AGENT_TYPES) {
            expect(supportsSdkMode(agent)).toBe(true);
        }
        expect(SDK_SUPPORTED_AGENT_TYPES).toEqual([
            "claude",
            "codex",
            "opencode",
            "kimi",
            "antigravity",
        ]);
    });

    test("returns false for pi, non-agent session types, and invalid values", () => {
        expect(supportsSdkMode("pi")).toBe(false);
        expect(supportsSdkMode("shell")).toBe(false);
        expect(supportsSdkMode("editor")).toBe(false);
        expect(supportsSdkMode("")).toBe(false);
        expect(supportsSdkMode(null)).toBe(false);
        expect(supportsSdkMode(undefined)).toBe(false);
        expect(supportsSdkMode(42)).toBe(false);
        expect(supportsSdkMode({})).toBe(false);
    });

    test("matches all current agent types except pi", () => {
        const supported = ALL_AGENT_TYPES.filter((type) => supportsSdkMode(type));
        expect(supported).toEqual(["claude", "codex", "opencode", "kimi", "antigravity"]);
    });
});
