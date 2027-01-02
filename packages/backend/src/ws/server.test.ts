import { describe, test, expect, afterEach, beforeEach } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync } from "fs";
import { rm, writeFile } from "fs/promises";
import { connect as connectTcp } from "net";
import { tmpdir } from "os";
import { join } from "path";
import { MSG } from "@taskflow/shared";
import { Router } from "./router";
import { createSdkUnicast, createServer } from "./server";
import { ApiRouter } from "../api/router";
import { cdpKey, parseUiOrigins, type AuthContext } from "./auth";
import type { CdpGateway } from "../services/cdp/cdp-gateway";
import { registerMediaRoutes } from "../api/routes/media-routes";
import { createMediaAccess, type MediaAccess } from "../services/media/media-access";
import { createMediaStore } from "../services/media/media-store";
import { createPayloadSigner } from "../services/media/payload-signer";
import { createAttachmentStore, type AttachmentStore } from "../services/media/attachments";
import { KeyedQueue } from "../services/keyed-queue";

// DOM typings omit Bun's supported custom-header constructor.
const BunWebSocket = WebSocket as typeof WebSocket & {
    new (url: string, options?: string | string[] | Bun.WebSocketOptions): WebSocket;
};

const T = "A".repeat(43);
const IDENTITY = { instanceId: "main", backendUid: "uid123" };
function testAuth(): AuthContext {
    return {
        token: T,
        allowedOrigins: parseUiOrigins(undefined),
    };
}

let stop: (() => void) | null = null;
const originalHost = process.env.TASKFLOW_HOST;

afterEach(() => {
    stop?.();
    stop = null;
    if (originalHost === undefined) delete process.env.TASKFLOW_HOST;
    else process.env.TASKFLOW_HOST = originalHost;
});

async function startTestServer(auth = testAuth()): Promise<{
    port: number;
    clientCount: () => number;
}> {
    const router = new Router();
    router.register("ping", () => Promise.resolve({ ok: true }));
    const server = createServer(router, 0, undefined, undefined, auth, IDENTITY);
    const started = await server.start();
    stop = started.stop;
    return { port: started.port, clientCount: server.clientCount };
}

function connect(
    port: number,
    options: string | string[] | { headers: Record<string, string> } = {
        headers: { Authorization: `Bearer ${T}` },
    },
    host = "127.0.0.1",
    path = "/",
): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const ws = new BunWebSocket(`ws://${host}:${port}${path}`, options);
        ws.onopen = () => {
            resolve(ws);
        };
        ws.onerror = () => {
            reject(new Error("connect failed"));
        };
    });
}

describe("createServer", () => {
    test("accepts connections on loopback", async () => {
        const { port } = await startTestServer();
        const ws = await connect(port);
        expect(ws.readyState).toBe(WebSocket.OPEN);
        ws.close();
    });

    test("broadcasts the connected client count as clients join and leave", async () => {
        const { port } = await startTestServer();
        const first = await connect(port);

        // `first` was counted on its own `open`, so that broadcast is already in flight.
        // Draining it here keeps the assertions below about the join and the leave only.
        const counts: number[] = [];
        first.onmessage = (event: MessageEvent) => {
            const parsed = JSON.parse(String(event.data)) as {
                type?: string;
                payload?: { count?: number };
            };
            if (parsed.type === MSG.SYSTEM_CLIENTS && typeof parsed.payload?.count === "number") {
                counts.push(parsed.payload.count);
            }
        };

        await Bun.sleep(50);
        counts.length = 0;

        const second = await connect(port);
        await Bun.sleep(50);
        expect(counts).toEqual([2]);

        counts.length = 0;
        second.close();
        await Bun.sleep(50);
        expect(counts).toEqual([1]);
        first.close();
    });

    test("reports the live client count to anything that asks", async () => {
        // A client cannot hear the broadcast announcing its own arrival — that
        // frame reaches it in the same turn as the socket open, before it has
        // subscribed to anything — so the count has to be readable on demand.
        const { port, clientCount } = await startTestServer();
        expect(clientCount()).toBe(0);

        const first = await connect(port);
        await Bun.sleep(50);
        expect(clientCount()).toBe(1);

        const second = await connect(port);
        await Bun.sleep(50);
        expect(clientCount()).toBe(2);

        second.close();
        await Bun.sleep(50);
        expect(clientCount()).toBe(1);
        first.close();
    });

    test("releases what a request acquired after its socket had already closed", async () => {
        // A FILE_WATCH still validating its path when the client drops registers the
        // watch after `close` has fired; without a second disconnect it runs forever.
        const router = new Router();
        const held = new Set<string>();
        let openGate: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            openGate = resolve;
        });
        let received: () => void = () => {};
        const requestArrived = new Promise<void>((resolve) => {
            received = resolve;
        });
        router.register("acquire", async (_payload, ctx) => {
            received();
            await gate;
            held.add(ctx.clientId);
            return { ok: true };
        });
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);
        server.onDisconnect((clientId) => held.delete(clientId));
        const started = await server.start();
        stop = started.stop;

        const ws = await connect(started.port);
        ws.send(JSON.stringify({ type: "acquire", payload: {}, correlationId: "1" }));
        await requestArrived;
        ws.close();
        await Bun.sleep(50);

        openGate();
        await Bun.sleep(50);
        expect(held.size).toBe(0);
    });

    test("a client that reads slowly still gets every reply and event", async () => {
        const router = new Router();
        const big = "x".repeat(5 * 1024 * 1024);
        router.register("big", () => Promise.resolve(big));
        router.register("small", () => Promise.resolve("ok"));
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;

        const ws = await connect(started.port);
        const replies: string[] = [];
        let events = 0;
        const done = new Promise<void>((resolve) => {
            ws.onmessage = (message) => {
                const parsed = JSON.parse(String(message.data)) as {
                    correlationId?: string;
                    type: string;
                };
                if (parsed.correlationId) replies.push(parsed.correlationId);
                else if (parsed.type === MSG.TASK_UPDATED) events++;
                if (replies.length === 4 && events === 1) resolve();
            };
        });
        for (const [index, type] of ["big", "big", "small", "big"].entries()) {
            ws.send(JSON.stringify({ type, payload: {}, correlationId: String(index) }));
        }
        // Runs once the replies are queued on the socket.
        router.register("event", () => {
            server.broadcast({ type: MSG.TASK_UPDATED, payload: {} });
            return Promise.resolve(null);
        });
        ws.send(JSON.stringify({ type: "event", payload: {} }));
        await Promise.race([done, Bun.sleep(3000)]);
        expect(replies.sort()).toEqual(["0", "1", "2", "3"]);
        expect(events).toBe(1);
        ws.close();
    });

    test("compresses for a phone, reusing what the connection already sent, and for nobody else", async () => {
        const mobileToken = "m".repeat(43);
        const router = new Router();
        const server = createServer(
            router,
            0,
            undefined,
            undefined,
            {
                ...testAuth(),
                devMobileLoopbackEnabled: true,
                verifyMobileToken: (token) =>
                    token === mobileToken ? { mobileSessionId: "phone" } : null,
            },
            IDENTITY,
            { shouldBroadcastToMobile: () => true },
        );
        const started = await server.start();
        stop = started.stop;

        /** Opens a socket that offers compression and counts the bytes it is sent. */
        const open = (token: string) =>
            new Promise<{ extensions: string; bytes: () => number; close: () => void }>(
                (resolve, reject) => {
                    let received = 0;
                    let head = "";
                    const socket = connectTcp(started.port, "127.0.0.1", () => {
                        socket.write(
                            [
                                "GET / HTTP/1.1",
                                `Host: 127.0.0.1:${started.port}`,
                                "Upgrade: websocket",
                                "Connection: Upgrade",
                                "Sec-WebSocket-Version: 13",
                                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
                                "Sec-WebSocket-Extensions: permessage-deflate",
                                `Authorization: Bearer ${token}`,
                                "",
                                "",
                            ].join("\r\n"),
                        );
                    });
                    socket.on("error", reject);
                    socket.on("data", (data) => {
                        received += data.length;
                        if (head.includes("\r\n\r\n")) return;
                        head += data.toString("latin1");
                        if (!head.includes("\r\n\r\n")) return;
                        resolve({
                            extensions: /sec-websocket-extensions: (.*)/i.exec(head)?.[1] ?? "",
                            bytes: () => received,
                            close: () => socket.destroy(),
                        });
                    });
                },
            );
        const phone = await open(mobileToken);
        const local = await open(T);
        await Bun.sleep(50);
        const before = { phone: phone.bytes(), local: local.bytes() };

        let sent = 0;
        for (let sequence = 0; sequence < 200; sequence += 1) {
            const event = {
                type: MSG.SDK_SESSION_EVENT,
                payload: { sessionId: "2f1c6a0e-3d5b-4f6e-9a7d-1b2c3d4e5f60", sequence },
            };
            sent += JSON.stringify(event).length;
            server.broadcast(event);
        }
        await Bun.sleep(100);

        expect(phone.extensions).toContain("permessage-deflate");
        expect(local.bytes() - before.local).toBeGreaterThanOrEqual(sent);
        expect(phone.bytes() - before.phone).toBeLessThan(sent / 5);
        phone.close();
        local.close();
    });

    test("refuses to start on a host that is not loopback", async () => {
        // TASKFLOW_HOST is an escape hatch for `localhost` resolving to `::1` only.
        // It must not double as a way to publish the unauthenticated backend, so a
        // wildcard or LAN address has to fail the bind rather than open the socket.
        process.env.TASKFLOW_HOST = "0.0.0.0";
        const router = new Router();
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);

        let message: string | null = null;
        try {
            // Assigned so afterEach can close the socket if the bind is ever allowed.
            stop = (await server.start()).stop;
        } catch (err) {
            message = err instanceof Error ? err.message : String(err);
        }

        expect(message).toMatch(/loopback/);
    });

    test("returns an error frame for non-object JSON frames without crashing", async () => {
        const { port } = await startTestServer();
        const ws = await connect(port);
        const received: unknown[] = [];
        ws.onmessage = (event: MessageEvent) => {
            const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
            if (parsed.type !== MSG.SYSTEM_CLIENTS) received.push(parsed);
        };
        await Bun.sleep(30);

        ws.send("null");
        ws.send("123");
        ws.send("[]");
        ws.send(JSON.stringify({ type: "ping", payload: {}, correlationId: "ok-1" }));
        await Bun.sleep(50);

        expect(received).toEqual([
            { error: "Invalid request frame" },
            { error: "Invalid request frame" },
            { error: "Invalid request frame" },
            { correlationId: "ok-1", type: "ping", payload: { ok: true } },
        ]);
        ws.close();
    });
});

async function rejectedSocket(
    port: number,
    protocols?: string[],
    sendOnOpen = false,
    path = "/",
): Promise<{ ws: WebSocket; closed: CloseEvent }> {
    const ws = new BunWebSocket(`ws://127.0.0.1:${port}${path}`, protocols);
    const closed = await new Promise<CloseEvent>((resolve, reject) => {
        const timer = setTimeout(() => {
            ws.close();
            reject(new Error("socket was not rejected"));
        }, 1000);
        ws.onclose = (event) => {
            clearTimeout(timer);
            resolve(event);
        };
        ws.onerror = () => {
            clearTimeout(timer);
            reject(new Error("upgrade failed"));
        };
        ws.onopen = () => {
            if (sendOnOpen)
                ws.send(JSON.stringify({ type: "rejected", payload: {}, correlationId: "1" }));
        };
    });
    return { ws, closed };
}

describe("request authentication", () => {
    for (const protocols of [
        ["taskflow", `taskflow.auth.${T}`],
        [`taskflow.auth.${T}`, "taskflow"],
    ]) {
        test(`a client offering ${protocols[0]} first gets protocol taskflow`, async () => {
            const { port } = await startTestServer(testAuth());
            const ws = await connect(port, protocols);
            expect(ws.protocol).toBe("taskflow");
            ws.close();
        });
    }
    test("a Bearer header on the upgrade connects", async () => {
        const { port } = await startTestServer(testAuth());
        const ws = await connect(port, { headers: { Authorization: `Bearer ${T}` } });
        ws.close();
    });
    test("GET / names the instance and uid with no credential", async () => {
        const { port } = await startTestServer(testAuth());
        const res = await fetch(`http://127.0.0.1:${port}/`);
        expect(await res.text()).toBe("Taskflow backend main uid123");
    });
    test("an upgrade without a credential closes with 4401 unauthorized and never counts as a client", async () => {
        let connects = 0;
        let disconnects = 0;
        const server = createServer(new Router(), 0, undefined, undefined, testAuth(), IDENTITY);
        server.onConnect(() => connects++);
        server.onDisconnect(() => disconnects++);
        const started = await server.start();
        stop = started.stop;
        const { closed } = await rejectedSocket(started.port);
        expect(closed.code).toBe(4401);
        expect(closed.reason).toBe("unauthorized");
        expect(server.clientCount()).toBe(0);
        expect(connects).toBe(0);
        expect(disconnects).toBe(0);
    });
    test("a wrong token in the subprotocol closes with 4401, and the protocol answer is still taskflow", async () => {
        const { port, clientCount } = await startTestServer(testAuth());
        const { ws, closed } = await rejectedSocket(port, [
            "taskflow",
            `taskflow.auth.${"B".repeat(43)}`,
        ]);
        expect(ws.protocol).toBe("taskflow");
        expect(closed.code).toBe(4401);
        expect(closed.reason).toBe("unauthorized");
        expect(clientCount()).toBe(0);
    });
    test("an auth-only subprotocol offer is refused before the upgrade, so Bun never echoes its token", async () => {
        const { port, clientCount } = await startTestServer(testAuth());
        const res = await fetch(`http://127.0.0.1:${port}/`, {
            headers: {
                Connection: "Upgrade",
                Upgrade: "websocket",
                "Sec-WebSocket-Version": "13",
                "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
                "Sec-WebSocket-Protocol": `taskflow.auth.${T}`,
            },
        });
        expect(res.status).toBe(401);
        expect(res.headers.get("sec-websocket-protocol")).toBeNull();
        expect(clientCount()).toBe(0);
    });
    test("GET / with Upgrade: websocket, h2c and no credential never opens an app socket", async () => {
        const router = new Router();
        const calls: unknown[] = [];
        router.register("ping", async (payload) => {
            calls.push(payload);
            return {};
        });
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;
        const received = await new Promise<Buffer>((resolve) => {
            let bytes = Buffer.alloc(0);
            const socket = connectTcp(started.port, "127.0.0.1", () => {
                socket.write(
                    [
                        "GET / HTTP/1.1",
                        `Host: 127.0.0.1:${started.port}`,
                        "Connection: Upgrade",
                        "Upgrade: websocket, h2c",
                        "Sec-WebSocket-Version: 13",
                        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
                        "",
                        "",
                    ].join("\r\n"),
                );
                const frame = Buffer.from(JSON.stringify({ type: "ping", correlationId: "1" }));
                const mask = Buffer.from([1, 2, 3, 4]);
                socket.write(
                    Buffer.concat([
                        Buffer.from([0x81, 0x80 | frame.length]),
                        mask,
                        frame.map((byte, i) => byte ^ mask[i % 4]),
                    ]),
                );
            });
            socket.on("data", (chunk) => {
                bytes = Buffer.concat([bytes, chunk]);
            });
            setTimeout(() => {
                socket.destroy();
                resolve(bytes);
            }, 300);
        });
        const head = received.toString("latin1");
        if (head.startsWith("HTTP/1.1 101")) {
            const body = received.subarray(received.indexOf("\r\n\r\n") + 4);
            expect(body[0]).toBe(0x88);
            expect(body.readUInt16BE(2)).toBe(4401);
        } else expect(head).toStartWith("HTTP/1.1 401");
        expect(server.clientCount()).toBe(0);
        expect(calls).toEqual([]);
    });
    test("a message sent on a rejected socket reaches no router handler", async () => {
        const router = new Router();
        const calls: unknown[] = [];
        router.register("rejected", async (payload) => {
            calls.push(payload);
            return {};
        });
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;
        const { closed } = await rejectedSocket(started.port, undefined, true);
        expect(closed.code).toBe(4401);
        expect(calls).toEqual([]);
    });
    test("HTTP without a credential gets 401 Unauthorized", async () => {
        const { port } = await startTestServer(testAuth());
        const res = await fetch(`http://127.0.0.1:${port}/api/settings`);
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "Unauthorized" });
    });
    test("a foreign Origin gets 403 Forbidden and is not upgraded", async () => {
        const { port, clientCount } = await startTestServer(testAuth());
        const res = await fetch(`http://127.0.0.1:${port}/api/settings`, {
            headers: { Origin: "https://evil.example", Authorization: `Bearer ${T}` },
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "Forbidden" });
        const ws = new BunWebSocket(`ws://127.0.0.1:${port}`, {
            headers: { Origin: "https://evil.example", Authorization: `Bearer ${T}` },
        });
        let opened = false;
        ws.onopen = () => {
            opened = true;
            ws.close();
        };
        await new Promise<void>((resolve) => {
            ws.onerror = () => resolve();
            ws.onclose = () => resolve();
        });
        expect(opened).toBe(false);
        expect(clientCount()).toBe(0);
    });
    test("Host evil.example gets 403", async () => {
        const { port } = await startTestServer(testAuth());
        const res = await fetch(`http://127.0.0.1:${port}/api/settings`, {
            headers: { Host: "evil.example", Authorization: `Bearer ${T}` },
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "Forbidden" });
    });
    test("the token query is accepted on GET /api/file/raw", async () => {
        const apiRouter = new ApiRouter();
        apiRouter.register("GET", "/api/file/raw", async () => new Response("raw file"));
        const server = createServer(new Router(), 0, apiRouter, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;
        const res = await fetch(`http://127.0.0.1:${started.port}/api/file/raw?token=${T}`);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("raw file");
    });
});

const routeCases = [
    { group: "session", method: "POST", path: "/api/sessions" },
    { group: "session input", method: "POST", path: "/api/sessions/s1/input" },
    { group: "task worktree", method: "PATCH", path: "/api/tasks/t1/worktree" },
    { group: "archived tasks", method: "GET", path: "/api/tasks/archived" },
    { group: "project deletion", method: "DELETE", path: "/api/projects/p1" },
    { group: "projects", method: "GET", path: "/api/projects" },
    { group: "flow artifact", method: "POST", path: "/api/flow/artifact" },
    { group: "raw flow artifact", method: "GET", path: "/api/flow/artifact/o/f/t/raw" },
    { group: "schedule", method: "POST", path: "/api/schedules/x/trigger" },
    { group: "settings read", method: "GET", path: "/api/settings" },
    { group: "settings update", method: "PATCH", path: "/api/settings" },
    { group: "CLI help", method: "GET", path: "/api/cli-help" },
    { group: "tray state", method: "GET", path: "/api/tray-state" },
    { group: "notification", method: "GET", path: "/api/notifications" },
    { group: "system", method: "GET", path: "/api/system/info" },
    { group: "attribute", method: "GET", path: "/api/tasks/t1/attributes" },
    { group: "file", method: "GET", path: "/api/file/raw?path=/etc/hosts" },
    { group: "browser tabs", method: "POST", path: "/api/browser/tabs" },
    { group: "browser host", method: "PUT", path: "/api/browser/host" },
    { group: "browser host events", method: "POST", path: "/api/browser/host/events" },
    { group: "unkeyed CDP", method: "GET", path: "/cdp/tab1/json/version" },
    { group: "wrong CDP key", method: "GET", path: "/cdp/tab1/wrong-key/json/version" },
    {
        group: "another tab's CDP key",
        method: "GET",
        path: `/cdp/tab1/${cdpKey(T, "tab2")}/json/list`,
    },
    { group: "unknown", method: "GET", path: "/nothing-here" },
];

function hasHandler(path: string): boolean {
    return path !== "/cdp/tab1/json/version" && path !== "/nothing-here";
}

async function startRouteServer() {
    const calls: string[] = [];
    const openedTabs: string[] = [];
    const apiRouter = new ApiRouter();
    for (const row of routeCases) {
        if (!hasHandler(row.path)) continue;
        apiRouter.register(row.method, new URL(row.path, "http://localhost").pathname, async () => {
            calls.push(row.path);
            return Response.json({ handled: row.path });
        });
    }
    const gateway: CdpGateway = {
        open: (ws) => {
            openedTabs.push(ws.data.tabId);
        },
        close: () => {},
        message: () => {},
        versionJson: async () => ({}),
        listJson: async () => [],
    };
    const server = createServer(new Router(), 0, apiRouter, gateway, testAuth(), IDENTITY);
    const started = await server.start();
    stop = started.stop;
    return { port: started.port, calls, openedTabs, clientCount: server.clientCount };
}

describe("authentication across route groups", () => {
    for (const row of routeCases) {
        test(`every route group refuses a request with no credential: ${row.group}`, async () => {
            const { port, calls } = await startRouteServer();
            const response = await fetch(`http://127.0.0.1:${port}${row.path}`, {
                method: row.method,
            });
            expect(response.status).toBe(401);
            expect(await response.json()).toEqual({ error: "Unauthorized" });
            expect(calls).toEqual([]);
        });
        if (!hasHandler(row.path)) continue;
        test(`the same request with Authorization: Bearer <token> reaches its handler: ${row.group}`, async () => {
            const { port, calls } = await startRouteServer();
            const response = await fetch(`http://127.0.0.1:${port}${row.path}`, {
                method: row.method,
                headers: { Authorization: `Bearer ${T}` },
            });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ handled: row.path });
            expect(calls).toEqual([row.path]);
        });
    }

    test("with a Bearer token, the unkeyed CDP path gets 404 and an unknown path gets the identity fallback", async () => {
        const { port, calls } = await startRouteServer();
        const headers = { Authorization: `Bearer ${T}` };
        const cdp = await fetch(`http://127.0.0.1:${port}/cdp/tab1/json/version`, { headers });
        expect(cdp.status).toBe(404);
        await cdp.text();
        const unknown = await fetch(`http://127.0.0.1:${port}/nothing-here`, { headers });
        expect(unknown.status).toBe(200);
        expect(await unknown.text()).toBe("Taskflow backend main uid123");
        expect(calls).toEqual([]);
    });

    test("a text/plain cross-site POST with Origin https://evil.example gets 403 and its handler is not called", async () => {
        const { port, calls } = await startRouteServer();
        const response = await fetch(`http://127.0.0.1:${port}/api/flow/artifact`, {
            method: "POST",
            headers: { Origin: "https://evil.example", "Content-Type": "text/plain" },
            body: "{}",
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: "Forbidden" });
        expect(calls).toEqual([]);
    });

    test("the token query reaches the raw file handler but GET /api/settings gets 401", async () => {
        const { port, calls } = await startRouteServer();
        const raw = await fetch(`http://127.0.0.1:${port}/api/file/raw?token=${T}`);
        expect(raw.status).toBe(200);
        expect(await raw.json()).toEqual({ handled: "/api/file/raw?path=/etc/hosts" });
        const settings = await fetch(`http://127.0.0.1:${port}/api/settings?token=${T}`);
        expect(settings.status).toBe(401);
        expect(await settings.json()).toEqual({ error: "Unauthorized" });
        expect(calls).toEqual(["/api/file/raw?path=/etc/hosts"]);
    });

    test("an upgrade to /cdp/tab1/wrong-key/devtools/browser closes 4401 and never opens the gateway", async () => {
        const { port, openedTabs, clientCount } = await startRouteServer();
        const { closed } = await rejectedSocket(
            port,
            undefined,
            false,
            "/cdp/tab1/wrong-key/devtools/browser",
        );
        expect(closed.code).toBe(4401);
        expect(closed.reason).toBe("unauthorized");
        expect(openedTabs).toEqual([]);
        expect(clientCount()).toBe(0);
    });

    test("an upgrade with the tab's CDP key reaches the gateway", async () => {
        const { port, openedTabs, clientCount } = await startRouteServer();
        const ws = await connect(
            port,
            [],
            "127.0.0.1",
            `/cdp/tab1/${cdpKey(T, "tab1")}/devtools/browser`,
        );
        expect(openedTabs).toEqual(["tab1"]);
        expect(clientCount()).toBe(0);
        ws.close();
    });

    test("notifies every registered onDisconnect listener without overwriting earlier ones", async () => {
        const router = new Router();
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);
        const disconnectedA: string[] = [];
        const disconnectedB: string[] = [];
        server.onDisconnect((clientId) => disconnectedA.push(clientId));
        server.onDisconnect((clientId) => disconnectedB.push(clientId));
        const started = await server.start();
        stop = started.stop;

        const ws = await connect(started.port);
        await Bun.sleep(20);
        ws.close();
        await Bun.sleep(50);

        expect(disconnectedA).toHaveLength(1);
        expect(disconnectedB).toEqual(disconnectedA);
    });

    test("sendToClient delivers events only to the targeted clientId", async () => {
        const router = new Router();
        const clientIds: string[] = [];
        router.register("whoami", async (_payload, ctx) => {
            clientIds.push(ctx.clientId);
            return { clientId: ctx.clientId };
        });
        const server = createServer(router, 0, undefined, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;

        const wsA = await connect(started.port);
        const wsB = await connect(started.port);
        const receivedA: string[] = [];
        const receivedB: string[] = [];
        wsA.onmessage = (event: MessageEvent) => receivedA.push(String(event.data));
        wsB.onmessage = (event: MessageEvent) => receivedB.push(String(event.data));

        wsA.send(JSON.stringify({ correlationId: "a", type: "whoami", payload: {} }));
        wsB.send(JSON.stringify({ correlationId: "b", type: "whoami", payload: {} }));
        await Bun.sleep(50);

        expect(clientIds).toHaveLength(2);
        const targetId = clientIds[0];
        receivedA.length = 0;
        receivedB.length = 0;

        const delivered = server.sendToClient(
            targetId,
            { type: MSG.SDK_SESSION_EVENT, payload: { sessionId: "sdk-1", sequence: 1 } },
            { sdkSessionId: "sdk-1" },
        );
        expect(delivered).toBe(true);
        expect(
            server.sendToClient("unknown-client", {
                type: MSG.SDK_SESSION_EVENT,
                payload: { sessionId: "sdk-1", sequence: 2 },
            }),
        ).toBe(false);

        await Bun.sleep(50);
        expect(receivedA).toHaveLength(1);
        expect(JSON.parse(receivedA[0])).toEqual({
            type: MSG.SDK_SESSION_EVENT,
            payload: { sessionId: "sdk-1", sequence: 1 },
        });
        expect(receivedB).toHaveLength(0);

        wsA.close();
        wsB.close();
    });

    test("createSdkUnicast records backpressure drops and emits SDK_SESSION_RESYNC on drain", () => {
        const sent: string[] = [];
        let buffered = 2_000_000;
        let sendResult = 1;
        const fakeSocket = {
            getBufferedAmount: () => buffered,
            send(data: string) {
                sent.push(data);
                return sendResult;
            },
        };
        const sockets = new Map([["c1", fakeSocket]]);
        const unicast = createSdkUnicast((id) => sockets.get(id));

        // Dropped due to buffered amount exceeding threshold
        expect(
            unicast.sendToClient(
                "c1",
                { type: MSG.SDK_SESSION_EVENT, payload: { sessionId: "sdk-1", sequence: 1 } },
                { sdkSessionId: "sdk-1" },
            ),
        ).toBe(false);
        expect(
            unicast.sendToClient(
                "c1",
                { type: MSG.SDK_SESSION_EVENT, payload: { sessionId: "sdk-2", sequence: 1 } },
                { sdkSessionId: "sdk-2" },
            ),
        ).toBe(false);
        expect(sent).toEqual([]);

        // Drain emits one deduplicated SDK_SESSION_RESYNC
        buffered = 0;
        unicast.drain(fakeSocket);
        expect(sent).toEqual([
            JSON.stringify({
                type: MSG.SDK_SESSION_RESYNC,
                payload: { sessionIds: ["sdk-1", "sdk-2"] },
            }),
        ]);

        // Second drain sends nothing once cleared
        unicast.drain(fakeSocket);
        expect(sent).toHaveLength(1);

        // send() returning 0 also marks dirty and retries on drain
        sendResult = 0;
        expect(
            unicast.sendToClient(
                "c1",
                { type: MSG.SDK_SESSION_EVENT, payload: { sessionId: "sdk-3", sequence: 1 } },
                { sdkSessionId: "sdk-3" },
            ),
        ).toBe(false);
        sendResult = 1;
        unicast.drain(fakeSocket);
        expect(sent.at(-1)).toBe(
            JSON.stringify({
                type: MSG.SDK_SESSION_RESYNC,
                payload: { sessionIds: ["sdk-3"] },
            }),
        );
    });

    test("sim stream upgrade requires auth, reaches sim gateway on valid path, and rejects malformed /sim/ paths with 404", async () => {
        const openedSimTabs: string[] = [];
        const srv = createServer(
            new Router(),
            0,
            new ApiRouter(),
            undefined,
            { token: T, allowedOrigins: new Set(["file://", "null"]) },
            { instanceId: "main", backendUid: "uid123" },
            {
                simStreamGateway: {
                    open(ws) {
                        openedSimTabs.push(ws.data.tabId);
                    },
                    message() {},
                    drain() {},
                    close() {},
                },
            },
        );
        const started = await srv.start();
        try {
            const { closed: unauth } = await rejectedSocket(
                started.port,
                undefined,
                false,
                "/sim/sim-1/stream",
            );
            expect(unauth.code).toBe(4401);
            expect(openedSimTabs).toEqual([]);

            const badPath = await fetch(`http://127.0.0.1:${started.port}/sim/bad-path`, {
                headers: { Authorization: `Bearer ${T}` },
            });
            expect(badPath.status).toBe(404);

            const ws = await connect(
                started.port,
                ["taskflow", `taskflow.auth.${T}`],
                "127.0.0.1",
                "/sim/sim-1/stream",
            );
            expect(openedSimTabs).toEqual(["sim-1"]);
            expect(srv.clientCount()).toBe(0);
            ws.close();
        } finally {
            started.stop();
        }
    });
});

describe("media route over the real server", () => {
    const MAGIC_DNS = "mac.tail1234.ts.net";
    const SID = "session-1";
    let dir: string;
    let fdsBefore: number;

    /** Sockets of earlier tests close a few turns late; wait until the count holds still. */
    async function settledFdCount(): Promise<number> {
        let count = readdirSync("/dev/fd").length;
        for (let steady = 0, i = 0; steady < 3 && i < 50; i++) {
            await Bun.sleep(10);
            const next = readdirSync("/dev/fd").length;
            steady = next === count ? steady + 1 : 0;
            count = next;
        }
        return count;
    }

    beforeEach(async () => {
        dir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-media-server-")));
        fdsBefore = await settledFdCount();
    });

    afterEach(async () => {
        stop?.();
        stop = null;
        expect(await settledFdCount()).toBe(fdsBefore);
        await rm(dir, { recursive: true, force: true });
    });

    function realAccess(): MediaAccess {
        return createMediaAccess({
            signer: createPayloadSigner("media-server-test-key"),
            store: createMediaStore(join(dir, "data"), "main"),
            now: () => Date.now(),
            forbiddenRoots: [join(dir, "data")],
            sessionContext: async (sessionId) => (sessionId === SID ? { cwd: dir } : null),
            mobileEligible: async () => false,
            mobilePairingActive: () => false,
            toolOutputImage: async () => null,
            attachment: async () => null,
        });
    }

    async function startMediaServer(
        mediaAccess: MediaAccess,
        tailnet: "active" | "provisional" | "off" = "off",
        attachments?: AttachmentStore,
    ): Promise<number> {
        const apiRouter = new ApiRouter();
        registerMediaRoutes({ apiRouter, mediaAccess, attachments });
        apiRouter.register("GET", "/api/settings", async () => Response.json({ ok: true }));
        const auth: AuthContext = {
            token: T,
            allowedOrigins: parseUiOrigins("http://localhost:5173"),
            tailscale: {
                getActiveAuthority: () =>
                    tailnet === "active"
                        ? {
                              authority: MAGIC_DNS,
                              origin: `https://${MAGIC_DNS}`,
                              magicDnsName: MAGIC_DNS,
                              servePort: 443,
                          }
                        : null,
                getProvisionalProbeAuthority: () =>
                    tailnet === "provisional"
                        ? { authority: MAGIC_DNS, magicDnsName: MAGIC_DNS, servePort: 443 }
                        : null,
            },
        };
        const server = createServer(new Router(), 0, apiRouter, undefined, auth, IDENTITY);
        const started = await server.start();
        stop = started.stop;
        return started.port;
    }

    async function mintFile(access: MediaAccess, body = "PNGBYTES"): Promise<string> {
        const path = join(dir, "shot.png");
        await writeFile(path, body);
        return (await access.mint({ kind: "local" }, SID, { kind: "file", path })).url;
    }

    function get(port: number, path: string, headers: Record<string, string> = {}, method = "GET") {
        return fetch(`http://127.0.0.1:${port}${path}`, { method, headers, keepalive: false });
    }

    test("a token-only GET works on loopback with Mobile Access off", async () => {
        const access = realAccess();
        const port = await startMediaServer(access);
        const response = await get(port, await mintFile(access));
        expect(response.status).toBe(200);
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(await response.text()).toBe("PNGBYTES");
    });

    test("a token-only GET works on the active Tailnet host", async () => {
        const access = realAccess();
        const port = await startMediaServer(access, "active");
        const response = await get(port, await mintFile(access), { Host: MAGIC_DNS });
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("PNGBYTES");
    });

    test("the provisional probe host refuses it", async () => {
        const access = realAccess();
        const port = await startMediaServer(access, "provisional");
        const response = await get(port, await mintFile(access), { Host: MAGIC_DNS });
        expect(response.status).toBe(403);
        await response.text();
    });

    test("an upgrade to /api/media/… is refused", async () => {
        const access = realAccess();
        const port = await startMediaServer(access);
        const { closed } = await rejectedSocket(port, undefined, false, await mintFile(access));
        expect(closed.code).toBe(4401);
    });

    test("Origin null, an allowed Vite origin and an arbitrary origin all get media on loopback; /api/settings still refuses the arbitrary one", async () => {
        const access = realAccess();
        const port = await startMediaServer(access);
        const url = await mintFile(access);
        for (const Origin of ["null", "http://localhost:5173", "https://evil.example"]) {
            const response = await get(port, url, { Origin });
            expect(response.status).toBe(200);
            expect(await response.text()).toBe("PNGBYTES");
        }
        const settings = await get(port, "/api/settings", {
            Origin: "https://evil.example",
            Authorization: `Bearer ${T}`,
        });
        expect(settings.status).toBe(403);
        await settings.text();
    });

    function realAttachments(): AttachmentStore {
        const queue = new KeyedQueue();
        return createAttachmentStore({
            signer: createPayloadSigner("media-server-test-key"),
            store: createMediaStore(join(dir, "data"), "main"),
            now: () => Date.now(),
            inSessionQueue: (sessionId, step) => queue.run(sessionId, step),
            uploadTarget: async (sessionId) => (sessionId === SID ? "gen-1" : null),
            liveGeneration: (sessionId) => (sessionId === SID ? "gen-1" : null),
            mobileEligible: async () => false,
            mobileEligibleSync: () => false,
            mobilePairingActive: () => false,
            freeDiskBytes: async () => Number.POSITIVE_INFINITY,
        });
    }

    test("a token-only upload POST answers 204 with CORS; a bad token answers 404", async () => {
        const attachments = realAttachments();
        const port = await startMediaServer(realAccess(), "off", attachments);
        const bytes = new Uint8Array(40);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const created = await attachments.createUpload({ kind: "local" }, SID, {
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: bytes.byteLength,
        });
        const post = (path: string) =>
            fetch(`http://127.0.0.1:${port}${path}`, {
                method: "POST",
                body: bytes,
                headers: { Origin: "null", "Content-Type": "image/png" },
                keepalive: false,
            });
        const ok = await post(created.url);
        expect(ok.status).toBe(204);
        expect(ok.headers.get("access-control-allow-origin")).toBe("*");
        expect(ok.headers.get("cache-control")).toBe("private, no-store");
        await ok.text();
        const replay = await post(created.url);
        expect(replay.status).toBe(409);
        await replay.text();
        const bad = await post("/api/media/upload/eyJ2IjoxfQ.c2ln");
        expect(bad.status).toBe(404);
        await bad.text();
    });

    test("an upload POST answers 404 when the backend has no attachment store", async () => {
        const port = await startMediaServer(realAccess());
        const response = await fetch(`http://127.0.0.1:${port}/api/media/upload/eyJ2IjoxfQ.c2ln`, {
            method: "POST",
            body: "x",
            keepalive: false,
        });
        expect(response.status).toBe(404);
        await response.text();
    });

    test("a non-matching media shape is refused by auth", async () => {
        const access = realAccess();
        const port = await startMediaServer(access);
        const url = await mintFile(access);
        for (const [path, method] of [
            [`${url}/extra`, "GET"],
            [url, "POST"],
            ["/api/media/x", "GET"],
        ]) {
            const response = await get(port, path, {}, method);
            expect(response.status).toBe(401);
            await response.text();
        }
    });

    test("media requests reach the API router as the media-token principal, even with a Bearer", async () => {
        const principals: string[] = [];
        const apiRouter = new ApiRouter();
        apiRouter.register("GET", "/api/media/:token/:name", async (_req, _params, ctx) => {
            principals.push(ctx?.principal ?? "none");
            return new Response("ok");
        });
        const server = createServer(new Router(), 0, apiRouter, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;
        const path = "/api/media/eyJ2IjoxfQ.c2ln/a.png";
        const variants: Record<string, string>[] = [{}, { Authorization: `Bearer ${T}` }];
        for (const headers of variants) {
            const response = await get(started.port, path, headers);
            expect(await response.text()).toBe("ok");
        }
        expect(principals).toEqual(["media-token", "media-token"]);
    });

    test("a media request with no API router answers 404", async () => {
        const server = createServer(new Router(), 0, undefined, undefined, testAuth(), IDENTITY);
        const started = await server.start();
        stop = started.stop;
        const response = await get(started.port, "/api/media/eyJ2IjoxfQ.c2ln/a.png");
        expect(response.status).toBe(404);
        await response.text();
    });

    test("a 33rd concurrent stream gets 503", async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((done) => {
            release = done;
        });
        let entered = 0;
        const paused: MediaAccess = {
            mint: () => Promise.reject(new Error("unused")),
            resolve: async () => {
                entered += 1;
                await gate;
                return null;
            },
        };
        const port = await startMediaServer(paused);
        const path = "/api/media/eyJ2IjoxfQ.c2ln/a.png";
        const held = Array.from({ length: 32 }, () => get(port, path));
        for (let i = 0; i < 100 && entered < 32; i++) await Bun.sleep(5);
        expect(entered).toBe(32);
        const extra = await get(port, path);
        expect(extra.status).toBe(503);
        await extra.text();
        release();
        for (const response of await Promise.all(held)) {
            expect(response.status).toBe(404);
            await response.text();
        }
        const after = await get(port, path);
        expect(after.status).toBe(404);
        await after.text();
    });

    test("an upload POST shares the stream limit: 503 while 32 streams are held, 204 after", async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((done) => {
            release = done;
        });
        let entered = 0;
        const paused: MediaAccess = {
            mint: () => Promise.reject(new Error("unused")),
            resolve: async () => {
                entered += 1;
                await gate;
                return null;
            },
        };
        const attachments = realAttachments();
        const port = await startMediaServer(paused, "off", attachments);
        const bytes = new Uint8Array(40);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const created = await attachments.createUpload({ kind: "local" }, SID, {
            name: "a.png",
            mimeType: "image/png",
            sizeBytes: bytes.byteLength,
        });
        const post = () =>
            fetch(`http://127.0.0.1:${port}${created.url}`, {
                method: "POST",
                body: bytes,
                keepalive: false,
            });
        const path = "/api/media/eyJ2IjoxfQ.c2ln/a.png";
        const held = Array.from({ length: 32 }, () => get(port, path));
        for (let i = 0; i < 100 && entered < 32; i++) await Bun.sleep(5);
        expect(entered).toBe(32);
        const refused = await post();
        expect(refused.status).toBe(503);
        await refused.text();
        release();
        for (const response of await Promise.all(held)) await response.text();
        const accepted = await post();
        expect(accepted.status).toBe(204);
        await accepted.text();
    });
});
