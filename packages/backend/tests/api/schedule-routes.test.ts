import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import type { Schedule, WsEvent } from "@taskflow/shared";
import { ApiRouter } from "../../src/api/router";
import { registerScheduleRoutes } from "../../src/api/routes/schedule-routes";
import { FlowStore } from "../../src/services/flow-store";
import { ScheduleStore } from "../../src/services/schedule-store";
import { SchedulerService } from "../../src/services/scheduler-service";

let dir: string;
let store: ScheduleStore;
let service: SchedulerService;
let router: ApiRouter;
let events: WsEvent[];
const now = Date.parse("2026-10-30T10:00:00.000Z");
const due = "2026-10-30T10:17:00.000Z";

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "schedule-routes-"));
    store = new ScheduleStore(join(dir, "schedules.json"));
    events = [];
    service = new SchedulerService({
        scheduleStore: store,
        now: () => now,
        schedule: () => () => {},
        spawnSession: async () => {
            throw new Error("Unexpected spawn");
        },
        closeSession: async () => {},
        broadcast: (event) => {
            events.push(event);
        },
        isOnline: () => true,
    });
    const flowStore = new FlowStore(join(dir, "flows"), join(dir, "runs"));
    await flowStore.init();
    router = new ApiRouter();
    registerScheduleRoutes({
        apiRouter: router,
        flowStore,
        scheduleStore: store,
        schedulerService: service,
        generateScheduleName: async () => "Job",
    });
    await store.save({
        id: "s1",
        projectId: "p1",
        name: "Job",
        prompt: "Work",
        expression: "rate(1 hour)",
        expressionType: "rate",
        enabled: true,
        timeout: 30,
        nextRunAt: due,
        lastRunAt: null,
        lastError: null,
        runningSessionId: null,
        createdAt: due,
        updatedAt: due,
    });
    await service.init();
    events.length = 0;
});
afterEach(async () => {
    service.shutdown();
    await rm(dir, { recursive: true, force: true });
});
async function patch(body: Record<string, unknown>): Promise<Response> {
    const response = await router.handle(
        new Request("http://localhost/api/schedules/s1", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        }),
    );
    if (!response) throw new Error("Missing route");
    return response;
}
async function updated(body: Record<string, unknown>): Promise<Schedule> {
    const response = await patch(body);
    expect(response.status).toBe(200);
    const result = (await response.json()) as Schedule;
    expect(await store.getById("s1")).toEqual(result);
    expect(events.at(-1)?.payload).toEqual(result);
    return result;
}
it("HTTP PATCH preserves nextRunAt for prompt and timeout edits", async () => {
    expect((await updated({ prompt: "New work", timeout: 60 })).nextRunAt).toBe(due);
});
it("HTTP PATCH repeating enabled true preserves nextRunAt", async () => {
    expect((await updated({ enabled: true })).nextRunAt).toBe(due);
});
it("HTTP POST returns the due time creation stored", async () => {
    const response = await router.handle(
        new Request("http://localhost/api/schedules", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                projectId: "p1",
                name: "Hourly",
                conditionScript: "test -s inbox",
                prompt: "Work",
                expression: "rate(1 hour)",
                expressionType: "rate",
            }),
        }),
    );
    if (!response) throw new Error("Missing route");
    expect(response.status).toBe(201);
    const created = (await response.json()) as Schedule;
    expect(created.conditionScript).toBe("test -s inbox");
    expect(created.nextRunAt).toBe("2026-10-30T11:00:00.000Z");
    expect(await store.getById(created.id)).toEqual(created);
});
it("HTTP PATCH changing timing returns the newly stored due time", async () => {
    expect((await updated({ expression: "rate(2 hours)" })).nextRunAt).toBe(
        "2026-10-30T12:00:00.000Z",
    );
});
it("HTTP and WS type-only edits validate the merged expression", async () => {
    const before = await store.getById("s1");
    const response = await patch({ expressionType: "cron" });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await store.getById("s1")).toEqual(before);
    expect(events).toEqual([]);
});

it("HTTP persists, updates and clears a condition without moving the due time", async () => {
    expect((await updated({ conditionScript: "test -s inbox" })).conditionScript).toBe(
        "test -s inbox",
    );
    expect((await updated({ name: "Renamed" })).conditionScript).toBe("test -s inbox");
    expect((await updated({ conditionScript: "" })).conditionScript).toBeUndefined();
    expect((await updated({ conditionScript: null })).nextRunAt).toBe(due);
    expect((await patch({ conditionScript: false })).status).toBe(400);
});

it("HTTP PATCH updates projectId without moving the due time and rejects invalid values", async () => {
    const moved = await updated({ projectId: "p2" });
    expect(moved.projectId).toBe("p2");
    expect(moved.nextRunAt).toBe(due);
    expect((await patch({ projectId: "" })).status).toBe(400);
    expect((await patch({ projectId: "   " })).status).toBe(400);
    expect((await patch({ projectId: null })).status).toBe(400);
    expect((await store.getById("s1"))?.projectId).toBe("p2");
});

it("HTTP stores a schedule's session mode and refuses an unknown one", async () => {
    expect((await updated({ sessionMode: "sdk" })).sessionMode).toBe("sdk");
    expect((await updated({ name: "Renamed" })).sessionMode).toBe("sdk");
    expect((await patch({ sessionMode: "bogus" })).status).toBe(400);
    expect((await store.getById("s1"))?.sessionMode).toBe("sdk");
    expect((await updated({ sessionMode: null })).sessionMode).toBeUndefined();

    // A client that predates modes turns it into a shell, and later back.
    await updated({ sessionMode: "sdk" });
    expect((await updated({ agentType: "shell" })).sessionMode).toBeUndefined();
    expect((await updated({ agentType: "claude" })).sessionMode).toBeUndefined();
});
it("HTTP POST stores the session mode it is given, or none", async () => {
    const create = async (extra: Record<string, unknown>) => {
        const response = await router.handle(
            new Request("http://localhost/api/schedules", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    projectId: "p1",
                    name: "Hourly",
                    prompt: "Work",
                    expression: "rate(1 hour)",
                    expressionType: "rate",
                    ...extra,
                }),
            }),
        );
        if (!response) throw new Error("Missing route");
        return response;
    };
    const mode = async (extra: Record<string, unknown>) =>
        ((await (await create(extra)).json()) as Schedule).sessionMode;
    expect(await mode({ sessionMode: "default" })).toBe("default");
    expect(await mode({})).toBeUndefined();
    expect(await mode({ agentType: "shell", sessionMode: "sdk" })).toBeUndefined();
    expect((await create({ sessionMode: "bogus" })).status).toBe(400);
});

it("an update names the reason when this instance doesn't own the schedules", async () => {
    service.assertEnabled = () => {
        throw new Error("Schedules are owned by the production Taskflow instance");
    };
    const response = await patch({ name: "New" });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("owned by the production");
});
