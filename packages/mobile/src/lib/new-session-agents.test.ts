import { describe, expect, test } from "bun:test";
import type { AgentAvailability, AgentType, AppSettings } from "@taskflow/shared";

import { getStartableAgents, partitionNewSessionAgents } from "./new-session-agents";

function settingsWith(
    defaultAgent: AgentType,
    favoriteAgents: AgentType[],
): Pick<AppSettings, "general"> {
    return {
        general: {
            fontFamily: "",
            fontSize: 14,
            defaultAgent,
            defaultSessionMode: "sdk",
            defaultRuntime: "bun",
            favoriteAgents,
            confirmBeforeExit: false,
        },
    };
}

describe("getStartableAgents", () => {
    const agent = (type: AgentType, available = true): AgentAvailability => ({
        type,
        available,
        path: "",
        version: "",
    });
    const agents = [agent("pi"), agent("codex"), agent("kimi", false), agent("claude")];

    test("every installed agent can be a terminal", () => {
        expect(getStartableAgents(agents, true)).toEqual(["claude", "codex", "pi"]);
    });
    test("without terminals only those with a chat are left", () => {
        expect(getStartableAgents(agents, false)).toEqual(["claude", "codex"]);
    });
});

describe("partitionNewSessionAgents", () => {
    test("returns empty partition when no agent is installed", () => {
        expect(partitionNewSessionAgents([], settingsWith("claude", ["claude"]))).toEqual({
            primary: [],
            more: [],
            defaultAgent: null,
            fallbackAgent: null,
        });
    });

    test("shows the lone installed agent regardless of toolbar favorites", () => {
        expect(partitionNewSessionAgents(["codex"], settingsWith("claude", []))).toEqual({
            primary: ["codex"],
            more: [],
            defaultAgent: "codex",
            fallbackAgent: "codex",
        });
    });

    test("splits installed agents into toolbar favorites (in desktop order) and hidden others", () => {
        const installed: AgentType[] = ["claude", "codex", "opencode", "pi", "kimi"];
        const result = partitionNewSessionAgents(
            installed,
            settingsWith("codex", ["codex", "pi", "antigravity", "claude", "codex"]),
        );
        expect(result).toEqual({
            primary: ["codex", "pi", "claude"],
            more: ["opencode", "kimi"],
            defaultAgent: "codex",
            fallbackAgent: "codex",
        });
    });

    test("picks the first primary agent as default when configured defaultAgent is hidden under More", () => {
        const result = partitionNewSessionAgents(
            ["claude", "codex", "opencode"],
            settingsWith("opencode", ["claude", "codex"]),
        );
        expect(result.primary).toEqual(["claude", "codex"]);
        expect(result.more).toEqual(["opencode"]);
        expect(result.defaultAgent).toBe("claude");
        expect(result.fallbackAgent).toBe("opencode");
    });

    test("keeps primary empty when desktop unchecked all installed toolbar agents", () => {
        const result = partitionNewSessionAgents(
            ["claude", "codex"],
            settingsWith("claude", ["pi"]),
        );
        expect(result).toEqual({
            primary: [],
            more: ["claude", "codex"],
            defaultAgent: null,
            fallbackAgent: "claude",
        });
    });

    test("falls back to all installed agents when settings have not loaded yet", () => {
        const result = partitionNewSessionAgents(["claude", "codex"], null);
        expect(result).toEqual({
            primary: ["claude", "codex"],
            more: [],
            defaultAgent: "claude",
            fallbackAgent: "claude",
        });
    });
});
