import { describe, expect, test } from "bun:test";
import { expectRejects } from "../../../../tests/expect-rejects";
import {
    createProcessStopper,
    type ProcessOps,
    type ProcessRow,
    type StopOutcome,
    type StopProcess,
} from "../../process-stopper";
import {
    DEFAULT_JSONRPC_MAX_LINE_BYTES,
    DEFAULT_JSONRPC_MAX_STDERR_BYTES,
    JsonRpcError,
    JsonRpcStdioClient,
    type JsonRpcChildProcess,
    type JsonRpcExitInfo,
    type JsonRpcServerRequest,
} from "../jsonrpc-stdio";

interface FakeProcessHarness {
    child: JsonRpcChildProcess;
    sentRaw: string[];
    sentFrames: () => Record<string, unknown>[];
    stdinEnded: () => boolean;
    killSignals: Array<number | NodeJS.Signals | undefined>;
    pushStdout: (data: string | Uint8Array) => void;
    closeStdout: () => void;
    pushStderr: (data: string | Uint8Array) => void;
    closeStderr: () => void;
    exit: (code: number) => void;
}

function createFakeProcess(pid = 0): FakeProcessHarness {
    const encoder = new TextEncoder();
    const sentRaw: string[] = [];
    const killSignals: Array<number | NodeJS.Signals | undefined> = [];
    let isStdinEnded = false;

    let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
    let stderrController!: ReadableStreamDefaultController<Uint8Array>;
    let stdoutClosed = false;
    let stderrClosed = false;

    const stdout = new ReadableStream<Uint8Array>({
        start(controller) {
            stdoutController = controller;
        },
        cancel() {
            stdoutClosed = true;
        },
    });
    const stderr = new ReadableStream<Uint8Array>({
        start(controller) {
            stderrController = controller;
        },
        cancel() {
            stderrClosed = true;
        },
    });

    let resolveExit!: (code: number) => void;
    const exited = new Promise<number>((resolve) => {
        resolveExit = resolve;
    });

    const child: JsonRpcChildProcess = {
        pid,
        stdout,
        stderr,
        exited,
        writeStdin(data) {
            sentRaw.push(typeof data === "string" ? data : new TextDecoder().decode(data));
        },
        endStdin() {
            isStdinEnded = true;
        },
        kill(signal) {
            killSignals.push(signal);
        },
    };

    return {
        child,
        sentRaw,
        sentFrames: () =>
            sentRaw
                .join("")
                .split("\n")
                .filter((line) => line.length > 0)
                .map((line) => JSON.parse(line) as Record<string, unknown>),
        stdinEnded: () => isStdinEnded,
        killSignals,
        pushStdout(data) {
            if (stdoutClosed) return;
            stdoutController.enqueue(typeof data === "string" ? encoder.encode(data) : data);
        },
        closeStdout() {
            if (stdoutClosed) return;
            stdoutClosed = true;
            stdoutController.close();
        },
        pushStderr(data) {
            if (stderrClosed) return;
            stderrController.enqueue(typeof data === "string" ? encoder.encode(data) : data);
        },
        closeStderr() {
            if (stderrClosed) return;
            stderrClosed = true;
            stderrController.close();
        },
        exit(code) {
            resolveExit(code);
        },
    };
}

describe("JsonRpcStdioClient", () => {
    test("exports 64 MiB default line cap and 8 KiB default stderr ring size", () => {
        expect(DEFAULT_JSONRPC_MAX_LINE_BYTES).toBe(64 * 1024 * 1024);
        expect(DEFAULT_JSONRPC_MAX_STDERR_BYTES).toBe(8 * 1024);
    });

    test("handles split multi-byte UTF-8 frames across chunks", async () => {
        const fake = createFakeProcess();
        const notifications: Array<{ method: string; params: unknown }> = [];
        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
            onNotification: (method, params) => notifications.push({ method, params }),
        });

        const text = "Привет 🚀 世界 — multi-byte UTF-8 payload";
        const frameBytes = new TextEncoder().encode(
            `${JSON.stringify({ method: "delta", params: { text } })}\n`,
        );

        // Slice in tiny 2-byte pieces so 2-, 3-, and 4-byte UTF-8 sequences split across chunks.
        for (let i = 0; i < frameBytes.byteLength; i += 2) {
            fake.pushStdout(frameBytes.subarray(i, Math.min(i + 2, frameBytes.byteLength)));
        }

        await Bun.sleep(20);
        expect(notifications).toEqual([{ method: "delta", params: { text } }]);

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("preserves U+2028 and U+2029 inside JSON strings without splitting lines", async () => {
        const fake = createFakeProcess();
        const notifications: Array<{ method: string; params: unknown }> = [];
        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
            onNotification: (method, params) => notifications.push({ method, params }),
        });

        const literalText = "line1\u2028line2\u2029line3";
        // Send raw UTF-8 U+2028 and U+2029 bytes inside the JSON string (not \u escapes).
        const rawLine = `{"method":"msg","params":{"text":"${literalText}"}}\r\n`;
        fake.pushStdout(rawLine);

        await Bun.sleep(20);
        expect(notifications).toEqual([{ method: "msg", params: { text: literalText } }]);

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("omits jsonrpc header when includeJsonRpcHeader is false and includes it when true, while accepting both incoming", async () => {
        const codexFake = createFakeProcess();
        const codexClient = new JsonRpcStdioClient({
            argv: ["codex"],
            includeJsonRpcHeader: false,
            spawn: () => codexFake.child,
        });

        const codexReq = codexClient.request<{ ok: boolean }>("initialize", { a: 1 });
        await Bun.sleep(10);
        expect(codexFake.sentFrames()).toEqual([{ id: 1, method: "initialize", params: { a: 1 } }]);
        // Incoming response WITH "jsonrpc": "2.0" must be accepted even when outgoing omits it.
        codexFake.pushStdout(
            `${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } })}\n`,
        );
        expect(await codexReq).toEqual({ ok: true });

        await codexClient.notify("initialized");
        expect(codexFake.sentFrames()[1]).toEqual({ method: "initialized" });
        expect("jsonrpc" in codexFake.sentFrames()[1]).toBe(false);

        codexFake.closeStdout();
        codexFake.closeStderr();
        codexFake.exit(0);
        await codexClient.close();

        const acpFake = createFakeProcess();
        const acpClient = new JsonRpcStdioClient({
            argv: ["acp"],
            includeJsonRpcHeader: true,
            spawn: () => acpFake.child,
        });

        const acpReq = acpClient.request<{ v: number }>("session/new", { cwd: "/tmp" });
        await Bun.sleep(10);
        expect(acpFake.sentFrames()).toEqual([
            { jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd: "/tmp" } },
        ]);
        // Incoming response WITHOUT "jsonrpc" must also be accepted.
        acpFake.pushStdout(`${JSON.stringify({ id: 1, result: { v: 2 } })}\n`);
        expect(await acpReq).toEqual({ v: 2 });

        await acpClient.notify("session/cancel", { sessionId: "s1" });
        expect(acpFake.sentFrames()[1]).toEqual({
            jsonrpc: "2.0",
            method: "session/cancel",
            params: { sessionId: "s1" },
        });

        acpFake.closeStdout();
        acpFake.closeStderr();
        acpFake.exit(0);
        await acpClient.close();
    });

    test("supports bidirectional server-to-client requests, JSON-RPC errors, and unhandled methods", async () => {
        const fake = createFakeProcess();
        const receivedRequests: JsonRpcServerRequest[] = [];
        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
            onServerRequest: async (req, responder) => {
                receivedRequests.push(req);
                if (req.method === "item/commandExecution/requestApproval") {
                    await responder.respond({ decision: "accept" });
                    // Second call must be a no-op.
                    await responder.respond({ decision: "decline" });
                    return;
                }
                throw new JsonRpcError(-32001, "Denied by policy", { reason: "blocked" });
            },
        });

        // Server-to-client request -> client replies with result.
        fake.pushStdout(
            `${JSON.stringify({
                id: "srv-1",
                method: "item/commandExecution/requestApproval",
                params: { itemId: "i1" },
            })}\n`,
        );
        // Server-to-client request that throws -> client replies with error.
        fake.pushStdout(
            `${JSON.stringify({
                id: 99,
                method: "unknown/approval",
                params: {},
            })}\n`,
        );

        await Bun.sleep(20);
        expect(receivedRequests.map((r) => r.id)).toEqual(["srv-1", 99]);
        expect(fake.sentFrames()).toEqual([
            { id: "srv-1", result: { decision: "accept" } },
            {
                id: 99,
                error: { code: -32001, message: "Denied by policy", data: { reason: "blocked" } },
            },
        ]);

        // Client->server request receiving JSON-RPC error rejects with JsonRpcError.
        const errReq = client.request("thread/resume", { threadId: "missing" });
        await Bun.sleep(10);
        fake.pushStdout(
            `${JSON.stringify({
                id: 1,
                error: { code: -32004, message: "Thread archived", data: { archived: true } },
            })}\n`,
        );
        let caughtErr: unknown;
        try {
            await errReq;
        } catch (err) {
            caughtErr = err;
        }
        expect(caughtErr).toMatchObject({
            name: "JsonRpcError",
            code: -32004,
            message: "Thread archived",
            data: { archived: true },
        });

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("rejects lines exceeding maxLineBytes (64 MiB default) and fails pending requests", async () => {
        const fake = createFakeProcess();
        const protocolErrors: Error[] = [];
        const exits: JsonRpcExitInfo[] = [];

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            maxLineBytes: 128,
            spawn: () => fake.child,
            onProtocolError: (err) => protocolErrors.push(err),
            onExit: (info) => exits.push(info),
        });

        const pending = client.request("turn/start", { threadId: "t1" });
        // Push an oversized chunk with NO newline yet -> must fail immediately without buffering forever.
        fake.pushStdout("x".repeat(200));

        await expectRejects(pending, "exceeded maximum length of 128 bytes");
        await Bun.sleep(20);
        expect(protocolErrors.length).toBeGreaterThanOrEqual(1);
        expect(protocolErrors[0]?.message).toContain("exceeded maximum length of 128 bytes");
        expect(exits.length).toBe(1);
        expect(exits[0]?.error).toContain("exceeded maximum length of 128 bytes");

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(1);
        await client.close();
    });

    test("bounds stderr ring buffer to maxStderrBytes and includes stderr tail in unexpected exit diagnostics", async () => {
        const fake = createFakeProcess();
        const processExits: number[] = [];
        const exits: JsonRpcExitInfo[] = [];

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            maxStderrBytes: 64,
            spawn: () => fake.child,
            onProcessExit: (code) => processExits.push(code),
            onExit: (info) => exits.push(info),
        });

        const pending = client.request("initialize", {});
        fake.pushStderr("A".repeat(200));
        fake.pushStderr("fatal: auth token expired");
        fake.closeStderr();
        fake.closeStdout();
        fake.exit(42);

        await expectRejects(pending, /exited with code 42[\s\S]*fatal: auth token expired/);
        await Bun.sleep(20);

        expect(processExits).toEqual([42]);
        expect(exits.length).toBe(1);
        expect(exits[0]?.exitCode).toBe(42);
        expect(exits[0]?.stderrTail.length).toBeLessThanOrEqual(64);
        expect(exits[0]?.stderrTail).toContain("fatal: auth token expired");
        expect(exits[0]?.error).toContain("fatal: auth token expired");
    });

    test("supports request timeout and AbortSignal cancellation", async () => {
        const fake = createFakeProcess();
        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
        });

        await expectRejects(
            client.request("slow/method", {}, { timeoutMs: 30 }),
            'JSON-RPC request "slow/method" timed out after 30ms',
        );

        const ac = new AbortController();
        const abortedReq = client.request("abort/method", {}, { signal: ac.signal });
        ac.abort();
        await expectRejects(abortedReq, 'JSON-RPC request "abort/method" was aborted');

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("close() captures process tree before closing stdin on graceful close and invokes beforeSignal", async () => {
        const fake = createFakeProcess(99999);
        const stopCalls: Array<{
            pid: number;
            stdinEndedBeforeCapture: boolean;
            stdinEndedAfterBeforeSignal: boolean;
            isolatedProcessGroup?: boolean;
            scanOrphansOnExit?: boolean;
        }> = [];
        const stopProcessTree: StopProcess = async (
            pid,
            _registeredAt,
            opts,
        ): Promise<StopOutcome> => {
            const stdinEndedBeforeCapture = fake.stdinEnded();
            await opts?.beforeSignal?.();
            const stdinEndedAfterBeforeSignal = fake.stdinEnded();
            stopCalls.push({
                pid,
                stdinEndedBeforeCapture,
                stdinEndedAfterBeforeSignal,
                isolatedProcessGroup: opts?.isolatedProcessGroup,
                scanOrphansOnExit: opts?.scanOrphansOnExit,
            });
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(0);
            return { status: "stopped" };
        };

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            stdinCloseGraceMs: 20,
            spawn: () => fake.child,
            stopProcessTree,
        });

        await client.close();
        expect(stopCalls).toEqual([
            {
                pid: 99999,
                stdinEndedBeforeCapture: false,
                stdinEndedAfterBeforeSignal: true,
                isolatedProcessGroup: process.platform !== "win32",
                scanOrphansOnExit: true,
            },
        ]);
    });

    test("close({ force: true }) captures and stops process tree before closing stdin", async () => {
        const fake = createFakeProcess(88888);
        let stdinEndedWhenStopCalled = false;
        const stopProcessTree: StopProcess = async (): Promise<StopOutcome> => {
            stdinEndedWhenStopCalled = fake.stdinEnded();
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(137);
            return { status: "stopped" };
        };

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
            stopProcessTree,
        });

        await client.close({ force: true });
        expect(stdinEndedWhenStopCalled).toBe(false);
        expect(fake.stdinEnded()).toBe(true);
    });

    test("works end-to-end with a real spawned Bun child process", async () => {
        const script = `
const decoder = new TextDecoder();
let buf = "";
for await (const chunk of Bun.stdin.stream()) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.method === "ping") {
            console.log(JSON.stringify({ id: msg.id, result: { pong: msg.params.value } }));
        }
    }
}
`;
        const client = new JsonRpcStdioClient({
            argv: [process.execPath, "-e", script],
            includeJsonRpcHeader: false,
        });
        expect(client.pid).toBeGreaterThan(0);

        const res = await client.request<{ pong: string }>("ping", { value: "hello-🚀" });
        expect(res).toEqual({ pong: "hello-🚀" });

        await client.close();
    });

    test("swallows broken-pipe write errors on automatic server-request rejections without unhandled rejection", async () => {
        const fake = createFakeProcess();
        fake.child.writeStdin = () => Promise.reject(new Error("EPIPE: broken pipe"));

        let unhandled: unknown = null;
        const onUnhandled = (reason: unknown) => {
            unhandled = reason;
        };
        process.on("unhandledRejection", onUnhandled);
        try {
            const client = new JsonRpcStdioClient({
                argv: ["fake"],
                includeJsonRpcHeader: false,
                spawn: () => fake.child,
            });
            // No onServerRequest handler -> transport sends automatic -32601 rejection over broken pipe.
            fake.pushStdout(
                `${JSON.stringify({ id: "srv-epipe", method: "unsupported/method", params: {} })}\n`,
            );
            await Bun.sleep(30);
            expect(unhandled).toBeNull();
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(0);
            await client.close();
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    });

    test("starts process-tree teardown even when stdin write is backpressured and lets close({ force: true }) preempt grace wait", async () => {
        const fake = createFakeProcess(77777);
        let releaseWrite!: () => void;
        fake.child.writeStdin = () =>
            new Promise<void>((resolve) => {
                releaseWrite = resolve;
            });

        let stopSignaledAt: number | null = null;
        const stopProcessTree: StopProcess = async (
            _pid,
            _registeredAt,
            opts,
        ): Promise<StopOutcome> => {
            await opts?.beforeSignal?.();
            stopSignaledAt = Date.now();
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(137);
            return { status: "stopped" };
        };

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            stdinCloseGraceMs: 5_000,
            spawn: () => fake.child,
            stopProcessTree,
        });

        // Start a write that stalls forever on backpressured stdin.
        const stalledReq = client.request("turn/start", { threadId: "t1" });
        const stalledReqAssertion = expectRejects(stalledReq, "JSON-RPC client closed");
        const startedAt = Date.now();
        const gracefulClose = client.close();
        await Bun.sleep(15);
        // Forced close must abort the graceful stdin drain / grace wait and invoke stopper immediately.
        await client.close({ force: true });
        await gracefulClose;
        await stalledReqAssertion;

        expect(stopSignaledAt).not.toBeNull();
        expect((stopSignaledAt ?? startedAt) - startedAt).toBeLessThan(1_000);
        releaseWrite?.();
    });

    test("skips queued RPC writes that timed out or aborted while stdin was backpressured", async () => {
        const fake = createFakeProcess();
        const writtenLines: string[] = [];
        let releaseFirstWrite!: () => void;
        let writeIndex = 0;

        fake.child.writeStdin = (data) => {
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
            writeIndex += 1;
            if (writeIndex === 1) {
                writtenLines.push(text);
                return new Promise<void>((resolve) => {
                    releaseFirstWrite = resolve;
                });
            }
            writtenLines.push(text);
        };

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
        });

        // 1) First request stalls stdin write queue.
        const req1 = client.request("turn/start", { threadId: "t1" });
        // 2) Second request times out while queued behind req1.
        const req2 = client.request(
            "turn/interrupt",
            { threadId: "t1", turnId: "x" },
            { timeoutMs: 25 },
        );
        // 3) Third request is aborted while queued behind req1.
        const ac = new AbortController();
        const req3 = client.request(
            "turn/interrupt",
            { threadId: "t1", turnId: "y" },
            { signal: ac.signal },
        );
        const req3Assertion = expectRejects(req3, 'JSON-RPC request "turn/interrupt" was aborted');
        ac.abort();

        await expectRejects(req2, 'JSON-RPC request "turn/interrupt" timed out after 25ms');
        await req3Assertion;

        // Unblock stdin -> neither req2 nor req3 may be written!
        releaseFirstWrite();
        await Bun.sleep(20);
        expect(writtenLines.length).toBe(1);
        expect((JSON.parse(writtenLines[0]) as { method?: string }).method).toBe("turn/start");

        // Clean up req1
        fake.pushStdout(`${JSON.stringify({ id: 1, result: { ok: true } })}\n`);
        expect(await req1).toEqual({ ok: true });

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("records startedAt after spawn returns so child OS start time never predates startedAt", async () => {
        const fake = createFakeProcess();
        let spawnFinishedAt = 0;

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => {
                // Simulate a synchronous spawn taking a few ms.
                const until = Date.now() + 15;
                while (Date.now() < until) {
                    // busy-wait to advance wall clock across spawn
                }
                spawnFinishedAt = Date.now();
                return fake.child;
            },
        });

        expect(Date.parse(client.startedAt)).toBeGreaterThanOrEqual(spawnFinishedAt);

        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("fails pending requests and stops child when stdout closes unexpectedly while process stays alive", async () => {
        const fake = createFakeProcess(66666);
        let stopCalled = false;
        const exits: JsonRpcExitInfo[] = [];

        const stopProcessTree: StopProcess = async (): Promise<StopOutcome> => {
            stopCalled = true;
            fake.closeStderr();
            fake.exit(137);
            return { status: "stopped" };
        };

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake.child,
            stopProcessTree,
            onExit: (info) => exits.push(info),
        });

        // Push a valid final notification without trailing newline, then close stdout WITHOUT exiting child.
        const notifications: Array<{ method: string; params: unknown }> = [];
        const pending = client.request("turn/start", { threadId: "t1" });
        const pendingAssert = expectRejects(
            pending,
            "JSON-RPC stdout stream closed unexpectedly while child process is still running",
        );

        fake.closeStdout();
        await pendingAssert;
        await Bun.sleep(40);

        expect(stopCalled).toBe(true);
        expect(exits.length).toBe(1);
        expect(exits[0]?.error).toContain("stdout stream closed unexpectedly");
        expect(notifications).toEqual([]);
        await client.close();
    });

    test("fails pending requests and tears down child when stdout read errors while process stays alive", async () => {
        const fake = createFakeProcess(55555);
        let failStdout!: (err: Error) => void;
        const failingStdout = new ReadableStream<Uint8Array>({
            start(controller) {
                failStdout = (err) => controller.error(err);
            },
        });
        const customChild: JsonRpcChildProcess = {
            ...fake.child,
            stdout: failingStdout,
        };

        let stopCalled = false;
        const exits: JsonRpcExitInfo[] = [];
        const stopProcessTree: StopProcess = async (): Promise<StopOutcome> => {
            stopCalled = true;
            fake.closeStderr();
            fake.exit(137);
            return { status: "stopped" };
        };

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => customChild,
            stopProcessTree,
            onExit: (info) => exits.push(info),
        });

        const pending = client.request("turn/start", { threadId: "t1" });
        const pendingAssert = expectRejects(pending, "EIO: stdout read failed");

        failStdout(new Error("EIO: stdout read failed"));
        await pendingAssert;
        await Bun.sleep(40);

        expect(stopCalled).toBe(true);
        expect(exits.length).toBe(1);
        expect(exits[0]?.error).toContain("EIO: stdout read failed");
        await client.close();
    });

    test("graceful close captures and kills descendants in separate process groups even if parent exits on stdin EOF", async () => {
        const parentPid = 91000;
        const toolPid = 91001;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        let toolAlive = true;
        const signaledPids: number[] = [];

        const fake = createFakeProcess(parentPid);
        fake.child.endStdin = () => {
            // Parent exits immediately upon stdin EOF; tool survives and is reparented to PID 1
            // in its own separate process group (pgid === toolPid !== parentPid).
            parentAlive = false;
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(0);
        };

        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                if (pid === toolPid && toolAlive) return startSec;
                return null;
            },
            async processes() {
                const rows: ProcessRow[] = [{ pid: process.pid, ppid: 1, pgid: process.pid }];
                if (parentAlive) {
                    rows.push({
                        pid: parentPid,
                        ppid: process.pid,
                        pgid: parentPid,
                        startedSec: startSec,
                    });
                }
                if (toolAlive) {
                    rows.push({
                        pid: toolPid,
                        ppid: parentAlive ? parentPid : 1,
                        pgid: toolPid,
                        startedSec: startSec,
                    });
                }
                return rows;
            },
            async signal(pids) {
                signaledPids.push(...pids);
                if (pids.includes(toolPid)) {
                    toolAlive = false;
                }
                if (pids.includes(parentPid)) {
                    parentAlive = false;
                }
                return "sent";
            },
        };

        const stopper = createProcessStopper({
            ops,
            termGraceMs: 50,
            killGraceMs: 50,
            pollMs: 5,
        });

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            stdinCloseGraceMs: 50,
            descendantCaptureIntervalMs: 0,
            spawn: () => fake.child,
            stopProcessTree: stopper,
        });

        await client.close();
        expect(parentAlive).toBe(false);
        expect(toolAlive).toBe(false);
        expect(signaledPids).toContain(toolPid);
    });

    test("transport failure captures and kills separate-pgid descendants before closing stdin, and stdin EPIPE triggers fatal exit", async () => {
        // 1) Fatal line overflow must capture tool in separate pgid before stdin EOF kills parent.
        const parentPid = 92000;
        const toolPid = 92001;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        let toolAlive = true;
        const signaledPids: number[] = [];
        const exits: JsonRpcExitInfo[] = [];

        const fake = createFakeProcess(parentPid);
        fake.child.endStdin = () => {
            parentAlive = false;
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(0);
        };

        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                if (pid === toolPid && toolAlive) return startSec;
                return null;
            },
            async processes() {
                const rows: ProcessRow[] = [{ pid: process.pid, ppid: 1, pgid: process.pid }];
                if (parentAlive) {
                    rows.push({
                        pid: parentPid,
                        ppid: process.pid,
                        pgid: parentPid,
                        startedSec: startSec,
                    });
                }
                if (toolAlive) {
                    rows.push({
                        pid: toolPid,
                        ppid: parentAlive ? parentPid : 1,
                        pgid: toolPid,
                        startedSec: startSec,
                    });
                }
                return rows;
            },
            async signal(pids) {
                signaledPids.push(...pids);
                if (pids.includes(toolPid)) toolAlive = false;
                if (pids.includes(parentPid)) parentAlive = false;
                return "sent";
            },
        };

        const stopper = createProcessStopper({
            ops,
            termGraceMs: 50,
            killGraceMs: 50,
            pollMs: 5,
        });

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            maxLineBytes: 64,
            descendantCaptureIntervalMs: 0,
            spawn: () => fake.child,
            stopProcessTree: stopper,
            onExit: (info) => exits.push(info),
        });

        fake.pushStdout("z".repeat(128));
        await Bun.sleep(40);
        expect(parentAlive).toBe(false);
        expect(toolAlive).toBe(false);
        expect(signaledPids).toContain(toolPid);
        expect(exits.length).toBe(1);
        await client.close();

        // 2) Stdin EPIPE on server-request response triggers fatal transport teardown and onExit.
        const fake2 = createFakeProcess(92002);
        let writeCount = 0;
        fake2.child.writeStdin = () => {
            writeCount += 1;
            return Promise.reject(new Error("EPIPE: broken stdin"));
        };
        const exits2: JsonRpcExitInfo[] = [];
        let stop2Called = false;
        let capturedResponder!: { respond: (r: unknown) => Promise<void> };
        const client2 = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake2.child,
            stopProcessTree: async () => {
                stop2Called = true;
                fake2.closeStdout();
                fake2.closeStderr();
                fake2.exit(137);
                return { status: "stopped" };
            },
            onServerRequest: (_req, responder) => {
                capturedResponder = responder;
            },
            onExit: (info) => exits2.push(info),
        });

        fake2.pushStdout(
            `${JSON.stringify({ id: 7, method: "item/commandExecution/requestApproval", params: {} })}\n`,
        );
        await Bun.sleep(20);
        await expectRejects(
            capturedResponder.respond({ decision: "accept" }),
            "EPIPE: broken stdin",
        );
        await Bun.sleep(30);
        expect(writeCount).toBe(1);
        expect(stop2Called).toBe(true);
        expect(exits2.length).toBe(1);
        expect(exits2[0]?.error).toContain("EPIPE: broken stdin");
        await client2.close();
    });

    test("captures process tree before canceling stdout on fatal error and rejects responder.respond() once client is closing", async () => {
        // 1) Stdout cancel must happen AFTER process-tree capture, not before.
        const parentPid = 93000;
        const toolPid = 93001;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        let toolAlive = true;
        const signaledPids: number[] = [];

        let stdoutController!: ReadableStreamDefaultController<Uint8Array>;
        let resolveExit!: (code: number) => void;
        const exited = new Promise<number>((r) => {
            resolveExit = r;
        });
        const stdout = new ReadableStream<Uint8Array>({
            start(c) {
                stdoutController = c;
            },
            cancel() {
                // Simulate child exiting immediately with SIGPIPE when stdout reader cancels.
                parentAlive = false;
                resolveExit(141);
            },
        });
        const stderr = new ReadableStream<Uint8Array>({
            start(c) {
                c.close();
            },
        });
        const child: JsonRpcChildProcess = {
            pid: parentPid,
            stdout,
            stderr,
            exited,
            writeStdin: () => {},
            endStdin: () => {},
        };

        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                if (pid === toolPid && toolAlive) return startSec;
                return null;
            },
            async processes() {
                const rows: ProcessRow[] = [{ pid: process.pid, ppid: 1, pgid: process.pid }];
                if (parentAlive) {
                    rows.push({
                        pid: parentPid,
                        ppid: process.pid,
                        pgid: parentPid,
                        startedSec: startSec,
                    });
                }
                if (toolAlive) {
                    rows.push({
                        pid: toolPid,
                        ppid: parentAlive ? parentPid : 1,
                        pgid: toolPid,
                        startedSec: startSec,
                    });
                }
                return rows;
            },
            async signal(pids) {
                signaledPids.push(...pids);
                if (pids.includes(toolPid)) toolAlive = false;
                if (pids.includes(parentPid)) {
                    parentAlive = false;
                    resolveExit(137);
                }
                return "sent";
            },
        };

        const stopper = createProcessStopper({ ops, termGraceMs: 50, killGraceMs: 50, pollMs: 5 });
        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            maxLineBytes: 32,
            descendantCaptureIntervalMs: 0,
            spawn: () => child,
            stopProcessTree: stopper,
        });

        stdoutController.enqueue(new TextEncoder().encode("x".repeat(64)));
        await Bun.sleep(40);
        expect(toolAlive).toBe(false);
        expect(signaledPids).toContain(toolPid);
        await client.close();

        // 2) Calling responder.respond() while client is closing must reject rather than resolve silently.
        const fake2 = createFakeProcess(93002);
        let releaseStop!: () => void;
        let capturedResponder!: { respond: (r: unknown) => Promise<void> };
        const client2 = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake2.child,
            stopProcessTree: () =>
                new Promise<StopOutcome>((resolve) => {
                    releaseStop = () => {
                        fake2.closeStdout();
                        fake2.closeStderr();
                        fake2.exit(137);
                        resolve({ status: "stopped" });
                    };
                }),
            onServerRequest: (_req, responder) => {
                capturedResponder = responder;
            },
        });

        fake2.pushStdout(
            `${JSON.stringify({ id: 9, method: "item/commandExecution/requestApproval", params: {} })}\n`,
        );
        await Bun.sleep(20);
        const forceClose = client2.close({ force: true });
        await expectRejects(
            capturedResponder.respond({ decision: "accept" }),
            "JSON-RPC client is closed",
        );
        expect(fake2.sentFrames()).toEqual([]);
        releaseStop();
        await forceClose;
    });

    test("fires onProcessExit immediately on transport failure before stopper resolves, and rejects queued approval replies once close starts", async () => {
        // 1) onProcessExit must fire immediately on fatal transport error even while stopper is stalled.
        const fake1 = createFakeProcess(94001);
        let processExitFired = false;
        let finalExitFired = false;
        let releaseStop1!: () => void;

        const client1 = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            maxLineBytes: 16,
            spawn: () => fake1.child,
            stopProcessTree: () =>
                new Promise<StopOutcome>((resolve) => {
                    releaseStop1 = () => {
                        fake1.closeStdout();
                        fake1.closeStderr();
                        fake1.exit(137);
                        resolve({ status: "stopped" });
                    };
                }),
            onProcessExit: () => {
                processExitFired = true;
            },
            onExit: () => {
                finalExitFired = true;
            },
        });

        fake1.pushStdout("a".repeat(32));
        await Bun.sleep(15);
        expect(processExitFired).toBe(true);
        expect(finalExitFired).toBe(false);

        releaseStop1();
        await Bun.sleep(20);
        expect(finalExitFired).toBe(true);
        await client1.close();

        // 2) Queued approval reply behind a stalled stdin write must reject if close({ force: true }) starts before it writes.
        const fake2 = createFakeProcess(94002);
        const writtenLines: string[] = [];
        let releaseFirstWrite!: () => void;
        let writeNum = 0;
        fake2.child.writeStdin = (data) => {
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
            writeNum += 1;
            writtenLines.push(text);
            if (writeNum === 1) {
                return new Promise<void>((resolve) => {
                    releaseFirstWrite = resolve;
                });
            }
        };

        let releaseStop2!: () => void;
        let capturedResponder!: { respond: (r: unknown) => Promise<void> };
        const client2 = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            spawn: () => fake2.child,
            stopProcessTree: () =>
                new Promise<StopOutcome>((resolve) => {
                    releaseStop2 = () => {
                        fake2.closeStdout();
                        fake2.closeStderr();
                        fake2.exit(137);
                        resolve({ status: "stopped" });
                    };
                }),
            onServerRequest: (_req, responder) => {
                capturedResponder = responder;
            },
        });

        // Enqueue a first write that blocks stdin.
        const firstReq = client2.request("turn/start", { threadId: "t1" });
        const firstReqAssert = expectRejects(firstReq, "JSON-RPC client closed");

        // Receive server approval request and enqueue its reply behind the blocked first write.
        fake2.pushStdout(
            `${JSON.stringify({ id: 22, method: "item/commandExecution/requestApproval", params: {} })}\n`,
        );
        await Bun.sleep(15);
        const queuedReply = capturedResponder.respond({ decision: "accept" });
        const queuedReplyAssert = expectRejects(queuedReply, "JSON-RPC client is closed");

        // Force-close begins BEFORE first write finishes; once first write unblocks, queued reply MUST reject and NOT be written.
        const forceClose = client2.close({ force: true });
        releaseFirstWrite();
        await firstReqAssert;
        await queuedReplyAssert;
        expect(writtenLines.length).toBe(1);

        releaseStop2();
        await forceClose;
    });

    test("tracks separate-pgid tool while alive so an unexpected parent crash kills the reparented tool before onExit", async () => {
        // 1) Automatic live capture on RPC activity retains separate-pgid tool before crash.
        const parentPid = 95000;
        const toolPid = 95001;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        let toolAlive = false;
        const signaledPids: number[] = [];
        const exits: JsonRpcExitInfo[] = [];
        const toolAliveAtOnExit: boolean[] = [];

        const fake = createFakeProcess(parentPid);
        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                if (pid === toolPid && toolAlive) return startSec;
                return null;
            },
            async processes() {
                const rows: ProcessRow[] = [{ pid: process.pid, ppid: 1, pgid: process.pid }];
                if (parentAlive) {
                    rows.push({
                        pid: parentPid,
                        ppid: process.pid,
                        pgid: parentPid,
                        startedSec: startSec,
                    });
                }
                if (toolAlive) {
                    rows.push({
                        pid: toolPid,
                        ppid: parentAlive ? parentPid : 1,
                        pgid: toolPid,
                        startedSec: startSec,
                    });
                }
                return rows;
            },
            async signal(pids) {
                signaledPids.push(...pids);
                if (pids.includes(toolPid)) toolAlive = false;
                if (pids.includes(parentPid)) parentAlive = false;
                return "sent";
            },
        };

        const stopper = createProcessStopper({
            ops,
            termGraceMs: 50,
            killGraceMs: 50,
            pollMs: 5,
        });

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            descendantCaptureIntervalMs: 25,
            spawn: () => fake.child,
            stopProcessTree: stopper,
            onExit: (info) => {
                toolAliveAtOnExit.push(toolAlive);
                exits.push(info);
            },
        });

        // Tool spawns later in its own process group during active RPC traffic.
        await Bun.sleep(35);
        toolAlive = true;
        fake.pushStdout(`${JSON.stringify({ method: "item/started", params: { id: "cmd-1" } })}\n`);
        await Bun.sleep(45);
        expect(signaledPids).toEqual([]);

        // Parent crashes unexpectedly; tool is reparented to PID 1 in pgid === toolPid !== parentPid.
        parentAlive = false;
        fake.closeStdout();
        fake.closeStderr();
        fake.exit(139);

        await Bun.sleep(60);
        expect(toolAlive).toBe(false);
        expect(signaledPids).toContain(toolPid);
        expect(exits.length).toBe(1);
        expect(toolAliveAtOnExit).toEqual([false]);
        await client.close();

        // 2) An in-flight live capture racing with parent crash completes before crash teardown runs.
        const parentPid2 = 95010;
        const toolPid2 = 95011;
        let parent2Alive = true;
        let tool2Alive = true;
        const signaledPids2: number[] = [];
        let releaseFirstCapture!: () => void;
        let processCalls = 0;

        const fake2 = createFakeProcess(parentPid2);
        const ops2: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid2 && parent2Alive) return startSec;
                if (pid === toolPid2 && tool2Alive) return startSec;
                return null;
            },
            async processes() {
                processCalls += 1;
                if (processCalls === 1) {
                    // Snapshot sees parent + tool before crash, then pauses briefly while crash arrives.
                    const snapshot: ProcessRow[] = [
                        { pid: process.pid, ppid: 1, pgid: process.pid },
                        {
                            pid: parentPid2,
                            ppid: process.pid,
                            pgid: parentPid2,
                            startedSec: startSec,
                        },
                        {
                            pid: toolPid2,
                            ppid: parentPid2,
                            pgid: toolPid2,
                            startedSec: startSec,
                        },
                    ];
                    await new Promise<void>((resolve) => {
                        releaseFirstCapture = resolve;
                    });
                    return snapshot;
                }
                const rows: ProcessRow[] = [{ pid: process.pid, ppid: 1, pgid: process.pid }];
                if (parent2Alive) {
                    rows.push({
                        pid: parentPid2,
                        ppid: process.pid,
                        pgid: parentPid2,
                        startedSec: startSec,
                    });
                }
                if (tool2Alive) {
                    rows.push({
                        pid: toolPid2,
                        ppid: parent2Alive ? parentPid2 : 1,
                        pgid: toolPid2,
                        startedSec: startSec,
                    });
                }
                return rows;
            },
            async signal(pids) {
                signaledPids2.push(...pids);
                if (pids.includes(toolPid2)) tool2Alive = false;
                if (pids.includes(parentPid2)) parent2Alive = false;
                return "sent";
            },
        };

        const stopper2 = createProcessStopper({
            ops: ops2,
            termGraceMs: 50,
            killGraceMs: 50,
            pollMs: 5,
        });

        const exits2: JsonRpcExitInfo[] = [];
        const client2 = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            descendantCaptureIntervalMs: 0,
            spawn: () => fake2.child,
            stopProcessTree: stopper2,
            onExit: (info) => exits2.push(info),
        });

        const capturePromise = client2.captureDescendants();
        await Bun.sleep(10);

        // Parent crashes while captureDescendants() is still in flight.
        parent2Alive = false;
        fake2.closeStdout();
        fake2.closeStderr();
        fake2.exit(139);
        await Bun.sleep(15);

        // Unblock in-flight capture -> crash teardown must use its snapshot to kill toolPid2.
        releaseFirstCapture();
        await capturePromise;
        await Bun.sleep(50);

        expect(tool2Alive).toBe(false);
        expect(signaledPids2).toContain(toolPid2);
        expect(exits2.length).toBe(1);
        await client2.close();
    });

    test("honors descendantCaptureIntervalMs during rapid delta streaming without bypassing throttle", async () => {
        const parentPid = 95020;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        let processScanCount = 0;

        const fake = createFakeProcess(parentPid);
        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                return null;
            },
            async processes() {
                processScanCount += 1;
                return [
                    { pid: process.pid, ppid: 1, pgid: process.pid },
                    ...(parentAlive
                        ? [
                              {
                                  pid: parentPid,
                                  ppid: process.pid,
                                  pgid: parentPid,
                                  startedSec: startSec,
                              },
                          ]
                        : []),
                ];
            },
            async signal(pids) {
                if (pids.includes(parentPid)) parentAlive = false;
                return "sent";
            },
        };

        const stopper = createProcessStopper({
            ops,
            termGraceMs: 50,
            killGraceMs: 50,
            pollMs: 5,
        });

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            descendantCaptureIntervalMs: 250,
            spawn: () => fake.child,
            stopProcessTree: stopper,
        });

        // Stream 20 deltas spaced 20ms apart (~400ms total): with a 250ms minimum interval,
        // at most 3 live snapshots (initial + ~250ms + optional trailing) may occur, never ~20.
        for (let i = 0; i < 20; i += 1) {
            fake.pushStdout(
                `${JSON.stringify({ method: "item/agentMessage/delta", params: { delta: "x" } })}\n`,
            );
            await Bun.sleep(20);
        }
        const scansDuringStream = processScanCount;
        expect(scansDuringStream).toBeGreaterThanOrEqual(2);
        expect(scansDuringStream).toBeLessThanOrEqual(3);

        parentAlive = false;
        fake.closeStdout();
        fake.closeStderr();
        fake.exit(0);
        await client.close();
    });

    test("keeps hasPendingSignals true and waits for stop op when shutdown starts during an in-flight capture", async () => {
        const parentPid = 95030;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        let releaseCapture!: () => void;
        let releaseStopDiscovery!: () => void;
        let stopSignaled = false;
        let processesCallCount = 0;

        const fake = createFakeProcess(parentPid);
        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                return null;
            },
            async processes() {
                processesCallCount += 1;
                if (processesCallCount === 1) {
                    // Live captureOnly snapshot stalls.
                    await new Promise<void>((resolve) => {
                        releaseCapture = resolve;
                    });
                } else if (processesCallCount === 2) {
                    // Real stop op discovery stalls briefly so we can confirm waitForPendingSignals waits for it.
                    await new Promise<void>((resolve) => {
                        releaseStopDiscovery = resolve;
                    });
                }
                return [
                    { pid: process.pid, ppid: 1, pgid: process.pid },
                    ...(parentAlive
                        ? [
                              {
                                  pid: parentPid,
                                  ppid: process.pid,
                                  pgid: parentPid,
                                  startedSec: startSec,
                              },
                          ]
                        : []),
                ];
            },
            async signal(pids) {
                if (pids.includes(parentPid)) {
                    stopSignaled = true;
                    parentAlive = false;
                    fake.closeStdout();
                    fake.closeStderr();
                    fake.exit(137);
                }
                return "sent";
            },
        };

        const stopper = createProcessStopper({
            ops,
            termGraceMs: 50,
            killGraceMs: 50,
            pollMs: 5,
        });

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            descendantCaptureIntervalMs: 0,
            discoveryWaitTimeoutMs: 500,
            spawn: () => fake.child,
            stopProcessTree: stopper,
        });

        // Start a captureOnly snapshot that stalls in ops.processes().
        const capturePromise = client.captureDescendants();
        await Bun.sleep(10);

        // Start close() while inFlightCapture is still stalled: hasPendingSignals() MUST be
        // true synchronously before launchUnderlyingStopOp runs.
        const closePromise = client.close();
        expect(client.hasPendingSignals()).toBe(true);

        // waitForPendingSignals() must preempt the capture wait, start the real stop op,
        // and NOT resolve until the stop op actually signals the process!
        let waitFinished = false;
        const waitPromise = client.waitForPendingSignals().then(() => {
            waitFinished = true;
        });

        await Bun.sleep(25);
        expect(waitFinished).toBe(false);
        expect(processesCallCount).toBeGreaterThanOrEqual(2);

        releaseStopDiscovery();
        await waitPromise;
        expect(stopSignaled).toBe(true);

        releaseCapture();
        await capturePromise;
        await closePromise;
    });

    test("retries teardown after unexpected child exit when an earlier transport-failure stop attempt failed transiently", async () => {
        const fake = createFakeProcess(95040);
        let stopCalls = 0;
        const exits: JsonRpcExitInfo[] = [];

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            maxLineBytes: 16,
            spawn: () => fake.child,
            stopProcessTree: async () => {
                stopCalls += 1;
                if (stopCalls === 1) {
                    return { status: "failed", error: "transient ps error" };
                }
                return { status: "stopped" };
            },
            onExit: (info) => exits.push(info),
        });

        // Fallback child.kill("SIGKILL") exits the child after stop attempt #1 fails.
        fake.child.kill = () => {
            fake.closeStdout();
            fake.closeStderr();
            fake.exit(137);
        };

        // Trigger fatal framing error -> stop #1 fails -> fallback kill exits child ->
        // watchChildExit() retries teardown -> stop #2 succeeds -> onExit fires!
        fake.pushStdout("z".repeat(64));
        await Bun.sleep(60);

        expect(stopCalls).toBe(2);
        expect(exits.length).toBe(1);
        expect(exits[0]?.error).toContain("exceeded");
        await client.close();
    });

    test("explicit close({ force: true }) skips SIGTERM but still verifies exit after SIGKILL clears the process table", async () => {
        const parentPid = 95050;
        const startSec = Math.floor(Date.now() / 1000) - 1;
        let parentAlive = true;
        const signalCalls: Array<{ pids: number[]; force: boolean }> = [];

        const fake = createFakeProcess(parentPid);
        const ops: ProcessOps = {
            async startTime(pid) {
                if (pid === parentPid && parentAlive) return startSec;
                return null;
            },
            async processes() {
                return [
                    { pid: process.pid, ppid: 1, pgid: process.pid },
                    ...(parentAlive
                        ? [
                              {
                                  pid: parentPid,
                                  ppid: process.pid,
                                  pgid: parentPid,
                                  startedSec: startSec,
                              },
                          ]
                        : []),
                ];
            },
            async signal(pids, force) {
                signalCalls.push({ pids: [...pids], force });
                if (pids.includes(parentPid) && force) {
                    // Process remains briefly visible in the first post-SIGKILL scan, then exits 30ms later.
                    setTimeout(() => {
                        parentAlive = false;
                        fake.closeStdout();
                        fake.closeStderr();
                        fake.exit(137);
                    }, 30);
                }
                return "sent";
            },
        };

        const stopper = createProcessStopper({
            ops,
            termGraceMs: 500,
            killGraceMs: 250,
            pollMs: 10,
        });

        const client = new JsonRpcStdioClient({
            argv: ["fake"],
            includeJsonRpcHeader: false,
            descendantCaptureIntervalMs: 0,
            spawn: () => fake.child,
            stopProcessTree: stopper,
        });

        await client.close({ force: true });
        expect(parentAlive).toBe(false);
        // Must have escalated directly to SIGKILL (force: true) without sending SIGTERM first.
        expect(signalCalls).toEqual([{ pids: [parentPid], force: true }]);
    });
});
