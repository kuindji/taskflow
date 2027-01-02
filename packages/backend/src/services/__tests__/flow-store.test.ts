import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { FlowStore } from "../flow-store";
import type { ActionInline, FlowDefinition } from "@taskflow/shared";
import { expectRejects } from "../../../tests/expect-rejects";

let tempDir: string;
let store: FlowStore;

beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "flow-store-test-"));
    store = new FlowStore(join(tempDir, "flows"), join(tempDir, "flow-runs"));
    await store.init();
});

afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
});

describe("action definitions", () => {
    test("saveAction and getActions round-trips", async () => {
        const action = {
            id: "action-1",
            name: "Planning",
            prompt: "Write a plan",
            sessionType: "claude" as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveAction(action);
        const actions = await store.getActions();
        expect(actions).toHaveLength(1);
        expect(actions[0].name).toBe("Planning");
    });

    test("saveAction updates existing action", async () => {
        const action = {
            id: "action-1",
            name: "Planning",
            prompt: "Write a plan",
            sessionType: "claude" as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveAction(action);
        await store.saveAction({ ...action, name: "Planning v2" });
        const actions = await store.getActions();
        expect(actions).toHaveLength(1);
        expect(actions[0].name).toBe("Planning v2");
    });

    test("deleteAction removes an unreferenced action", async () => {
        const action = {
            id: "action-1",
            name: "Planning",
            prompt: "Write a plan",
            sessionType: "claude" as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveAction(action);
        await store.deleteAction("action-1");
        const actions = await store.getActions();
        expect(actions).toHaveLength(0);
    });

    test("deleteAction rejects a referenced action", async () => {
        const action = {
            id: "action-1",
            name: "Planning",
            prompt: "Write a plan",
            sessionType: "claude" as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const flow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "test",
            actions: [{ id: "entry-1", actionId: "action-1" }],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };

        await store.saveAction(action);
        await store.saveFlow(flow);

        expect(store.deleteAction("action-1")).rejects.toThrow(
            'Cannot delete action "action-1" because it is used by: Feature Dev',
        );
        expect(store.getActions()).resolves.toHaveLength(1);
    });

    test("getFlowsReferencingAction returns flows that use an action", async () => {
        const action = {
            id: "action-1",
            name: "Planning",
            prompt: "Write a plan",
            sessionType: "claude" as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const flow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "test",
            actions: [{ id: "entry-1", actionId: "action-1" }],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveAction(action);
        await store.saveFlow(flow);

        const referencing = await store.getFlowsReferencingAction("action-1");
        expect(referencing.map((entry) => entry.id)).toEqual(["flow-1"]);
    });

    test("getActions rethrows malformed JSON", async () => {
        await writeFile(join(tempDir, "flows", "actions.json"), "{bad json");

        expect(store.getActions()).rejects.toThrow();
    });
});

describe("flow definitions", () => {
    test("saveFlow and getFlows round-trips", async () => {
        const flow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "Full feature lifecycle",
            actions: [
                {
                    id: "entry-1",
                    inline: {
                        name: "Plan",
                        prompt: "Plan it",
                        sessionType: "claude" as const,
                    },
                },
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveFlow(flow);
        const flows = await store.getFlows();
        expect(flows).toHaveLength(1);
        expect(flows[0].name).toBe("Feature Dev");
    });

    test("deleteFlow removes flow", async () => {
        const flow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "test",
            actions: [
                {
                    id: "entry-1",
                    inline: {
                        name: "Plan",
                        prompt: "Plan it",
                        sessionType: "claude" as const,
                    },
                },
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveFlow(flow);
        await store.deleteFlow("flow-1");
        const flows = await store.getFlows();
        expect(flows).toHaveLength(0);
    });

    test("deleteFlow rejects flows with active runs", async () => {
        const flow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "test",
            actions: [
                {
                    id: "entry-1",
                    inline: {
                        name: "Plan",
                        prompt: "Plan it",
                        sessionType: "claude" as const,
                    },
                },
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        await store.saveFlow(flow);
        await store.saveFlowRun({
            taskId: "task-1",
            flowId: "flow-1",
            status: "running",
            currentActionIndex: 0,
            actions: [{ actionEntryId: "entry-1", status: "running" }],
            artifacts: [],
            startedAt: new Date().toISOString(),
        });

        expect(store.deleteFlow("flow-1")).rejects.toThrow(
            'Cannot delete flow "flow-1" while it has active runs',
        );
        expect(store.getFlows()).resolves.toHaveLength(1);
    });

    test("saveFlow rejects entries without exactly one action source", async () => {
        const createdAt = new Date().toISOString();
        const invalidFlow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "test",
            actions: [
                {
                    id: "entry-1",
                    actionId: "action-1",
                    inline: {
                        name: "Plan",
                        prompt: "Plan it",
                        sessionType: "claude" as const,
                    },
                },
            ],
            createdAt,
            updatedAt: createdAt,
        };

        expect(store.saveFlow(invalidFlow as never)).rejects.toThrow(
            'Flow action "entry-1" must define exactly one of actionId or inline',
        );
    });

    test("saveFlow rejects flows without actions", async () => {
        expect(
            store.saveFlow({
                id: "flow-1",
                name: "Feature Dev",
                description: "test",
                actions: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            }),
        ).rejects.toThrow('Flow "flow-1" must define at least one action');
    });

    test("getFlows rethrows malformed JSON", async () => {
        await writeFile(join(tempDir, "flows", "definitions.json"), "{bad json");

        expect(store.getFlows()).rejects.toThrow();
    });
});

describe("flow runs", () => {
    test("deleteFlow ignores a legacy run superseded by the main instance's record", async () => {
        const flow = {
            id: "flow-1",
            name: "Feature Dev",
            description: "test",
            actions: [
                {
                    id: "entry-1",
                    inline: { name: "Plan", prompt: "Plan it", sessionType: "claude" as const },
                },
            ],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const run = {
            taskId: "task-1",
            flowId: "flow-1",
            currentActionIndex: 0,
            actions: [{ actionEntryId: "entry-1", status: "running" as const }],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        await store.saveFlow(flow);
        // Written before runs were partitioned by instance.
        await writeFile(
            join(tempDir, "flow-runs", "task-1--flow-1.json"),
            JSON.stringify({ ...run, status: "paused" }),
        );
        await store.saveFlowRun({ ...run, status: "completed" });

        await store.deleteFlow("flow-1");
        expect(await store.getFlows()).toEqual([]);
    });

    test("partitions runs by Taskflow instance", async () => {
        const production = new FlowStore(
            join(tempDir, "flows"),
            join(tempDir, "flow-runs"),
            "main",
        );
        const development = new FlowStore(
            join(tempDir, "flows"),
            join(tempDir, "flow-runs"),
            "dev-main",
        );
        await production.init();
        await development.init();
        const base = {
            taskId: "task-1",
            flowId: "flow-1",
            currentActionIndex: 0,
            actions: [{ actionEntryId: "entry-1", status: "running" as const }],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        await production.saveFlowRun({ ...base, status: "running" });
        await development.saveFlowRun({ ...base, status: "paused" });

        expect((await production.getFlowRun("task-1", "flow-1"))?.status).toBe("running");
        expect((await development.getFlowRun("task-1", "flow-1"))?.status).toBe("paused");
    });

    test("saveFlowRun and getFlowRun round-trips", async () => {
        const run = {
            taskId: "task-1",
            flowId: "flow-1",
            status: "running" as const,
            currentActionIndex: 0,
            actions: [{ actionEntryId: "entry-1", status: "running" as const }],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        await store.saveFlowRun(run);
        const result = await store.getFlowRun("task-1", "flow-1");
        expect(result).not.toBeNull();
        expect(result?.status).toBe("running");
    });

    test("getFlowRunsForOwner returns all runs for a task", async () => {
        const run1 = {
            taskId: "task-1",
            flowId: "flow-1",
            status: "completed" as const,
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        const run2 = {
            taskId: "task-1",
            flowId: "flow-2",
            status: "running" as const,
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        await store.saveFlowRun(run1);
        await store.saveFlowRun(run2);
        const runs = await store.getFlowRunsForOwner("task-1");
        expect(runs).toHaveLength(2);
    });

    test("getFlowRunsForOwner rethrows malformed JSON", async () => {
        await writeFile(join(tempDir, "flow-runs", "task-1--flow-1.json"), "{bad json");

        expect(store.getFlowRunsForOwner("task-1")).rejects.toThrow();
    });

    test("getFlowRunsForOwner ignores unrelated corrupt files, rejects unsafe ids, and avoids prefix collisions", async () => {
        await store.saveFlowRun({
            taskId: "a",
            flowId: "flow-1",
            status: "running",
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        });
        await store.saveFlowRun({
            taskId: "a--b",
            flowId: "flow-2",
            status: "running",
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        });
        await writeFile(join(tempDir, "flow-runs", "main", "other--flow-3.json"), "{corrupt");

        expect(await store.getFlowRunsForOwner("../escape")).toEqual([]);
        const runsA = await store.getFlowRunsForOwner("a");
        expect(runsA.map((r) => r.flowId)).toEqual(["flow-1"]);
    });

    test("getAllActiveRuns skips valid JSON files missing an owner", async () => {
        await writeFile(join(tempDir, "flow-runs", "main", "orphan--flow-1.json"), "{}");
        await store.saveFlowRun({
            taskId: "task-ok",
            flowId: "flow-ok",
            status: "running",
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        });
        const active = await store.getAllActiveRuns();
        expect(active.map((r) => r.flowId)).toEqual(["flow-ok"]);
    });

    test("deleteFlowRun removes run", async () => {
        const run = {
            taskId: "task-1",
            flowId: "flow-1",
            status: "running" as const,
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        await store.saveFlowRun(run);
        await store.deleteFlowRun("task-1", "flow-1");
        const result = await store.getFlowRun("task-1", "flow-1");
        expect(result).toBeNull();
    });

    test("getFlowRun rethrows malformed JSON", async () => {
        await writeFile(join(tempDir, "flow-runs", "task-1--flow-1.json"), "{bad json");

        expect(store.getFlowRun("task-1", "flow-1")).rejects.toThrow();
    });

    test("rejects traversal characters in flow and owner ids", async () => {
        expect(await store.getFlowRun("../escape", "flow-1")).toBeNull();
        expect(await store.getFlowRun("task-1", "../escape")).toBeNull();
        await expectRejects(store.deleteFlowRun("task-1", "a/b"), "Invalid");
        await expectRejects(
            store.saveFlowRun({
                taskId: "task-1",
                flowId: "../escape",
                status: "running",
                currentActionIndex: 0,
                actions: [],
                artifacts: [],
                startedAt: new Date().toISOString(),
            }),
            "Invalid",
        );
    });

    test("getAllActiveRuns skips corrupt JSON files while returning valid active runs", async () => {
        const validRun = {
            taskId: "task-1",
            flowId: "flow-1",
            status: "running" as const,
            currentActionIndex: 0,
            actions: [],
            artifacts: [],
            startedAt: new Date().toISOString(),
        };
        await store.saveFlowRun(validRun);
        await writeFile(join(tempDir, "flow-runs", "main", "task-2--flow-2.json"), "{corrupt");

        const active = await store.getAllActiveRuns();
        expect(active).toHaveLength(1);
        expect(active[0].taskId).toBe("task-1");
    });
});

describe("assertValidFlowDefinition — loop", () => {
    test("accepts a definition with loop true", async () => {
        expect(
            await store.saveFlow({
                id: "loop-flow",
                name: "Loop",
                description: "",
                loop: true,
                actions: [
                    { id: "entry-1", inline: { name: "A", prompt: "p", sessionType: "claude" } },
                ],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            }),
        ).toMatchObject({ id: "loop-flow", loop: true });
    });

    test("rejects a non-boolean loop", async () => {
        const flow = {
            id: "bad-loop-flow",
            name: "Bad",
            description: "",
            loop: "false",
            actions: [{ id: "entry-1", inline: { name: "A", prompt: "p", sessionType: "claude" } }],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        } as unknown as FlowDefinition;

        const rejection = await store.saveFlow(flow).catch((error: unknown) => error);

        expect(rejection).toBeInstanceOf(Error);
        expect(rejection).toHaveProperty(
            "message",
            'Flow "bad-loop-flow" has a non-boolean loop value',
        );
    });
});

describe("saved session mode", () => {
    const now = new Date().toISOString();
    const action = {
        id: "action-1",
        name: "Planning",
        prompt: "Write a plan",
        sessionType: "claude" as const,
        createdAt: now,
        updatedAt: now,
    };
    const flowWith = (...inlines: Partial<ActionInline>[]): FlowDefinition => ({
        id: "flow-1",
        name: "Flow",
        description: "",
        actions: inlines.map((inline, i) => ({
            id: `e${i + 1}`,
            inline: { name: "A", prompt: "p", sessionType: "claude", ...inline },
        })),
        createdAt: now,
        updatedAt: now,
    });
    const inlineModes = async () =>
        (await store.getFlows())[0].actions.map((entry) => entry.inline?.sessionMode);

    test("saveAction without the field keeps the stored mode", async () => {
        await store.saveAction({ ...action, sessionMode: "sdk" });
        const saved = await store.saveAction({ ...action, name: "Renamed" });
        expect(saved).toEqual({ ...action, name: "Renamed", sessionMode: "sdk" });
        expect(await store.getActions()).toEqual([saved]);
        expect((await store.saveAction({ ...action, sessionMode: "cli" })).sessionMode).toBe("cli");
    });

    test("saveAction to a shell removes the mode", async () => {
        await store.saveAction({ ...action, sessionMode: "sdk" });
        await store.saveAction({ ...action, sessionType: "shell" });
        expect((await store.getActions())[0]).not.toHaveProperty("sessionMode");
    });

    test("saveAction refuses an unknown mode", async () => {
        await expectRejects(
            store.saveAction({ ...action, sessionMode: "bogus" as unknown as "sdk" }),
            "session mode",
        );
        expect(await store.getActions()).toEqual([]);
    });

    test("saveFlow keeps each inline step's mode by entry id", async () => {
        await store.saveFlow(flowWith({ sessionMode: "sdk" }, {}, { sessionMode: "default" }));
        const older = flowWith({ name: "Renamed" }, {}, { sessionType: "shell" });
        older.actions.reverse();
        const saved = await store.saveFlow(older);
        expect(await inlineModes()).toEqual([undefined, undefined, "sdk"]);
        expect((await store.getFlows())[0]).toEqual(saved);
    });

    test("saveFlow refuses an inline step with an unknown mode", async () => {
        await expectRejects(
            store.saveFlow(flowWith({ sessionMode: "bogus" as unknown as "sdk" })),
            "session mode",
        );
    });
});
