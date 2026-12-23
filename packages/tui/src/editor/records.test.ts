import { describe, expect, it } from "bun:test";
import type { ActionDefinition, Schedule } from "@taskflow/shared";
import {
    actionRecord,
    flowRecord,
    newScheduleDraft,
    parseActionDraft,
    parseFlowDraft,
    parseScheduleDraft,
    schedulePayload,
    serializeAction,
    serializeFlow,
    serializeSchedule,
} from "./records";

const now = "2026-08-25T12:00:00.000Z";
const visibleAction: ActionDefinition = {
    id: "action-1",
    projectId: "p1",
    name: "Build",
    prompt: "bun run build",
    sessionType: "shell",
    standalone: true,
    createdAt: now,
    updatedAt: now,
};
const context = { projectId: "p1", visibleActions: [visibleAction] };
const metadata = { now: () => now, uuid: () => "generated-id" };

describe("record YAML", () => {
    it("provides a backend-valid disabled rate schedule draft", () => {
        expect(newScheduleDraft("p1")).toEqual({
            projectId: "p1",
            name: "New schedule",
            prompt: "Describe the scheduled task",
            sessionMode: "default",
            expression: "rate(1 hour)",
            expressionType: "rate",
            timeout: 30,
            enabled: false,
        });
    });

    it("validates action fields and agent option type matching", () => {
        const draft = parseActionDraft(
            "projectId: p1\nname: Review\nprompt: Check it\nsessionType: codex\nagentOptions:\n  type: codex\n  reasoningEffort: high\nstandalone: true\n",
            context,
        );
        expect(draft.agentOptions).toEqual({ type: "codex", reasoningEffort: "high" });
        expect(() =>
            parseActionDraft(
                "projectId: p1\nname: Review\nprompt: Check it\nsessionType: codex\nagentOptions:\n  type: claude\n",
                context,
            ),
        ).toThrow("must match sessionType");
        expect(() =>
            parseActionDraft(
                "projectId: p1\nname: Review\nprompt: Check it\nsessionType: shell\ntypo: true\n",
                context,
            ),
        ).toThrow('unknown key "typo"');
    });

    it("keeps the account on an action's agent options", () => {
        const draft = parseActionDraft(
            "projectId: p1\nname: Review\nprompt: Check it\nsessionType: codex\nagentOptions:\n  type: codex\n  account: work\n",
            context,
        );
        expect(draft.agentOptions).toEqual({ type: "codex", account: "work" });
        expect(() =>
            parseActionDraft(
                "projectId: p1\nname: Review\nprompt: Check it\nsessionType: codex\nagentOptions:\n  type: codex\n  account: 5\n",
                context,
            ),
        ).toThrow("agentOptions.account");
    });

    it("validates flow IDs, inputs, action references, and inline actions", () => {
        const draft = parseFlowDraft(
            "projectId: p1\nname: Release\ndescription: Ship it\ninputs:\n  - id: target\n    label: Target\n    type: filepath\nactions:\n  - id: build\n    actionId: action-1\n  - id: verify\n    inline:\n      name: Verify\n      prompt: bun test\n      sessionType: shell\n",
            context,
        );
        expect(draft.actions).toHaveLength(2);
        expect(draft.inputs?.[0]?.type).toBe("filepath");
        expect(() =>
            parseFlowDraft(
                "projectId: p1\nname: Bad\ndescription: ''\nactions:\n  - id: one\n    actionId: missing\n",
                context,
            ),
        ).toThrow("not visible");
        expect(() =>
            parseFlowDraft(
                "projectId: p1\nname: Bad\ndescription: ''\ninputs:\n  - {id: same, label: A, type: text}\n  - {id: same, label: B, type: text}\nactions:\n  - {id: one, actionId: action-1}\n",
                context,
            ),
        ).toThrow('duplicate id "same"');
    });

    it("keeps the account on an inline flow action's agent options", () => {
        const draft = parseFlowDraft(
            "projectId: p1\nname: Release\ndescription: Ship it\nactions:\n  - id: verify\n    inline:\n      name: Verify\n      prompt: bun test\n      sessionType: claude\n      agentOptions:\n        type: claude\n        account: work\n",
            context,
        );
        expect(draft.actions[0]?.inline?.agentOptions).toEqual({
            type: "claude",
            account: "work",
        });
        expect(() =>
            parseFlowDraft(
                "projectId: p1\nname: Release\ndescription: Ship it\nactions:\n  - id: verify\n    inline:\n      name: Verify\n      prompt: bun test\n      sessionType: claude\n      agentOptions:\n        type: claude\n        account: 5\n",
                context,
            ),
        ).toThrow("agentOptions.account");
    });

    it("requires one runnable schedule source and a project on create", () => {
        const draft = parseScheduleDraft(
            "projectId: p1\nname: Nightly\nactionId: action-1\nexpression: '0 2 * * *'\nexpressionType: cron\ntimeout: 30\nenabled: false\n",
            context,
            true,
        );
        expect(draft.actionId).toBe("action-1");
        expect(() =>
            parseScheduleDraft(
                "projectId: p1\nname: Bad\nprompt: echo ok\nactionId: action-1\nexpression: 5m\nexpressionType: rate\ntimeout: 30\nenabled: false\n",
                context,
                true,
            ),
        ).toThrow("exactly one");
        expect(() =>
            parseScheduleDraft(
                "name: Bad\nprompt: echo ok\nexpression: 5m\nexpressionType: rate\ntimeout: 30\nenabled: false\n",
                { ...context, projectId: null },
                true,
            ),
        ).toThrow("projectId is required");
    });

    it("keeps an edited schedule's own action after it stops being standalone", () => {
        const hidden = { ...visibleAction, id: "hidden", standalone: false };
        const source =
            "name: Nightly\nactionId: hidden\nexpression: '0 2 * * *'\nexpressionType: cron\ntimeout: 30\nenabled: false\n";
        const hiddenContext = { ...context, visibleActions: [visibleAction, hidden] };
        expect(
            parseScheduleDraft(source, { ...hiddenContext, savedActionId: "hidden" }, false)
                .actionId,
        ).toBe("hidden");
        expect(() =>
            parseScheduleDraft(source, { ...hiddenContext, savedActionId: "action-1" }, false),
        ).toThrow("visible standalone action");
    });

    it("keeps the account on a schedule's agent options", () => {
        const draft = parseScheduleDraft(
            "projectId: p1\nname: Nightly\nprompt: echo ok\nagentType: codex\nagentOptions:\n  type: codex\n  account: work\nexpression: '0 2 * * *'\nexpressionType: cron\ntimeout: 30\nenabled: false\n",
            context,
            true,
        );
        expect(draft.agentOptions).toEqual({ type: "codex", account: "work" });
        expect(() =>
            parseScheduleDraft(
                "projectId: p1\nname: Nightly\nprompt: echo ok\nagentType: codex\nagentOptions:\n  type: codex\n  account: 5\nexpression: '0 2 * * *'\nexpressionType: cron\ntimeout: 30\nenabled: false\n",
                context,
                true,
            ),
        ).toThrow("agentOptions.account");
    });

    it("owns IDs and timestamps and emits full schedule updates with null clearing", () => {
        const actionDraft = parseActionDraft(
            "projectId: p1\nname: Build\nprompt: bun run build\nsessionType: shell\n",
            context,
        );
        expect(actionRecord(actionDraft, undefined, metadata)).toMatchObject({
            id: "generated-id",
            createdAt: now,
            updatedAt: now,
        });
        const flowDraft = parseFlowDraft(
            "projectId: p1\nname: Flow\ndescription: ''\nactions:\n  - {id: build, actionId: action-1}\n",
            context,
        );
        expect(flowRecord(flowDraft, undefined, metadata).id).toBe("generated-id");

        const existing: Schedule = {
            id: "schedule-1",
            projectId: "p1",
            name: "Old",
            prompt: "old",
            actionId: "action-1",
            conditionScript: "test -s inbox",
            agentType: "codex",
            agentOptions: { type: "codex", model: "old" },
            expression: "5m",
            expressionType: "rate",
            timeout: 30,
            enabled: false,
            lastRunAt: null,
            lastError: null,
            nextRunAt: null,
            runningSessionId: null,
            createdAt: now,
            updatedAt: now,
        };
        expect(
            parseScheduleDraft(serializeSchedule(existing, false), context, false),
        ).toMatchObject({
            prompt: undefined,
            actionId: "action-1",
            conditionScript: "test -s inbox",
        });

        const draft = parseScheduleDraft(
            "name: Updated\nprompt: echo ok\nexpression: 10m\nexpressionType: rate\ntimeout: 45\nenabled: false\n",
            context,
            false,
        );
        expect(schedulePayload(draft, existing)).toEqual({
            id: "schedule-1",
            name: "Updated",
            prompt: "echo ok",
            conditionScript: null,
            actionId: null,
            agentType: null,
            agentOptions: null,
            expression: "10m",
            expressionType: "rate",
            timeout: 45,
            enabled: false,
        });
    });

    it("serializes stable YAML comments without immutable metadata", () => {
        const actionYaml = serializeAction(visibleAction);
        expect(actionYaml).toContain("# sessionType and agentType:");
        expect(actionYaml).not.toContain("createdAt");
        expect(
            serializeFlow(
                flowRecord(
                    parseFlowDraft(
                        "projectId: p1\nname: Flow\ndescription: ''\nactions:\n  - {id: build, actionId: action-1}\n",
                        context,
                    ),
                    undefined,
                    metadata,
                ),
                [visibleAction],
            ),
        ).toContain("# action action-1: Build");
        expect(
            serializeSchedule(
                {
                    projectId: "p1",
                    name: "New",
                    prompt: "echo ok",
                    expression: "5m",
                    expressionType: "rate",
                    timeout: 30,
                    enabled: false,
                },
                true,
            ),
        ).toContain("projectId: p1");
    });
});

describe("session mode in records", () => {
    const review: ActionDefinition = { ...visibleAction, sessionType: "claude" };
    const nightly: Schedule = {
        id: "s1",
        projectId: "p1",
        name: "Nightly",
        prompt: "Work",
        expression: "rate(1 hour)",
        expressionType: "rate",
        timeout: 30,
        enabled: true,
        lastRunAt: null,
        lastError: null,
        nextRunAt: null,
        runningSessionId: null,
        createdAt: now,
        updatedAt: now,
    };
    const flow = (sessionMode?: "sdk") => ({
        id: "f1",
        name: "Flow",
        description: "",
        actions: [
            {
                id: "e1",
                inline: {
                    name: "Step",
                    prompt: "Go",
                    sessionType: "claude" as const,
                    ...(sessionMode && { sessionMode }),
                },
            },
        ],
        createdAt: now,
        updatedAt: now,
    });
    const withoutMode = (yaml: string) => yaml.replace(/^ *sessionMode: sdk\n/m, "");

    it("survives an edit of an action, a flow step and a schedule", () => {
        const action = parseActionDraft(
            serializeAction({ ...review, sessionMode: "sdk" }),
            context,
        );
        expect(action.sessionMode).toBe("sdk");
        const step = parseFlowDraft(serializeFlow(flow("sdk"), []), context).actions[0];
        expect(step.inline?.sessionMode).toBe("sdk");
        const schedule = parseScheduleDraft(
            serializeSchedule({ ...nightly, sessionMode: "sdk" }, false),
            context,
            false,
        );
        expect(schedulePayload(schedule, nightly)).toMatchObject({ sessionMode: "sdk" });
    });

    it("refuses an unknown mode with the list of modes", () => {
        const yaml = serializeAction({ ...review, sessionMode: "sdk" });
        expect(yaml).toContain("# sessionMode: cli, sdk, default");
        expect(() =>
            parseActionDraft(yaml.replace("sessionMode: sdk", "sessionMode: chat"), context),
        ).toThrow("cli, sdk, default");
    });

    it("leaves a record that never had one without it", () => {
        const yaml = serializeAction(review);
        expect(yaml).not.toMatch(/^sessionMode/m);
        expect(actionRecord(parseActionDraft(yaml, context), review).sessionMode).toBeUndefined();
        const schedule = parseScheduleDraft(serializeSchedule(nightly, false), context, false);
        expect(schedulePayload(schedule, nightly).sessionMode).toBeUndefined();
        const stored = flowRecord(parseFlowDraft(serializeFlow(flow(), []), context), flow());
        expect(stored.actions[0].inline?.sessionMode).toBeUndefined();
    });

    it("turns a removed key into CLI, because a missing one would keep the stored mode", () => {
        const action = { ...review, sessionMode: "sdk" as const };
        const draft = parseActionDraft(withoutMode(serializeAction(action)), context);
        expect(actionRecord(draft, action).sessionMode).toBe("cli");
        const edited = parseFlowDraft(withoutMode(serializeFlow(flow("sdk"), [])), context);
        expect(flowRecord(edited, flow("sdk")).actions[0].inline?.sessionMode).toBe("cli");
        const schedule = { ...nightly, sessionMode: "sdk" as const };
        const change = parseScheduleDraft(
            withoutMode(serializeSchedule(schedule, false)),
            context,
            false,
        );
        expect(schedulePayload(change, schedule).sessionMode).toBe("cli");
    });
});
