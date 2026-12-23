import { describe, expect, it } from "bun:test";
import type { ActionDefinition, FlowDefinition, FlowRun, FlowRunStatus } from "@taskflow/shared";
import { canRunAction, hasRunMenuItems, offersFlows, resolveActionLaunch } from "@/lib/run-menu";
import type { RunActionOverride, RunMenuData } from "@/lib/run-menu";

const stamp = "2026-11-01T00:00:00.000Z";

const flow: FlowDefinition = {
    id: "flow-1",
    name: "Review",
    description: "",
    actions: [],
    createdAt: stamp,
    updatedAt: stamp,
};

function action(
    id: string,
    sessionType: ActionDefinition["sessionType"],
    agentOptions?: ActionDefinition["agentOptions"],
): ActionDefinition {
    return {
        id,
        name: id,
        sessionType,
        prompt: "pwd",
        agentOptions,
        standalone: true,
        createdAt: stamp,
        updatedAt: stamp,
    };
}

function run(status: FlowRunStatus): FlowRun {
    return {
        taskId: "task-1",
        flowId: "flow-1",
        status,
        currentActionIndex: 0,
        actions: [],
        artifacts: [],
        startedAt: stamp,
    };
}

function data(overrides: Partial<RunMenuData>): RunMenuData {
    return {
        scripts: {},
        defaultRuntime: "bun",
        agentCommands: [],
        flows: [],
        standaloneActions: [],
        activeFlowRun: null,
        agents: [],
        online: true,
        ...overrides,
    };
}

describe("run menu flows", () => {
    for (const status of ["completed", "failed"] as const) {
        it(`offers flows after a ${status} run`, () => {
            const menu = data({ flows: [flow], activeFlowRun: run(status) });
            expect(offersFlows(menu)).toBe(true);
            expect(hasRunMenuItems(menu)).toBe(true);
        });
    }

    for (const status of ["running", "paused"] as const) {
        it(`hides flows while a run is ${status}`, () => {
            const menu = data({ flows: [flow], activeFlowRun: run(status) });
            expect(offersFlows(menu)).toBe(false);
            expect(hasRunMenuItems(menu)).toBe(false);
        });
    }
});

describe("run menu actions offline and availability", () => {
    it("keeps shell actions runnable and disables agent actions offline", () => {
        expect(canRunAction(action("shell-1", "shell"), false)).toBe(true);
        expect(canRunAction(action("agent-1", "claude"), false)).toBe(false);
    });

    it("keeps an agent action runnable when its default agent is uninstalled but another agent is installed", () => {
        const agents = [
            { type: "claude" as const, available: false, path: "", version: "" },
            { type: "codex" as const, available: true, path: "/bin/codex", version: "1.0.0" },
        ];
        expect(canRunAction(action("agent-1", "claude"), true, agents)).toBe(true);
    });

    it("disables an agent action when every agent is unavailable", () => {
        const agents = [
            { type: "claude" as const, available: false, path: "", version: "" },
            { type: "codex" as const, available: false, path: "", version: "" },
            { type: "opencode" as const, available: false, path: "", version: "" },
            { type: "pi" as const, available: false, path: "", version: "" },
            { type: "kimi" as const, available: false, path: "", version: "" },
            { type: "antigravity" as const, available: false, path: "", version: "" },
        ];
        expect(canRunAction(action("agent-1", "claude"), true, agents)).toBe(false);
    });
});

describe("resolveActionLaunch", () => {
    it("preserves default agent and saved options when run without overrides", () => {
        const saved = { type: "claude" as const, model: "opus", effort: "high" as const };
        expect(resolveActionLaunch(action("review", "claude", saved))).toEqual({
            kind: "agent",
            agentType: "claude",
            agentOptions: saved,
            mode: "cli",
        });
    });

    it("drops original agentOptions when switching to another agent without explicit options", () => {
        const saved = { type: "claude" as const, model: "opus" };
        expect(
            resolveActionLaunch(action("review", "claude", saved), { agentType: "codex" }),
        ).toEqual({
            kind: "agent",
            agentType: "codex",
            agentOptions: undefined,
            mode: "cli",
        });
    });

    it("applies explicit agentOptions when overriding default or another agent", () => {
        const codexOpts = { type: "codex" as const, model: "gpt-6.2-sol" };
        expect(
            resolveActionLaunch(action("review", "claude", { type: "claude", model: "opus" }), {
                agentType: "codex",
                agentOptions: codexOpts,
            }),
        ).toEqual({
            kind: "agent",
            agentType: "codex",
            agentOptions: codexOpts,
            mode: "cli",
        });
    });

    it("launches in the saved mode, also with another agent or other options", () => {
        const mode = (
            sessionMode: ActionDefinition["sessionMode"],
            override?: RunActionOverride,
        ) => {
            const launch = resolveActionLaunch(
                { ...action("review", "claude"), sessionMode },
                override,
            );
            if (launch.kind !== "agent") throw new Error("not an agent");
            return [launch.mode, launch.cliFallback];
        };
        expect(mode(undefined)).toEqual(["cli", undefined]);
        expect(mode("cli")).toEqual(["cli", undefined]);
        expect(mode("default")).toEqual([undefined, undefined]);
        expect(mode("sdk")).toEqual(["sdk", true]);
        expect(mode("sdk", { agentType: "codex" })).toEqual(["sdk", true]);
        expect(mode("sdk", { agentOptions: { type: "claude", model: "opus" } })).toEqual([
            "sdk",
            true,
        ]);
        expect(mode("sdk", { agentType: "pi" })).toEqual(["cli", undefined]);
    });

    it("resolves shell actions with trailing carriage return", () => {
        expect(resolveActionLaunch(action("lint", "shell"))).toEqual({
            kind: "shell",
            command: "pwd\r",
        });
    });
});
