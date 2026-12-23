import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { ActionDefinition, Schedule } from "@taskflow/shared";
import { SettingsStore } from "../../src/services/settings-store";
import { resolveScheduleLaunch } from "../../src/services/schedule-launch";
import { expectRejects } from "../expect-rejects";

let dir: string;
let settingsStore: SettingsStore;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "schedule-launch-"));
    settingsStore = new SettingsStore(join(dir, "settings.json"));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

function schedule(overrides: Partial<Schedule> = {}): Schedule {
    return {
        id: "s1",
        projectId: "p1",
        name: "Nightly",
        prompt: "do it",
        expression: "1h",
        expressionType: "rate",
        timeout: 0,
        enabled: true,
        lastRunAt: null,
        lastError: null,
        nextRunAt: null,
        runningSessionId: null,
        createdAt: "",
        updatedAt: "",
        ...overrides,
    };
}

function resolve(s: Schedule, actions: ActionDefinition[] = []) {
    return resolveScheduleLaunch(s, {
        getActions: async () => actions,
        getSettings: () => settingsStore.get(),
    });
}

it("runs a schedule without an agent on the Settings default agent", async () => {
    await settingsStore.update({ general: { defaultAgent: "codex" } });
    expect(await resolve(schedule())).toEqual({
        prompt: "do it",
        sessionType: "codex",
        agentOptions: undefined,
        sessionMode: undefined,
    });
});

it("keeps a schedule's own agent and options", async () => {
    await settingsStore.update({ general: { defaultAgent: "codex" } });
    const launch = await resolve(
        schedule({ agentType: "pi", agentOptions: { type: "pi", model: "m" } }),
    );
    expect(launch.sessionType).toBe("pi");
    expect(launch.agentOptions).toEqual({ type: "pi", model: "m" });
});

it("takes the prompt, agent and options from the schedule's action", async () => {
    const action: ActionDefinition = {
        id: "a1",
        name: "Review",
        prompt: "review",
        sessionType: "shell",
        createdAt: "",
        updatedAt: "",
    };
    expect(await resolve(schedule({ actionId: "a1" }), [action])).toEqual({
        prompt: "review",
        sessionType: "shell",
        agentOptions: undefined,
        sessionMode: undefined,
    });
    await expectRejects(resolve(schedule({ actionId: "gone" }), [action]), "Action not found");
});

it("takes the session mode from the action when there is one, else from the schedule", async () => {
    const action: ActionDefinition = {
        id: "a1",
        name: "Review",
        prompt: "review",
        sessionType: "claude",
        sessionMode: "sdk",
        createdAt: "",
        updatedAt: "",
    };
    const own = schedule({ agentType: "claude", sessionMode: "default" });
    expect((await resolve(own)).sessionMode).toBe("default");
    expect((await resolve({ ...own, actionId: "a1" }, [action])).sessionMode).toBe("sdk");
    const older = { ...action, sessionMode: undefined };
    expect((await resolve({ ...own, actionId: "a1" }, [older])).sessionMode).toBeUndefined();
});
