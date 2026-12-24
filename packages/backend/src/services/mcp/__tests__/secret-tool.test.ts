import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readdir, readFile, rm } from "fs/promises";
import { join } from "path";
import {
    MSG,
    type SdkSecretRequestItem,
    type SecretRequestReply,
    type SessionCreateResponse,
    type WsResponse,
} from "@taskflow/shared";
import { deferred } from "../../../../tests/deferred";
import { expectRejects } from "../../../../tests/expect-rejects";
import { createSdkSessionHarness } from "../../../../tests/fake-sdk";
import { ApiRouter } from "../../../api/router";
import { registerMcpRoutes } from "../../../api/routes/mcp-routes";
import { registerSessionHandlers } from "../../../handlers/session";
import { createMobileWsGuard } from "../../../ws/mobile-policy";
import { Router, type ClientContext } from "../../../ws/router";
import { createServer } from "../../../ws/server";
import { DataDirGate } from "../../data-dir-gate";
import { createMediaAccess, mediaSessionHooks } from "../../media/media-access";
import { createMediaStore } from "../../media/media-store";
import { createPayloadSigner } from "../../media/payload-signer";
import type { PtyManager } from "../../pty-manager";
import { createSecretFiles } from "../../secrets/secret-files";
import {
    createSecretRequestService,
    secretWaitMs,
    type SecretRequestService,
} from "../../secrets/secret-request-service";
import { requestSecretTool } from "../secret-tool";

const VALUE = "made-up-value-123";
const SAVE: SecretRequestReply = { type: "save", values: { value: VALUE } };
const PHONE: ClientContext = { clientId: "m1", principal: "mobile", mobileSessionId: "mob-1" };
const ASK = { label: "TEST_KEY", reason: "For the test." };

test("the definition an agent sees", () => {
    const { description, annotations, _meta, longRunning } = requestSecretTool({
        request: () => Promise.reject(new Error("unused")),
    });
    expect(description).toBe(
        'Ask the user for an API key, password or other secret in a private card. Use this instead of asking in chat: open it, don\'t offer it. One value per field; never combine values. Returns a file path per value. Read a file only inside the command that needs it. Pass the value through the environment or stdin, not as an argument, for example OPENAI_API_KEY="$(cat <file>)" bun test. Never print it, copy it into code or repeat it in chat. Files are deleted after 24 hours. The call waits a few minutes. If it returns "waiting", the card stays open and the answer comes as a new message after your turn has ended. Finish what you can without it, then end your turn; don\'t wait or poll for it.',
    );
    expect(annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
    });
    expect(_meta).toEqual({ "anthropic/alwaysLoad": true });
    expect(longRunning).toBe(true);
});

test("Antigravity gets less time, because it ends every call after 3 minutes", () => {
    expect(secretWaitMs("antigravity")).toBe(165_000);
    for (const agent of ["claude", "codex", "opencode", "kimi", null] as const) {
        expect(secretWaitMs(agent)).toBe(300_000);
    }
});

/**
 * An agent's call over HTTP, the owner's answer over a WebSocket, real files and transcripts;
 * only the agent is the fake SDK driver.
 */
describe("asking for a key end to end", () => {
    let h: Awaited<ReturnType<typeof createSdkSessionHarness>>;
    let service: SecretRequestService;
    let gate: DataDirGate;
    let router: Router;
    let server: { port: number; stop(): void };
    let sockets: WebSocket[];
    let sessionId: string;
    let secretsDir: string;
    let waitMs: number;
    let printed: unknown[][];
    let spies: { mockRestore(): void }[];

    beforeEach(async () => {
        printed = [];
        spies = (["log", "warn", "error"] as const).map((level) =>
            spyOn(console, level).mockImplementation((...args: unknown[]) => {
                printed.push(args);
            }),
        );
        sockets = [];
        waitMs = 60_000;
        // The manager calls the service, and the service the manager.
        h = await createSdkSessionHarness("secret-tool-", {
            secretRequests: {
                isWaiting: (id) => service.hooks.isWaiting(id),
                stopRequested: (id) => service.hooks.stopRequested(id),
                messageSent: (id) => service.hooks.messageSent(id),
                closing: (id) => service.hooks.closing(id),
                filesExist: (files) => service.hooks.filesExist(files),
            },
        });
        secretsDir = join(h.tempDir, "base", "secrets");
        gate = new DataDirGate();
        service = createSecretRequestService({
            files: createSecretFiles({ dir: secretsDir }),
            chats: h.sdkManager,
            gate,
            waitMs: () => waitMs,
        });
        router = new Router();
        router.setGuard((type, run) => gate.run(run, type));
        router.setPrincipalGuard(
            createMobileWsGuard({
                taskStore: h.store,
                isMobileEnabled: () => true,
                isMobileSessionActive: (id) => h.activeMobileSessions.has(id),
                isSessionMobileEligible: (id) => h.lifecycle.isSessionMobileEligible(id),
                isTerminalMobileEligible: (id) => h.lifecycle.isTerminalMobileEligible(id),
                noteActivity: () => {},
            }),
        );
        registerSessionHandlers({
            router,
            ptyManager: h.ptyManager as unknown as PtyManager,
            taskStore: h.store,
            sessionLifecycle: h.lifecycle,
            sdkSessionManager: h.sdkManager,
            systemShellPath: null,
            terminalViewers: h.terminalViewers,
            secretRequests: service,
        });
        const apiRouter = new ApiRouter();
        apiRouter.setGuard((path, run) => gate.run(run, path));
        registerMcpRoutes(apiRouter, { tools: [requestSecretTool(service)] });
        server = await createServer(
            router,
            0,
            apiRouter,
            undefined,
            {
                token: "master",
                allowedOrigins: new Set(),
                verifyAgentToken: (token) => h.sdkManager.verifyAgentToken(token),
            },
            { instanceId: "main", backendUid: "test" },
        ).start();
        const project = await h.store.addProject({ name: "proj", path: h.projectPath });
        const task = await h.store.createTask({
            projectId: project.id,
            title: "T",
            description: "",
        });
        const created = (await router.handle(
            MSG.SESSION_CREATE,
            { taskId: task.id, type: "claude", mode: "sdk" },
            { clientId: "desktop" },
        )) as SessionCreateResponse;
        sessionId = created.sessionId;
        await h.sdkManager.subscribe("desktop", sessionId);
    });

    afterEach(async () => {
        for (const socket of sockets) socket.close();
        server.stop();
        await h.sdkManager.stopAllSessions();
        await h.queue.drain();
        for (const spy of spies) spy.mockRestore();
        await rm(h.tempDir, { recursive: true, force: true });
    });

    function callTool(args: unknown, signal?: AbortSignal): Promise<ToolReply> {
        return fetch(`http://127.0.0.1:${server.port}/api/mcp`, {
            method: "POST",
            headers: {
                Authorization: h.driver.last().ctx.mcp.authorization,
                Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "request_secret", arguments: args },
            }),
            signal,
        })
            .then((response) => response.text())
            .then((text) => {
                const data = text.split("\n").find((line) => line.startsWith("data: "));
                if (!data) throw new Error(`No reply in: ${text}`);
                return (JSON.parse(data.slice(6)) as { result: ToolReply }).result;
            });
    }

    interface ToolReply {
        isError?: boolean;
        structuredContent?: {
            status: string;
            file?: string;
            files?: Record<string, string>;
            message: string;
        };
        content: { type: string; text: string }[];
    }

    /** The newest card, as the chat shows it. */
    async function card(
        matches: (item: SdkSecretRequestItem) => boolean = (item) => item.status === "pending",
    ): Promise<SdkSecretRequestItem> {
        for (let i = 0; i < 400; i += 1) {
            const shown = await h.sdkManager.subscribe("desktop", sessionId);
            if (shown.kind !== "snapshot") throw new Error("Expected a snapshot");
            const found = shown.snapshot.items
                .filter((item) => item.kind === "secret_request")
                .at(-1);
            if (found && matches(found)) return found;
            await Bun.sleep(5);
        }
        throw new Error("The card never got there");
    }

    /** The owner's desktop, over a real socket. */
    async function answerFromDesktop(requestId: string, reply: unknown): Promise<WsResponse> {
        const socket = new WebSocket(`ws://127.0.0.1:${server.port}`, [
            "taskflow",
            "taskflow.auth.master",
        ]);
        sockets.push(socket);
        await new Promise((resolve, reject) => {
            socket.onopen = resolve;
            socket.onerror = () => reject(new Error("The socket failed"));
        });
        const answered = new Promise<WsResponse>((resolve) => {
            socket.onmessage = ({ data }) => {
                const message = JSON.parse(String(data)) as WsResponse;
                if (message.correlationId === "c1") resolve(message);
            };
        });
        socket.send(
            JSON.stringify({
                correlationId: "c1",
                type: MSG.SDK_SESSION_ANSWER_SECRET,
                payload: { sessionId, requestId, reply },
            }),
        );
        return answered;
    }

    const answerFromPhone = (requestId: string, reply: SecretRequestReply) =>
        router.handle(MSG.SDK_SESSION_ANSWER_SECRET, { sessionId, requestId, reply }, PHONE);

    async function savedFiles(): Promise<string[]> {
        const names = await readdir(secretsDir).catch(() => []);
        return names.filter((name) => name !== ".gitignore");
    }

    test("the agent gets a path, and the value is nowhere else", async () => {
        const call = callTool(ASK);
        const { id } = await card();
        expect(await answerFromDesktop(id, SAVE)).toMatchObject({ payload: { success: true } });
        const reply = await call;
        const { status, file, message } = reply.structuredContent ?? {};
        expect(status).toBe("saved");
        expect(message).toContain("Read a file only inside the command that needs it.");
        expect(reply.content).toEqual([
            { type: "text", text: JSON.stringify(reply.structuredContent) },
        ]);
        expect(await readFile(file ?? "", "utf8")).toBe(VALUE);
        expect(await card((item) => item.delivery === "sent")).toMatchObject({ status: "saved" });

        await h.queue.drain();
        const seen = JSON.stringify([h.broadcasts, h.unicast, printed, reply]);
        expect(seen).toContain("TEST_KEY");
        expect(seen).not.toContain(VALUE);
        const holding: string[] = [];
        for (const entry of await readdir(h.tempDir, { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const path = join(entry.parentPath, entry.name);
            if ((await readFile(path, "utf8")).includes(VALUE)) holding.push(path);
        }
        expect(holding).toEqual([file ?? ""]);
    });

    test("several values come back by name", async () => {
        const call = callTool({
            ...ASK,
            fields: [
                { name: "user", label: "User", secret: false },
                { name: "password", label: "Password" },
                { name: "pin", label: "PIN", optional: true },
            ],
        });
        const { id } = await card();
        await answerFromDesktop(id, { type: "save", values: { user: "me", password: VALUE } });
        const { files, file } = (await call).structuredContent ?? {};
        expect(file).toBeUndefined();
        expect(Object.keys(files ?? {})).toEqual(["user", "password"]);
        expect(await readFile(files?.password ?? "", "utf8")).toBe(VALUE);
    });

    test("a refusal, an unanswered card and a stop each say what to do", async () => {
        const declined = callTool(ASK);
        await answerFromDesktop((await card()).id, { type: "decline" });
        expect((await declined).structuredContent).toEqual({
            status: "declined",
            message:
                "Don't ask for it again, in the chat or elsewhere. Say what is blocked and go on without it.",
        });

        waitMs = 30;
        expect((await callTool(ASK)).structuredContent).toEqual({
            status: "waiting",
            message:
                "The card is still open. The answer comes as a message after your turn has ended. Finish what works without it, then end your turn. Don't wait for it or ask again.",
        });
        expect((await card()).status).toBe("pending");

        waitMs = 60_000;
        const before = (await card()).id;
        const stopped = callTool(ASK);
        await card((item) => item.id !== before);
        await h.sdkManager.interrupt(sessionId);
        expect((await stopped).structuredContent).toEqual({
            status: "cancelled",
            message:
                "The card was closed because the turn was stopped. Ask again only if it is still needed.",
        });
    });

    test("a late answer becomes a message to the agent", async () => {
        waitMs = 20;
        await callTool(ASK);
        const { id } = await card();
        await answerFromDesktop(id, SAVE);
        const { prompts } = h.driver.last().handle;
        for (let i = 0; i < 200 && prompts.length === 0; i += 1) await Bun.sleep(5);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toStartWith(`[request_secret ${id}] TEST_KEY: saved`);
        expect(prompts[0]).not.toContain(VALUE);
    });

    test("bad input is a tool error that says what to fix", async () => {
        const reply = await callTool({ label: "TEST_KEY" });
        expect(reply.isError).toBe(true);
        expect(reply.content[0].text).toBe('"reason" is required and must be text.');
    });

    test("a card that can't be opened is a tool error with the reason", async () => {
        waitMs = 1;
        for (let i = 0; i < 5; i += 1) await callTool(ASK);
        const reply = await callTool(ASK);
        expect(reply.isError).toBe(true);
        expect(reply.content[0].text).toContain("already has 5 open requests");
    });

    test("a phone may answer, and the chat is tied to it like by any other answer", async () => {
        const call = callTool(ASK);
        const { id } = await card();
        expect(await answerFromPhone(id, SAVE)).toEqual({ success: true });
        expect((await call).structuredContent?.status).toBe("saved");
        const token = h.driver.last().ctx.mcp.authorization.replace("Bearer ", "");
        expect(h.sdkManager.verifyAgentToken(token)).not.toBeNull();
        h.sdkManager.revokeAgentTokensForMobileSession("mob-1");
        expect(h.sdkManager.verifyAgentToken(token)).toBeNull();
    });

    test("a revoked phone may not", async () => {
        void callTool(ASK).catch(() => undefined);
        const { id } = await card();
        h.activeMobileSessions.delete("mob-1");
        await expectRejects(answerFromPhone(id, SAVE), "revoked");
        expect((await card()).status).toBe("pending");
        expect(await savedFiles()).toEqual([]);
    });

    test("the error of a failing answer has no value in it", async () => {
        void callTool(ASK).catch(() => undefined);
        const { id } = await card();
        for (const values of [{ [VALUE]: VALUE }, { value: `${VALUE}\n${VALUE}` }, VALUE]) {
            const { error } = await answerFromDesktop(id, { type: "save", values });
            expect(error).toBeString();
            expect(error).not.toContain(VALUE);
        }
        await answerFromDesktop(id, SAVE);
        const { error } = await answerFromDesktop(id, SAVE);
        expect(error).toBe("This request was already answered.");
        expect(JSON.stringify(printed)).not.toContain(VALUE);
    });

    test("the media routes don't serve the file", async () => {
        const call = callTool(ASK);
        await answerFromDesktop((await card()).id, SAVE);
        const { file } = (await call).structuredContent ?? {};
        const media = createMediaAccess({
            signer: createPayloadSigner("test"),
            store: createMediaStore(join(h.tempDir, "media"), "test"),
            now: () => Date.now(),
            forbiddenRoots: [join(h.tempDir, "base")],
            ...mediaSessionHooks({
                lifecycle: h.lifecycle,
                isMobileSessionActive: () => true,
                isMobileEnabled: () => true,
            }),
            toolOutputImage: async () => null,
            attachment: async () => null,
        });
        await expectRejects(
            media.mint({ kind: "local" }, sessionId, { kind: "file", path: file ?? "" }),
            /^Media /,
        );
    });

    test("an answer that comes while a stop saves the queue's hold is refused", async () => {
        const { callbacks } = h.driver.last();
        callbacks.onEvent({
            type: "turn.started",
            turnId: "t1",
            startedAt: "2026-12-23T12:00:00Z",
        });
        await h.sdkManager.sendPrompt(sessionId, "queued");
        const call = callTool(ASK);
        const { id } = await card();
        const writing = deferred();
        const append = h.store.appendSdkSessionEvents.bind(h.store);
        spies.push(
            spyOn(h.store, "appendSdkSessionEvents").mockImplementation(
                async (owner, chat, lines) => {
                    if (lines.some((line) => line.includes("queue.checkpoint")))
                        await writing.promise;
                    return append(owner, chat, lines);
                },
            ),
        );
        const stopping = h.sdkManager.interrupt(sessionId);
        const answered = answerFromDesktop(id, SAVE);
        while ((await savedFiles()).length === 0) await Bun.sleep(1);
        await Bun.sleep(10);
        writing.resolve();
        await stopping;
        expect((await answered).error).toBe("This request was closed.");
        expect((await call).structuredContent?.status).toBe("cancelled");
        expect((await card((item) => item.status !== "pending")).status).toBe("cancelled");
        expect(await savedFiles()).toEqual([]);
    });

    test("a restart that starts between the answer and the hand-over waits for it", async () => {
        const writing = deferred();
        const append = h.store.appendSdkSessionEvents.bind(h.store);
        const spy = spyOn(h.store, "appendSdkSessionEvents").mockImplementation(
            async (owner, id, lines) => {
                if (lines.some((line) => line.includes('"delivery":"sent"'))) await writing.promise;
                return append(owner, id, lines);
            },
        );
        spies.push(spy);
        const call = callTool(ASK);
        await answerFromDesktop((await card()).id, SAVE);
        let drained: boolean | undefined;
        const closing = gate.close(5000).then((result) => (drained = result));
        await call;
        await Bun.sleep(30);
        expect(drained).toBeUndefined();
        writing.resolve();
        expect(await closing).toBe(true);
        expect((await card((item) => item.status === "saved")).delivery).toBe("sent");
    });
});
