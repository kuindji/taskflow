import { afterEach, beforeEach, expect, it } from "bun:test";
import type { RestartWaitStatus } from "@taskflow/shared";
import { ApiRouter } from "../../src/api/router";
import { registerRestartRoutes } from "../../src/api/routes/restart-routes";
import { errorResponse } from "../../src/api/routes/response-helpers";
import {
    DataDirChangingError,
    DataDirGate,
    isUngatedApiPath,
} from "../../src/services/data-dir-gate";
import type { RestartCommitResult } from "../../src/services/restart-coordinator";
import { Router } from "../../src/ws/router";
import { createServer } from "../../src/ws/server";
import { parseUiOrigins } from "../../src/ws/auth";

const LOCAL = "M".repeat(43);
const status: RestartWaitStatus = {
    waiting: true,
    totalChats: 1,
    blockers: [],
    terminals: 0,
    devServers: 0,
};

let gate: DataDirGate;
let calls: unknown[];
let commitResult: RestartCommitResult;
let beginError: Error | null;
let server: { port: number; stop(): void };

async function call(token: string, method: string, body?: unknown) {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/system/restart`, {
        method,
        headers: { Authorization: `Bearer ${token}` },
        ...(body !== undefined && {
            body: typeof body === "string" ? body : JSON.stringify(body),
        }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
}

beforeEach(async () => {
    gate = new DataDirGate();
    calls = [];
    commitResult = { outcome: "committed" };
    beginError = null;
    const apiRouter = new ApiRouter();
    apiRouter.setGuard((path, run) =>
        isUngatedApiPath(path)
            ? run()
            : gate.run(run).catch(() => errorResponse("The gate is closed", 503)),
    );
    registerRestartRoutes({
        apiRouter,
        restartCoordinator: {
            status: async () => status,
            begin: async (waitId) => {
                calls.push(["begin", waitId]);
                if (beginError) throw beginError;
                return status;
            },
            cancel: async (waitId) => {
                calls.push(["cancel", waitId]);
                return { outcome: "cancelled" };
            },
            commit: async (waitId, options) => {
                calls.push(["commit", waitId, options]);
                return commitResult;
            },
        },
    });
    server = await createServer(
        new Router(),
        0,
        apiRouter,
        undefined,
        {
            token: LOCAL,
            allowedOrigins: parseUiOrigins(undefined),
            verifyAgentToken: (token) =>
                token === "agent" ? { sessionId: "s1", owner: { projectId: "p1" } } : null,
            verifyMobileToken: (token) => (token === "phone" ? { mobileSessionId: "m1" } : null),
            devMobileLoopbackEnabled: true,
        },
        { instanceId: "restart-test", backendUid: "uid" },
    ).start();
});

afterEach(() => server.stop());

it("answers the local app, also while the gate is closed", async () => {
    await gate.close(1_000);
    expect(await call(LOCAL, "GET")).toEqual({ status: 200, body: status });
    expect(await call(LOCAL, "POST", { action: "wait", waitId: "w1" })).toEqual({
        status: 200,
        body: status,
    });
    expect(await call(LOCAL, "POST", { action: "cancel", waitId: "w1" })).toEqual({
        status: 200,
        body: { outcome: "cancelled" },
    });
    await call(LOCAL, "POST", { action: "commit", waitId: "w1" });
    await call(LOCAL, "POST", { action: "commit", waitId: "w1", force: true, withoutList: true });
    expect(calls).toEqual([
        ["begin", "w1"],
        ["cancel", "w1"],
        ["commit", "w1", { force: false, withoutList: false }],
        ["commit", "w1", { force: true, withoutList: true }],
    ]);
});

it("gives each outcome of a commit its own status", async () => {
    const results: [RestartCommitResult, number][] = [
        [{ outcome: "committed" }, 200],
        [{ outcome: "not-ready", status }, 409],
        [{ outcome: "save-failed", message: "disk full" }, 500],
    ];
    for (const [result, code] of results) {
        commitResult = result;
        expect(await call(LOCAL, "POST", { action: "commit", waitId: "w1" })).toEqual({
            status: code,
            body: result,
        });
    }
});

it("refuses anything else", async () => {
    for (const body of [
        "{",
        "null",
        {},
        { action: "stop", waitId: "w1" },
        { action: "wait" },
        { action: "wait", waitId: "" },
        { action: "commit", waitId: "w1", force: "yes" },
        { action: "commit", waitId: "w1", withoutList: 1 },
    ]) {
        expect((await call(LOCAL, "POST", body)).status).toBe(400);
    }
    expect(calls).toEqual([]);
});

it("says so when a wait can't begin because the data folder is moving", async () => {
    beginError = new DataDirChangingError();
    expect(await call(LOCAL, "POST", { action: "wait", waitId: "w1" })).toEqual({
        status: 503,
        body: { error: beginError.message },
    });
});

it("is not for phones or SDK chats", async () => {
    for (const token of ["phone", "agent"]) {
        expect((await call(token, "GET")).status).toBe(403);
        const force = { action: "commit", waitId: "w1", force: true };
        expect((await call(token, "POST", force)).status).toBe(403);
    }
    expect(calls).toEqual([]);
});
