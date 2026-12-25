import { afterEach, beforeEach, expect, it } from "bun:test";
import type { AgentChatInfo, AgentChatMessages, AgentMessageResult } from "@taskflow/shared";
import { ApiRouter } from "../../src/api/router";
import { registerAgentMessageRoutes } from "../../src/api/routes/agent-message-routes";
import { ConflictError, NotFoundError } from "../../src/services/errors";
import { parseUiOrigins } from "../../src/ws/auth";
import { isMobileHttpRouteAllowed } from "../../src/ws/mobile-policy";
import { Router } from "../../src/ws/router";
import { createServer } from "../../src/ws/server";

const LOCAL = "M".repeat(43);
const CHAT: AgentChatInfo = {
    id: "a",
    name: "Astra",
    agent: "codex",
    workspace: "Taskflow",
    state: "idle",
    canReceive: true,
};
const PAGE: AgentChatMessages = { messages: [], olderBefore: null };

let calls: unknown[][];
let result: AgentMessageResult;
let readError: Error | null;
let server: { port: number; stop(): void };

async function call(
    token: string,
    method: string,
    path: string,
    { body, session }: { body?: unknown; session?: string } = {},
) {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chats${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            ...(session && { "X-Taskflow-Session-Id": session }),
        },
        ...(body !== undefined && {
            body: typeof body === "string" ? body : JSON.stringify(body),
        }),
    });
    return { status: res.status, body: (await res.json()) as unknown };
}

beforeEach(async () => {
    calls = [];
    result = { outcome: "started", message: "Started." };
    readError = null;
    const apiRouter = new ApiRouter();
    registerAgentMessageRoutes({
        apiRouter,
        agentMessages: {
            list: async (...args) => {
                calls.push(["list", ...args]);
                return [CHAT];
            },
            read: async (...args) => {
                calls.push(["read", ...args]);
                if (readError) throw readError;
                return PAGE;
            },
            send: async (...args) => {
                calls.push(["send", ...args]);
                return result;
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
        { instanceId: "chats-test", backendUid: "uid" },
    ).start();
});

afterEach(() => server.stop());

it("lists, reads and sends for a terminal agent, which says who it is", async () => {
    expect(await call(LOCAL, "GET", "", { session: "term" })).toEqual({
        status: 200,
        body: { chats: [CHAT] },
    });
    expect(await call(LOCAL, "GET", "/a/messages")).toEqual({ status: 200, body: PAGE });
    await call(LOCAL, "GET", "/a/messages?limit=3&before=m%2F9");
    expect(
        await call(LOCAL, "POST", "/a/messages", { body: { text: 'say "hi"\n' }, session: "term" }),
    ).toEqual({ status: 200, body: { outcome: "started", message: "Started." } });
    expect(calls).toEqual([
        ["list", { sessionId: "term" }],
        ["read", "a", { before: undefined, limit: undefined }],
        ["read", "a", { before: "m/9", limit: 3 }],
        ["send", { sessionId: "term" }, "a", 'say "hi"\n'],
    ]);
});

it("knows a chat by its token, whatever session it names", async () => {
    await call("agent", "GET", "", { session: "other" });
    await call("agent", "POST", "/a/messages", { body: { text: "hi" }, session: "other" });
    expect(calls).toEqual([
        ["list", { sessionId: "s1" }],
        ["send", { sessionId: "s1" }, "a", "hi"],
    ]);
});

it("passes on that nobody said who calls", async () => {
    await call(LOCAL, "GET", "");
    expect(calls).toEqual([["list", { sessionId: null }]]);
});

it("refuses a phone", async () => {
    for (const [method, path] of [
        ["GET", ""],
        ["GET", "/a/messages"],
        ["POST", "/a/messages"],
    ]) {
        const body = method === "POST" ? { text: "hi" } : undefined;
        expect((await call("phone", method, path, { body })).status).toBe(403);
        expect(isMobileHttpRouteAllowed(method, `/api/chats${path}`, "mobile")).toBe(false);
    }
    expect(calls).toEqual([]);
});

it("answers 409 with the reason when the message didn't arrive", async () => {
    result = { outcome: "closed", message: "The chat is closed." };
    expect(await call(LOCAL, "POST", "/a/messages", { body: { text: "hi" } })).toEqual({
        status: 409,
        body: { error: "The chat is closed.", outcome: "closed" },
    });
    result = { outcome: "queued-paused", message: "Paused." };
    expect((await call(LOCAL, "POST", "/a/messages", { body: { text: "hi" } })).status).toBe(200);
});

it("says why a chat can't be read", async () => {
    readError = new NotFoundError("There is no open chat with this ID.");
    expect(await call(LOCAL, "GET", "/x/messages")).toEqual({
        status: 404,
        body: { error: "There is no open chat with this ID." },
    });
    readError = new ConflictError("This session isn't a chat.");
    expect((await call(LOCAL, "GET", "/x/messages")).status).toBe(409);
});

it("refuses a malformed request", async () => {
    for (const body of ["{", "null", {}, { text: 1 }]) {
        expect((await call(LOCAL, "POST", "/a/messages", { body })).status).toBe(400);
    }
    for (const limit of ["0", "x", "1.5", "-1"]) {
        expect((await call(LOCAL, "GET", `/a/messages?limit=${limit}`)).status).toBe(400);
    }
    expect(calls).toEqual([]);
});
