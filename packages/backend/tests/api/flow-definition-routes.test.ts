import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { ActionDefinition, AgentAvailability, FlowDefinition } from "@taskflow/shared";
import { ApiRouter, type ApiRequestContext } from "../../src/api/router";
import { registerFlowRoutes } from "../../src/api/routes/flow-routes";
import { FlowStore } from "../../src/services/flow-store";
import type { CreateSessionOpts } from "../../src/services/session-lifecycle";

const CREATED = "2026-10-01T00:00:00.000Z";

describe("flow and action definition routes", () => {
    let tempDir: string;
    let apiRouter: ApiRouter;
    let flowStore: FlowStore;
    let agents: AgentAvailability[];
    let launches: CreateSessionOpts[];

    const action: ActionDefinition = {
        id: "a1",
        name: "Plan",
        prompt: "Write a plan",
        sessionType: "claude",
        agentOptions: { type: "claude", model: "opus" },
        createdAt: CREATED,
        updatedAt: CREATED,
    };

    const flow: FlowDefinition = {
        id: "f1",
        name: "Ship",
        description: "Plan then build",
        actions: [
            { id: "e1", actionId: "a1" },
            {
                id: "e2",
                inline: { name: "Build {fast}", prompt: "Build & test", sessionType: "codex" },
            },
        ],
        inputs: [{ id: "i1", label: "Spec", type: "filepath" }],
        createdAt: CREATED,
        updatedAt: CREATED,
    };

    async function call(
        method: string,
        path: string,
        body?: unknown,
        ctx?: ApiRequestContext,
    ): Promise<Response> {
        const res = await apiRouter.handle(
            new Request(`http://localhost${path}`, {
                method,
                body: body === undefined ? undefined : JSON.stringify(body),
                headers: body === undefined ? undefined : { "Content-Type": "application/json" },
            }),
            ctx,
        );
        if (!res) throw new Error(`No route matched ${method} ${path}`);
        return res;
    }

    beforeEach(async () => {
        tempDir = await mkdtemp(join(tmpdir(), "taskflow-flow-definitions-"));
        flowStore = new FlowStore(join(tempDir, "flows"), join(tempDir, "flow-runs"));
        await flowStore.init();
        await flowStore.saveAction(action);
        await flowStore.saveFlow(flow);
        apiRouter = new ApiRouter();
        launches = [];
        agents = [{ type: "claude", available: false, path: "", version: "" }];
        registerFlowRoutes({
            apiRouter,
            taskStore: {} as never,
            flowStore,
            flowRunner: {} as never,
            scheduleStore: {} as never,
            broadcast: () => {},
            agents,
            sessionLifecycle: {
                createSession: (opts) => {
                    launches.push(opts);
                    return Promise.resolve("");
                },
            },
        });
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    it("runs an action whose agent was installed after startup", async () => {
        const run = () => call("POST", "/api/flow-actions/a1/run", { projectId: "p1" });
        expect((await run()).status).toBe(400);
        Object.assign(agents[0], { available: true, path: "agent", version: "1" });
        expect((await run()).status).toBe(201);
    });

    it("returns one flow or action by id, whole, and 404 for an unknown id", async () => {
        expect(await (await call("GET", "/api/flows/f1")).json()).toEqual(flow);
        expect(await (await call("GET", "/api/flow-actions/a1")).json()).toEqual(action);
        expect((await call("GET", "/api/flows/nope")).status).toBe(404);
        expect((await call("GET", "/api/flow-actions/nope")).status).toBe(404);
    });

    it("renames a flow and keeps its actions, inputs and createdAt", async () => {
        const res = await call("PATCH", "/api/flows/f1", { name: "Ship it", description: "" });
        expect(res.status).toBe(200);

        const [stored] = await flowStore.getFlows();
        expect(stored).toEqual({
            ...flow,
            name: "Ship it",
            description: "",
            updatedAt: stored.updatedAt,
        });
        expect(stored.updatedAt).not.toBe(CREATED);
        expect(await res.json()).toEqual(stored);
    });

    it("updates an action's prompt verbatim and keeps its agent options", async () => {
        const prompt = 'Build & test src/main.ts with "quotes" and {braces}';
        const res = await call("PATCH", "/api/flow-actions/a1", {
            prompt,
            sessionType: "codex",
            standalone: true,
        });
        expect(res.status).toBe(200);

        const [stored] = await flowStore.getActions();
        expect(stored).toEqual({
            ...action,
            prompt,
            sessionType: "codex",
            standalone: true,
            updatedAt: stored.updatedAt,
        });
        expect(stored.updatedAt).not.toBe(CREATED);
    });

    it("refuses unknown ids, empty and mistyped updates without writing", async () => {
        expect((await call("PATCH", "/api/flows/nope", { name: "x" })).status).toBe(404);
        expect((await call("PATCH", "/api/flow-actions/nope", { name: "x" })).status).toBe(404);
        expect((await call("PATCH", "/api/flows/f1", { actions: [] })).status).toBe(400);
        expect((await call("PATCH", "/api/flows/f1", { name: 3 })).status).toBe(400);
        expect((await call("PATCH", "/api/flow-actions/a1", { standalone: "yes" })).status).toBe(
            400,
        );
        expect(
            (await call("PATCH", "/api/flow-actions/a1", { sessionType: "gemini" })).status,
        ).toBe(400);

        expect(await flowStore.getFlows()).toEqual([flow]);
        expect(await flowStore.getActions()).toEqual([action]);
    });

    describe("session mode", () => {
        const storedMode = async () => (await flowStore.getActions())[0].sessionMode;

        it("stores a valid mode and refuses another one", async () => {
            const patch = (sessionMode: unknown) =>
                call("PATCH", "/api/flow-actions/a1", { sessionMode });
            expect((await patch("sdk")).status).toBe(200);
            expect(await storedMode()).toBe("sdk");
            expect((await patch("bogus")).status).toBe(400);
            expect(
                (await call("POST", "/api/flow-actions", { ...action, sessionMode: "bogus" }))
                    .status,
            ).toBe(400);
            expect(await storedMode()).toBe("sdk");
        });

        it("keeps the mode through a rename and drops it for a shell action", async () => {
            await flowStore.saveAction({ ...action, sessionMode: "sdk" });
            await call("PATCH", "/api/flow-actions/a1", { name: "Renamed" });
            expect(await storedMode()).toBe("sdk");
            await call("PATCH", "/api/flow-actions/a1", { sessionType: "shell" });
            expect(await storedMode()).toBeUndefined();
        });

        it("a create without a mode stores none", async () => {
            const res = await call("POST", "/api/flow-actions", { ...action, id: "a2" });
            expect(res.status).toBe(201);
            expect((await flowStore.getActions())[1].sessionMode).toBeUndefined();
        });

        it("answers a save by an older client with the mode it kept", async () => {
            await flowStore.saveAction({ ...action, sessionMode: "sdk" });
            const res = await call("POST", "/api/flow-actions", { ...action, name: "Renamed" });
            expect(await res.json()).toMatchObject({ name: "Renamed", sessionMode: "sdk" });
        });

        it("links a chat an SDK chat starts to that chat, so its phones can be revoked", async () => {
            Object.assign(agents[0], { available: true, path: "agent", version: "1" });
            const run = (ctx?: ApiRequestContext) =>
                call("POST", "/api/flow-actions/a1/run", { projectId: "p1" }, ctx);
            await run({ principal: "sdk-agent", sessionId: "parent", owner: { projectId: "p1" } });
            expect(launches.at(-1)?.startedBySessionId).toBe("parent");
            await run();
            expect(launches.at(-1)?.startedBySessionId).toBeUndefined();
        });

        it("runs an action in its saved mode", async () => {
            Object.assign(agents[0], { available: true, path: "agent", version: "1" });
            const run = async (sessionMode?: ActionDefinition["sessionMode"]) => {
                await flowStore.saveAction({ ...action, id: String(sessionMode), sessionMode });
                await call("POST", `/api/flow-actions/${String(sessionMode)}/run`, {
                    projectId: "p1",
                });
                const { mode, useDefaultSessionMode, cliFallback } = launches.at(-1)!;
                return { mode, useDefaultSessionMode, cliFallback };
            };
            expect(await run()).toMatchObject({ mode: "cli" });
            expect(await run("sdk")).toMatchObject({ mode: "sdk", cliFallback: true });
            expect(await run("default")).toMatchObject({
                mode: undefined,
                useDefaultSessionMode: true,
            });
        });
    });
});
