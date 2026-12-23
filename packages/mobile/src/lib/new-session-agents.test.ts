import { describe, expect, test } from "bun:test";
import type { AgentType, AppSettings, SdkAgentType } from "@taskflow/shared";

import { partitionNewSessionAgents } from "./new-session-agents";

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

describe("partitionNewSessionAgents", () => {
    test("returns empty partition when no SDK agent is installed", () => {
        expect(partitionNewSessionAgents([], settingsWith("claude", ["claude"]))).toEqual({
            primary: [],
            more: [],
            defaultAgent: null,
            fallbackAgent: null,
            autoLaunchAgent: null,
        });
    });

    test("auto-launches the lone installed SDK agent regardless of toolbar favorites", () => {
        expect(partitionNewSessionAgents(["codex"], settingsWith("claude", []))).toEqual({
            primary: ["codex"],
            more: [],
            defaultAgent: "codex",
            fallbackAgent: "codex",
            autoLaunchAgent: "codex",
        });
    });

    test("splits installed agents into toolbar favorites (in desktop order) and hidden others", () => {
        const installed: SdkAgentType[] = ["claude", "codex", "opencode", "kimi"];
        const result = partitionNewSessionAgents(
            installed,
            settingsWith("codex", ["codex", "pi", "claude", "codex"]),
        );
        expect(result).toEqual({
            primary: ["codex", "claude"],
            more: ["opencode", "kimi"],
            defaultAgent: "codex",
            fallbackAgent: "codex",
            autoLaunchAgent: null,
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
        expect(result.autoLaunchAgent).toBeNull();
    });

    test("keeps primary empty when desktop unchecked all installed SDK toolbar agents", () => {
        const result = partitionNewSessionAgents(
            ["claude", "codex"],
            settingsWith("claude", ["pi"]),
        );
        expect(result).toEqual({
            primary: [],
            more: ["claude", "codex"],
            defaultAgent: null,
            fallbackAgent: "claude",
            autoLaunchAgent: null,
        });
    });

    test("falls back to all installed agents when settings have not loaded yet", () => {
        const result = partitionNewSessionAgents(["claude", "codex"], null);
        expect(result).toEqual({
            primary: ["claude", "codex"],
            more: [],
            defaultAgent: "claude",
            fallbackAgent: "claude",
            autoLaunchAgent: null,
        });
    });

    test("shows the sheet for a lone agent when the workspace has actions", () => {
        const result = partitionNewSessionAgents(["codex"], settingsWith("codex", []), true);
        expect(result.autoLaunchAgent).toBeNull();
        expect(result).toMatchObject({ primary: ["codex"], defaultAgent: "codex" });
    });
});
