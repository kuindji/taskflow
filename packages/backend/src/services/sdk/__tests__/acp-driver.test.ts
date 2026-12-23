import { ok as assert } from "assert";
import {
    createHtmlRenderService,
    type HtmlRenderService,
} from "../../html-render/html-render-service";
import { createBrowserSlots } from "../../html-render/browser-slots";
import { htmlRenderBaselineTheme } from "../../html-render/baseline-theme";
import { type HtmlPreviewImages } from "../../media/html-preview-images";
import { createMediaAccess } from "../../media/media-access";
import { createPayloadSigner } from "../../media/payload-signer";
import { toolOutputImageLookup } from "../../media/tool-images";
import { ApiRouter } from "../../../api/router";
import { registerMediaRoutes } from "../../../api/routes/media-routes";
import { mcpBridgeCommand } from "../../mcp/self-invocation";
import { renderCases, checkRenderUpserts } from "./html-render-cases";
import { createHtmlRenderLedger } from "../../html-render/render-ledger";
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import type { SdkStreamEvent, SdkToolCallItem, SdkTurnItem } from "@taskflow/shared";
import { expectRejects } from "../../../../tests/expect-rejects";
import acpFixtures from "./fixtures/acp-agents.json";
import {
    extractLastSdkSessionConfig,
    extractLastSdkSessionUsage,
    extractOpenSdkProposedPlans,
    hasPriorNonSlashUserPrompt,
} from "../../session-lifecycle";
import { TaskStore } from "../../task-store";
import { parseAcpElicitationForm } from "../acp-elicitation";
import { AcpDriver, type AcpRpcClient, recordToolImages } from "../acp-driver";
import type { AcpNormalizedToolCall } from "../acp-protocol";
import type {
    JsonRpcExitInfo,
    JsonRpcRequestOptions,
    JsonRpcServerRequest,
    JsonRpcServerRequestResponder,
    JsonRpcStdioClientOptions,
} from "../jsonrpc-stdio";
import type {
    SdkDriverCallbacks,
    SdkDriverStartContext,
    SdkMediaSink,
    SdkPromptImage,
} from "../types";
import { createMediaStore, type MediaStore } from "../../media/media-store";
import { createToolImageSink, DISABLED_MEDIA_SINK } from "../../media/tool-images";

interface RecordedRpcCall {
    kind: "request" | "notify";
    method: string;
    params: unknown;
}

class FakeAcpRpcPeer implements AcpRpcClient {
    readonly pid = 42424;
    readonly startedAt = new Date().toISOString();
    stderrTail = "";
    readonly calls: RecordedRpcCall[] = [];
    readonly serverResponses: Array<{
        requestId: string | number;
        result?: unknown;
        error?: { code: number; message: string };
    }> = [];
    closeCalls: Array<{ force?: boolean }> = [];

    private readonly options: JsonRpcStdioClientOptions;
    private readonly exitListeners = new Set<(info: JsonRpcExitInfo) => void>();
    private readonly requestHandler: (
        method: string,
        params: unknown,
        peer: FakeAcpRpcPeer,
        opts?: JsonRpcRequestOptions,
    ) => unknown;
    private readonly notifyHandler?: (
        method: string,
        params: unknown,
        peer: FakeAcpRpcPeer,
    ) => void;

    constructor(
        options: JsonRpcStdioClientOptions,
        handlers: {
            onRequest: (
                method: string,
                params: unknown,
                peer: FakeAcpRpcPeer,
                opts?: JsonRpcRequestOptions,
            ) => unknown;
            onNotify?: (method: string, params: unknown, peer: FakeAcpRpcPeer) => void;
        },
    ) {
        this.options = options;
        this.requestHandler = handlers.onRequest;
        this.notifyHandler = handlers.onNotify;
        if (options.onExit) {
            this.exitListeners.add(options.onExit);
        }
    }

    async request<T = unknown>(
        method: string,
        params?: unknown,
        opts?: JsonRpcRequestOptions,
    ): Promise<T> {
        this.calls.push({ kind: "request", method, params });
        if (opts?.signal?.aborted) {
            throw new Error(`JSON-RPC request "${method}" was aborted`);
        }
        return (await this.requestHandler(method, params, this, opts)) as T;
    }

    async notify(method: string, params?: unknown): Promise<void> {
        this.calls.push({ kind: "notify", method, params });
        this.notifyHandler?.(method, params, this);
    }

    async close(opts?: { force?: boolean }): Promise<void> {
        this.closeCalls.push(opts ?? {});
    }

    onExit(cb: (info: JsonRpcExitInfo) => void): () => void {
        this.exitListeners.add(cb);
        return () => this.exitListeners.delete(cb);
    }

    hasPendingSignals(): boolean {
        return false;
    }

    async waitForPendingSignals(): Promise<void> {}

    emitNotification(method: string, params: unknown): void {
        this.options.onNotification?.(method, params);
    }

    async sendServerRequest(request: JsonRpcServerRequest): Promise<{
        result?: unknown;
        error?: { code: number; message: string };
    }> {
        return new Promise((resolve) => {
            let settled = false;
            const responder: JsonRpcServerRequestResponder = {
                get settled() {
                    return settled;
                },
                respond: async (result: unknown) => {
                    if (settled) return;
                    settled = true;
                    this.serverResponses.push({ requestId: request.id, result });
                    resolve({ result });
                },
                reject: async (code: number, message: string) => {
                    if (settled) return;
                    settled = true;
                    this.serverResponses.push({
                        requestId: request.id,
                        error: { code, message },
                    });
                    resolve({ error: { code, message } });
                },
            };
            void this.options.onServerRequest?.(request, responder);
        });
    }

    triggerExit(info: JsonRpcExitInfo): void {
        this.options.onProcessExit?.(info.exitCode);
        for (const cb of this.exitListeners) {
            cb(info);
        }
    }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() > deadline) {
            throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
        }
        await Bun.sleep(5);
    }
}

function makeStartCtx(overrides: Partial<SdkDriverStartContext> = {}): SdkDriverStartContext {
    return {
        sessionId: "sdk-sess-1",
        agentType: "opencode",
        cwd: "/tmp/workspace",
        env: { TASKFLOW_API_TOKEN: "scoped-token" },
        systemPrompt: "You are running inside Taskflow.",
        skillPath: "/tmp/taskflow-skills/taskflow-internal-api/SKILL.md",
        media: DISABLED_MEDIA_SINK,
        mcp: { url: "http://127.0.0.1:4123/api/mcp", authorization: "Bearer mcp-test" },
        htmlRenders: { take: () => null },
        ...overrides,
    };
}

describe("AcpDriver", () => {
    test("OpenCode v1: initialize -> session/new -> session/set_config_option without permission override", async () => {
        let capturedRpcOptions: JsonRpcStdioClientOptions | undefined;
        let peer!: FakeAcpRpcPeer;
        const writtenFiles: Array<{ prefix: string; content: string; dir?: string }> = [];
        const events: SdkStreamEvent[] = [];
        const nativeIds: string[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            baseEnv: () => ({ HOME: "/tmp/home", ELECTRON_RUN_AS_NODE: "1" }),
            writeInstructionFile: async (prefix, content, opts) => {
                writtenFiles.push({ prefix, content, dir: opts?.dir });
                if (opts?.filename) {
                    return `/tmp/taskflow-skills/${prefix}abc/${opts.filename}`;
                }
                return "/tmp/taskflow-skills/taskflow-agent-prompt-sdk-abc.md";
            },
            createRpcClient: (options) => {
                capturedRpcOptions = options;
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId: string; value: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.opencode.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        if (method === "session/prompt") {
                            const sessionId =
                                acpFixtures.agents.opencode.newSessionResult.sessionId;
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_thought_chunk",
                                    content: { type: "text", text: "Thinking..." },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "Hello " },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "world!" },
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        throw new Error(`Unexpected RPC method: ${method}`);
                    },
                });
                return peer;
            },
        });

        const callbacks: SdkDriverCallbacks = {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: (id) => nativeIds.push(id),
            onExit: () => {},
        };

        const handle = await driver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: {
                    type: "opencode",
                    model: "anthropic/claude-opus-5",
                    autoApprove: true,
                },
            }),
            callbacks,
        );

        // Verify stdio RPC setup & decoupled instruction file with NO permission override
        expect(capturedRpcOptions?.includeJsonRpcHeader).toBe(true);
        expect(capturedRpcOptions?.argv).toEqual(["/usr/local/bin/opencode", "acp"]);
        expect(capturedRpcOptions?.env?.ELECTRON_RUN_AS_NODE).toBeUndefined();
        expect(capturedRpcOptions?.env?.TASKFLOW_API_TOKEN).toBe("scoped-token");
        expect(writtenFiles).toHaveLength(2);
        const opencodeConfig = JSON.parse(
            capturedRpcOptions?.env?.OPENCODE_CONFIG_CONTENT ?? "{}",
        ) as {
            default_agent?: string;
            instructions?: string[];
            plugins?: string[];
            permission?: Record<string, unknown>;
            agent?: Record<string, unknown>;
        };
        expect(opencodeConfig.default_agent).toBe("build");
        expect(opencodeConfig.instructions).toEqual([
            "/tmp/taskflow-skills/taskflow-agent-prompt-sdk-abc.md",
        ]);
        // Loads Taskflow's permission.hook("evaluate") plugin so non-denied shell/edit/external_directory
        // calls ask via ACP without overriding explicit project or Plan-mode deny rules, and denies subagents.
        expect(opencodeConfig.plugins).toEqual([
            "/tmp/taskflow-skills/taskflow-opencode-approval-plugin-abc",
        ]);
        expect(writtenFiles[1]?.content).toContain('api.permission.hook("evaluate"');
        expect(opencodeConfig.permission).toEqual({ task: "deny" });
        expect(opencodeConfig.agent).toBeUndefined();

        expect(nativeIds).toEqual([acpFixtures.agents.opencode.newSessionResult.sessionId]);
        expect(peer.calls.map((c) => c.method)).toEqual([
            "initialize",
            "session/new",
            "session/set_config_option",
        ]);
        expect(peer.calls[2].params).toEqual({
            sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
            configId: "model",
            value: "anthropic/claude-opus-5",
        });

        // Live setConfig uses session/set_config_option with OpenCode's effort option ID.
        await handle.setConfig?.({ effort: "high" });
        expect(peer.calls[3]).toEqual({
            kind: "request",
            method: "session/set_config_option",
            params: {
                sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                configId: "effort",
                value: "high",
            },
        });

        // Send a prompt and verify streaming + completion.
        await handle.sendPrompt("Say hello");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));
        const completed = events.find((e) => e.type === "turn.completed");
        expect(completed).toBeDefined();
        if (completed?.type === "turn.completed") {
            expect(completed.status).toBe("completed");
        }
        const assistantFinal = [...events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.kind === "assistant_message");
        expect(
            assistantFinal?.type === "item.upsert" &&
                assistantFinal.item.kind === "assistant_message" &&
                assistantFinal.item.text,
        ).toBe("Hello world!");

        await handle.close();
    });

    test("v1 session/load sends mcpServers: [] and suppresses replay until the RPC response resolves", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        let resolveLoad!: (value: unknown) => void;
        const loadDeferred = new Promise<unknown>((resolve) => {
            resolveLoad = resolve;
        });

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: async (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/load") {
                            // Emit historical replayed updates BEFORE session/load resolves
                            peer.emitNotification("session/update", {
                                sessionId: "kimi-session-1",
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "OLD REPLAYED MESSAGE" },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: "kimi-session-1",
                                update: {
                                    sessionUpdate: "current_mode_update",
                                    currentModeId: "auto",
                                },
                            });
                            return loadDeferred;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.loadSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            peer.emitNotification("session/update", {
                                sessionId: "kimi-session-1",
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "LIVE REPLY" },
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        throw new Error(`Unexpected RPC method: ${method}`);
                    },
                });
                return peer;
            },
        });

        const startPromise = driver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: "kimi-session-1",
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // Wait a tick so session/load is in flight and replay updates have fired
        await Bun.sleep(20);
        // Replay chunk must NOT have produced any item events while session/load is still pending
        expect(events.some((e) => e.type === "item.upsert" || e.type === "item.delta")).toBe(false);

        // Emit another late replay chunk right before RPC resolves (proves no idle-gap timer ended suppression early)
        peer.emitNotification("session/update", {
            sessionId: "kimi-session-1",
            update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "LATE REPLAY CHUNK" },
            },
        });

        resolveLoad(acpFixtures.agents.kimi.loadSessionResult);
        const handle = await startPromise;

        // Verify session/load sent required mcpServers: []
        const loadCall = peer.calls.find((c) => c.method === "session/load");
        expect(loadCall?.params).toEqual({
            sessionId: "kimi-session-1",
            cwd: "/tmp/workspace",
            mcpServers: [
                {
                    name: "taskflow",
                    ...mcpBridgeCommand(),
                    env: [
                        { name: "TASKFLOW_MCP_URL", value: "http://127.0.0.1:4123/api/mcp" },
                        { name: "TASKFLOW_MCP_AUTHORIZATION", value: "Bearer mcp-test" },
                    ],
                },
            ],
        });

        // No replayed items leaked into events
        expect(events.some((e) => e.type === "item.upsert" || e.type === "item.delta")).toBe(false);

        // Live prompt after load resolves streams normally (and resumed session does not re-prepend <taskflow-context>)
        await handle.sendPrompt("Continue");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));
        const promptCall = peer.calls.find((c) => c.method === "session/prompt");
        expect(promptCall?.params).toEqual({
            sessionId: "kimi-session-1",
            prompt: [{ type: "text", text: "Continue" }],
        });
        const liveAssistant = events.find(
            (e) => e.type === "item.upsert" && e.item.kind === "assistant_message",
        );
        expect(
            liveAssistant?.type === "item.upsert" &&
                liveAssistant.item.kind === "assistant_message" &&
                liveAssistant.item.text,
        ).toBe("LIVE REPLY");

        await handle.close();
    });

    test("Kimi waits six minutes for a tool, unless the owner has set a limit", async () => {
        const limitFor = async (agentType: "kimi" | "opencode", env: Record<string, string>) => {
            let limit: string | undefined;
            const driver = new AcpDriver(agentType, {
                resolveExecutable: () => `/usr/local/bin/${agentType}`,
                buildPath: () => "/usr/local/bin",
                baseEnv: () => env,
                writeInstructionFile: async () => "/tmp/taskflow/index.js",
                createRpcClient: (options) => {
                    limit = options.env?.KIMI_MCP_TOOL_TIMEOUT_MS;
                    return new FakeAcpRpcPeer(options, {
                        onRequest: (method) =>
                            method === "initialize"
                                ? acpFixtures.agents[agentType].initializeResult
                                : acpFixtures.agents[agentType].newSessionResult,
                    });
                },
            });
            const handle = await driver.start(makeStartCtx({ agentType }), {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            });
            await handle.close();
            return limit;
        };
        expect(await limitFor("kimi", {})).toBe("360000");
        expect(await limitFor("kimi", { KIMI_MCP_TOOL_TIMEOUT_MS: "900000" })).toBe("900000");
        expect(await limitFor("opencode", {})).toBeUndefined();
    });

    test("only the start may be given more time than the driver's own limit", async () => {
        const limits: Array<[string, number | undefined]> = [];
        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, _params, _peer, opts) => {
                        limits.push([method, opts?.timeoutMs]);
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        return acpFixtures.agents.kimi.newSessionResult;
                    },
                }),
        });
        const handle = await driver.start(
            makeStartCtx({ agentType: "kimi", startTimeoutMs: 60_000 }),
            { onEvent: () => {}, onNativeSessionId: () => {}, onExit: () => {} },
        );
        expect(limits.length).toBeGreaterThan(1);
        expect(limits.every(([, limit]) => limit === 60_000)).toBe(true);
        limits.length = 0;
        await handle.setConfig?.({ permissionMode: "auto" });
        expect(limits.length).toBeGreaterThan(0);
        expect(limits.every(([, limit]) => limit === 20_000)).toBe(true);
        await handle.close();
    });

    test("v2 session/resume suppresses isReplay and turns complete when state_update idle arrives before OR after prompt ack (with or without stopReason)", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        let promptCallCount = 0;

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: async (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            // Agent emits a replayed notification with _meta.isReplay: true
                            peer.emitNotification("session/update", {
                                sessionId: "v2-session-1",
                                _meta: { isReplay: true },
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "DO NOT DUPLICATE" },
                                },
                            });
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            promptCallCount += 1;
                            if (promptCallCount === 1) {
                                // Case 1: state_update { state: "idle" } WITHOUT stopReason arrives BEFORE prompt RPC ack!
                                peer.emitNotification("session/update", {
                                    sessionId: "v2-session-1",
                                    update: {
                                        sessionUpdate: "agent_message_chunk",
                                        content: { type: "text", text: "Turn 1 fast" },
                                    },
                                });
                                peer.emitNotification("session/update", {
                                    sessionId: "v2-session-1",
                                    update: {
                                        sessionUpdate: "state_update",
                                        state: "idle",
                                    },
                                });
                                return {};
                            }
                            // Case 2: prompt RPC ack arrives first, then state_update { state: "idle", stopReason: "end_turn" } arrives AFTER!
                            queueMicrotask(() => {
                                peer.emitNotification("session/update", {
                                    sessionId: "v2-session-1",
                                    update: {
                                        sessionUpdate: "agent_message_chunk",
                                        content: { type: "text", text: "Turn 2 async" },
                                    },
                                });
                                peer.emitNotification("session/update", {
                                    sessionId: "v2-session-1",
                                    update: {
                                        sessionUpdate: "state_update",
                                        state: "idle",
                                        stopReason: "end_turn",
                                        usage: { inputTokens: 10, outputTokens: 5 },
                                    },
                                });
                            });
                            return {};
                        }
                        throw new Error(`Unexpected RPC method: ${method}`);
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: "v2-session-1",
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        expect(peer.calls.some((c) => c.method === "session/resume")).toBe(true);
        expect(peer.calls.some((c) => c.method === "session/load")).toBe(false);
        expect(
            events.some(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "assistant_message" &&
                    e.item.text.includes("DO NOT DUPLICATE"),
            ),
        ).toBe(false);

        await handle.sendPrompt("First v2 prompt");
        await handle.sendPrompt("Second v2 prompt");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);

        const completions = events.filter((e) => e.type === "turn.completed");
        expect(completions).toHaveLength(2);
        expect(completions[0].type === "turn.completed" && completions[0].status).toBe("completed");
        expect(completions[1].type === "turn.completed" && completions[1].status).toBe("completed");
        expect(completions[1].type === "turn.completed" && completions[1].usage).toEqual({
            inputTokens: 10,
            outputTokens: 5,
        });

        await handle.close();
    });

    test("session/request_permission enforces workspace containment under autoApprove and preserves opaque optionIds", async () => {
        const parent = await mkdtemp(join(tmpdir(), "taskflow-acp-perm-"));
        const ws = join(parent, "ws");
        const outside = join(parent, "outside");
        await mkdir(ws, { recursive: true });
        await mkdir(outside, { recursive: true });
        await symlink(outside, join(ws, "escape"));

        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        try {
            const driver = new AcpDriver("opencode", {
                resolveExecutable: () => "/usr/local/bin/opencode",
                buildPath: () => "/usr/local/bin",
                writeInstructionFile: async () => join(parent, "prompt.md"),
                createRpcClient: (options) => {
                    peer = new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") {
                                return acpFixtures.agents.opencode.initializeResult;
                            }
                            if (method === "session/new") {
                                return acpFixtures.agents.opencode.newSessionResult;
                            }
                            return {};
                        },
                    });
                    return peer;
                },
            });

            const handle = await driver.start(
                makeStartCtx({
                    agentType: "opencode",
                    cwd: ws,
                    agentOptions: { type: "opencode", autoApprove: true },
                }),
                {
                    onEvent: (ev) => events.push(ev),
                    onNativeSessionId: () => {},
                    onExit: () => {},
                },
            );

            const sessionId = acpFixtures.agents.opencode.newSessionResult.sessionId;

            // 1. Inside-workspace path with autoApprove: true -> auto-approved with allow_once optionId
            const insideResp = await peer.sendServerRequest({
                id: 101,
                method: "session/request_permission",
                params: {
                    sessionId,
                    toolCall: {
                        toolCallId: "tc-in",
                        title: "Edit src/ok.ts",
                        kind: "edit",
                        locations: [{ path: "src/ok.ts" }],
                    },
                    options: [
                        { optionId: "op-once", name: "Allow once", kind: "allow_once" },
                        { optionId: "op-always", name: "Always", kind: "allow_always" },
                        { optionId: "op-reject", name: "Deny", kind: "reject_once" },
                    ],
                },
            });
            expect(insideResp.result).toEqual({
                outcome: { outcome: "selected", optionId: "op-once" },
            });
            expect(events.filter((e) => e.type === "request.opened")).toHaveLength(0);

            // 2. Out-of-workspace path (via symlink) even with autoApprove: true -> MUST prompt user!
            const outsidePromise = peer.sendServerRequest({
                id: 102,
                method: "session/request_permission",
                params: {
                    sessionId,
                    toolCall: {
                        toolCallId: "tc-out",
                        title: "Edit escape/secret.txt",
                        kind: "edit",
                        locations: [{ path: "escape/secret.txt" }],
                    },
                    options: [
                        { optionId: "op-once-2", name: "Allow once", kind: "allow_once" },
                        { optionId: "op-always-2", name: "Always", kind: "allow_always" },
                        { optionId: "op-reject-2", name: "Deny", kind: "reject_once" },
                    ],
                },
            });
            await waitFor(() => events.some((e) => e.type === "request.opened"));
            const opened1 = events.find((e) => e.type === "request.opened");
            expect(opened1?.type).toBe("request.opened");
            if (opened1?.type === "request.opened" && opened1.request.kind === "approval") {
                // OpenCode SDK hides `allow_always` when `allow_once` is available because
                // Taskflow's approval hook enforces confirmation on non-denied actions.
                expect(opened1.request.options).toEqual(["allow_once", "deny"]);
                await handle.respondRequest({
                    requestId: opened1.request.requestId,
                    decision: "allow_once",
                });
            }
            const outsideResp = await outsidePromise;
            expect(outsideResp.result).toEqual({
                outcome: { outcome: "selected", optionId: "op-once-2" },
            });

            // 3. Path-unknown request (e.g. shell command with no file path) even with autoApprove: true -> MUST prompt user!
            const unknownPromise = peer.sendServerRequest({
                id: 103,
                method: "session/request_permission",
                params: {
                    sessionId,
                    toolCall: {
                        toolCallId: "tc-cmd",
                        title: "Run rm -rf /tmp/foo",
                        kind: "execute",
                        rawInput: { command: "rm -rf /tmp/foo" },
                    },
                    options: [
                        { optionId: "op-once-3", name: "Allow once", kind: "allow_once" },
                        { optionId: "op-reject-3", name: "Deny", kind: "reject_once" },
                    ],
                },
            });
            await waitFor(() => events.filter((e) => e.type === "request.opened").length === 2);
            const openedEvents = events.filter((e) => e.type === "request.opened");
            expect(openedEvents).toHaveLength(2);
            const opened2 = openedEvents[1];
            if (opened2?.type === "request.opened" && opened2.request.kind === "approval") {
                await handle.respondRequest({
                    requestId: opened2.request.requestId,
                    decision: "deny",
                });
            }
            const unknownResp = await unknownPromise;
            expect(unknownResp.result).toEqual({
                outcome: { outcome: "selected", optionId: "op-reject-3" },
            });

            await handle.close();
        } finally {
            await rm(parent, { recursive: true, force: true });
        }
    });

    test("Antigravity uses native systemPrompt.append meta and splits combined model+effort IDs", async () => {
        let peer!: FakeAcpRpcPeer;
        const driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.antigravity.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        return { stopReason: "end_turn" };
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: {
                    type: "antigravity",
                    model: "gemini-4-neon-xhigh",
                    mode: "manual",
                },
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        const newCall = peer.calls.find((c) => c.method === "session/new");
        expect(newCall?.params).toEqual({
            cwd: "/tmp/workspace",
            mcpServers: [
                {
                    type: "http",
                    name: "taskflow",
                    url: "http://127.0.0.1:4123/api/mcp",
                    headers: [{ name: "Authorization", value: "Bearer mcp-test" }],
                },
            ],
            _meta: {
                antigravity: {
                    systemPrompt: { append: "You are running inside Taskflow." },
                },
            },
        });

        const configCalls = peer.calls.filter((c) => c.method === "session/set_config_option");
        expect(configCalls.map((c) => c.params)).toEqual([
            {
                sessionId: acpFixtures.agents.antigravity.newSessionResult.sessionId,
                configId: "model",
                value: "gemini-4-neon",
            },
            {
                sessionId: acpFixtures.agents.antigravity.newSessionResult.sessionId,
                configId: "thought_level",
                value: "xhigh",
            },
            {
                sessionId: acpFixtures.agents.antigravity.newSessionResult.sessionId,
                configId: "mode",
                value: "default",
            },
        ]);

        // Native system prompt was injected via _meta, so first prompt does NOT prepend <taskflow-context>
        await handle.sendPrompt("Hello agy");
        await waitFor(() => peer.calls.some((c) => c.method === "session/prompt"));
        const promptCall = peer.calls.find((c) => c.method === "session/prompt");
        expect(promptCall?.params).toEqual({
            sessionId: acpFixtures.agents.antigravity.newSessionResult.sessionId,
            prompt: [{ type: "text", text: "Hello agy" }],
        });

        await handle.close();
    });

    test("session/cancel graceful interrupt and force: true teardown", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const exits: Array<{ code: number; error?: string }> = [];
        let processExitCount = 0;
        let resolvePrompt!: (val: unknown) => void;

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 200,
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return new Promise((resolve) => {
                                resolvePrompt = resolve;
                            });
                        }
                        return {};
                    },
                    onNotify: (method) => {
                        if (method === "session/cancel") {
                            resolvePrompt?.({ stopReason: "cancelled" });
                        }
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onProcessExit: () => {
                processExitCount += 1;
            },
            onExit: (code, error) => exits.push({ code, error }),
        });

        // Fresh Kimi session prepends <taskflow-context> on the first prompt
        await handle.sendPrompt("Long task");
        await waitFor(() => peer.calls.some((c) => c.method === "session/prompt"));
        const promptCall = peer.calls.find((c) => c.method === "session/prompt");
        const promptParams = promptCall?.params as { prompt: Array<{ text: string }> } | undefined;
        expect(promptParams?.prompt[0]?.text).toContain("<taskflow-context>");

        // Graceful interrupt sends session/cancel and settles the turn as interrupted
        await handle.interrupt();
        await waitFor(() => events.some((e) => e.type === "turn.completed"));
        expect(peer.calls.some((c) => c.kind === "notify" && c.method === "session/cancel")).toBe(
            true,
        );
        const turnDone = events.find((e) => e.type === "turn.completed");
        expect(turnDone?.type === "turn.completed" && turnDone.status).toBe("interrupted");

        // Force interrupt calls rpc.close({ force: true }), onProcessExit, and onExit
        await handle.interrupt({ force: true });
        expect(peer.closeCalls).toEqual([{ force: true }]);
        expect(processExitCount).toBe(1);
        expect(exits).toEqual([{ code: 0, error: undefined }]);
    });

    test("throws a clear error when resume is requested on an agent advertising neither v2 resume nor v1 loadSession", async () => {
        let peer!: FakeAcpRpcPeer;
        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return {
                                protocolVersion: 1,
                                agentInfo: { name: "NoResume", version: "1.0.0" },
                                agentCapabilities: { loadSession: false },
                            };
                        }
                        throw new Error(`Unexpected RPC method: ${method}`);
                    },
                });
                return peer;
            },
        });

        await expectRejects(
            driver.start(
                makeStartCtx({
                    agentType: "opencode",
                    resumeNativeSessionId: "old-session",
                }),
                {
                    onEvent: () => {},
                    onNativeSessionId: () => {},
                    onExit: () => {},
                },
            ),
            "does not support resuming sessions",
        );
        expect(peer.closeCalls).toEqual([{ force: true }]);
    });

    test("Antigravity honors sandbox flag and keeps auto/accept-edits behind native default mode", async () => {
        const spawnedArgvs: string[][] = [];
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                spawnedArgvs.push(options.argv);
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.antigravity.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: {
                    type: "antigravity",
                    sandbox: true,
                    mode: "auto",
                },
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // Sandbox flag passed to `agy acp`
        expect(spawnedArgvs[0]).toEqual(["/usr/local/bin/agy", "acp", "--sandbox"]);
        // Native mode kept at "default" so `agy` never bypasses `session/request_permission`
        const startupModeCall = peer.calls.find(
            (c) =>
                c.method === "session/set_config_option" &&
                (c.params as { configId?: string }).configId === "mode",
        );
        expect((startupModeCall?.params as { value?: string } | undefined)?.value).toBe("default");

        // Runtime mode switch to accept-edits also stays in native "default"
        await handle.setConfig?.({ mode: "accept-edits" });
        const modeCalls = peer.calls.filter(
            (c) =>
                c.method === "session/set_config_option" &&
                (c.params as { configId?: string }).configId === "mode",
        );
        expect(modeCalls.map((c) => (c.params as { value?: string }).value)).toEqual([
            "default",
            "default",
        ]);

        // Plan mode IS forwarded natively as "plan"
        await handle.setConfig?.({ mode: "plan" });
        const allModeCalls = peer.calls.filter(
            (c) =>
                c.method === "session/set_config_option" &&
                (c.params as { configId?: string }).configId === "mode",
        );
        expect((allModeCalls[2]?.params as { value?: string } | undefined)?.value).toBe("plan");
        await handle.close();

        // Explicit sandbox: false passes --sandbox=false
        const handleNoSandbox = await driver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: { type: "antigravity", sandbox: false },
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        expect(spawnedArgvs[1]).toEqual(["/usr/local/bin/agy", "acp", "--sandbox=false"]);
        await handleNoSandbox.close();
    });

    test("sendPrompt returns without blocking on long turns, and close() emits final tool and turn.completed events", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            const sessionId =
                                acpFixtures.agents.opencode.newSessionResult.sessionId;
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-long-1",
                                    title: "Run long command",
                                    kind: "execute",
                                    status: "in_progress",
                                    rawInput: { command: "sleep 60" },
                                },
                            });
                            // Never resolves on its own (simulating a long turn / approval wait).
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        // sendPrompt must resolve immediately even though session/prompt never settles.
        await handle.sendPrompt("Run long command");
        await waitFor(() =>
            events.some((e) => e.type === "item.upsert" && e.item.kind === "command_execution"),
        );

        // Closing mid-turn must still emit the settled tool status and turn.completed before suppressing output.
        await handle.close();

        const cmdUpserts = events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "command_execution",
        );
        expect(cmdUpserts.length).toBeGreaterThanOrEqual(2);
        const finalCmd = cmdUpserts[cmdUpserts.length - 1];
        expect(
            finalCmd?.type === "item.upsert" &&
                finalCmd.item.kind === "command_execution" &&
                finalCmd.item.status,
        ).toBe("failed");

        const turnDone = events.find((e) => e.type === "turn.completed");
        expect(turnDone?.type === "turn.completed" && turnDone.status).toBe("interrupted");
    });

    test("preserves separate assistant messages with distinct messageIds in one turn and settles all at turn end", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            const sessionId =
                                acpFixtures.agents.opencode.newSessionResult.sessionId;
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    messageId: "m1",
                                    content: { type: "text", text: "First part" },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    messageId: "m2",
                                    content: { type: "text", text: "Second " },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message",
                                    messageId: "m2",
                                    content: [{ type: "text", text: "Second complete" }],
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await handle.sendPrompt("Two messages");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const finalById = new Map<string, { text: string; streaming: boolean }>();
        for (const ev of events) {
            if (ev.type === "item.upsert" && ev.item.kind === "assistant_message") {
                finalById.set(ev.item.id, { text: ev.item.text, streaming: ev.item.streaming });
            }
        }
        expect(finalById.size).toBe(2);
        const values = [...finalById.values()];
        expect(values).toContainEqual({ text: "First part", streaming: false });
        expect(values).toContainEqual({ text: "Second complete", streaming: false });

        await handle.close();
    });

    test("injects <taskflow-context> on first prompt after an empty Kimi resume (resumeHasPriorTurns: false)", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/load") {
                            return acpFixtures.agents.kimi.loadSessionResult;
                        }
                        if (method === "session/prompt") {
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: "kimi-session-1",
                resumeHasPriorTurns: false,
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        await handle.sendPrompt("First real prompt");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const promptCall = peer.calls.find((c) => c.method === "session/prompt");
        const promptParams = promptCall?.params as { prompt: Array<{ text: string }> } | undefined;
        expect(promptParams?.prompt[0]?.text).toContain("<taskflow-context>");
        expect(promptParams?.prompt[0]?.text).toContain("First real prompt");

        await handle.close();
    });

    test("Antigravity custom setConfig.options mode routes through workspace approval guard", async () => {
        let peer!: FakeAcpRpcPeer;
        const driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.antigravity.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: () => {},
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await handle.setConfig?.({ options: { mode: "auto" } });
        const modeCall = peer.calls.find(
            (c) =>
                c.method === "session/set_config_option" &&
                (c.params as { configId?: string }).configId === "mode",
        );
        expect((modeCall?.params as { value?: string } | undefined)?.value).toBe("default");
        await handle.close();
    });

    test("workspace auto-approval checks streamed tool_call_content_chunk diff paths and never auto-grants allow_always", async () => {
        const parent = await mkdtemp(join(tmpdir(), "taskflow-acp-r2-"));
        const ws = join(parent, "ws");
        const outside = join(parent, "outside");
        await mkdir(ws, { recursive: true });
        await mkdir(outside, { recursive: true });
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        try {
            const driver = new AcpDriver("opencode", {
                resolveExecutable: () => "/usr/local/bin/opencode",
                buildPath: () => "/usr/local/bin",
                writeInstructionFile: async () => join(parent, "prompt.md"),
                createRpcClient: (options) => {
                    peer = new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") {
                                return acpFixtures.agents.opencode.initializeResult;
                            }
                            if (method === "session/new") {
                                return acpFixtures.agents.opencode.newSessionResult;
                            }
                            if (method === "session/prompt") {
                                return new Promise(() => {});
                            }
                            return {};
                        },
                    });
                    return peer;
                },
            });

            const handle = await driver.start(
                makeStartCtx({
                    agentType: "opencode",
                    cwd: ws,
                    agentOptions: { type: "opencode", autoApprove: true },
                }),
                {
                    onEvent: (ev) => events.push(ev),
                    onNativeSessionId: () => {},
                    onExit: () => {},
                },
            );

            const sessionId = acpFixtures.agents.opencode.newSessionResult.sessionId;
            await handle.sendPrompt("Edit files");
            await waitFor(() => peer.calls.some((c) => c.method === "session/prompt"));

            // Initial tool_call only names an inside-workspace file
            peer.emitNotification("session/update", {
                sessionId,
                update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tc-stream-diff",
                    title: "Patch files",
                    kind: "edit",
                    locations: [{ path: "src/inside.ts" }],
                },
            });
            // Streamed content chunk adds an outside-workspace diff path
            peer.emitNotification("session/update", {
                sessionId,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-stream-diff",
                    content: {
                        type: "diff",
                        path: join(outside, "escaped.ts"),
                        oldText: "a",
                        newText: "b",
                    },
                },
            });

            // Permission request referencing tc-stream-diff MUST prompt user!
            const perm1Promise = peer.sendServerRequest({
                id: 201,
                method: "session/request_permission",
                params: {
                    sessionId,
                    toolCall: { toolCallId: "tc-stream-diff" },
                    options: [
                        { optionId: "once-1", name: "Allow once", kind: "allow_once" },
                        { optionId: "deny-1", name: "Deny", kind: "reject_once" },
                    ],
                },
            });
            await waitFor(() => events.filter((e) => e.type === "request.opened").length === 1);
            const req1 = events.find((e) => e.type === "request.opened");
            if (req1?.type === "request.opened") {
                await handle.respondRequest({
                    requestId: req1.request.requestId,
                    decision: "deny",
                });
            }
            expect((await perm1Promise).result).toEqual({
                outcome: { outcome: "selected", optionId: "deny-1" },
            });

            // Inside-workspace edit where peer ONLY offers allow_always (no allow_once) MUST prompt user!
            const perm2Promise = peer.sendServerRequest({
                id: 202,
                method: "session/request_permission",
                params: {
                    sessionId,
                    toolCall: {
                        toolCallId: "tc-always-only",
                        title: "Edit src/inside.ts",
                        kind: "edit",
                        locations: [{ path: "src/inside.ts" }],
                    },
                    options: [
                        { optionId: "always-only", name: "Always allow", kind: "allow_always" },
                        { optionId: "deny-2", name: "Deny", kind: "reject_once" },
                    ],
                },
            });
            await waitFor(() => events.filter((e) => e.type === "request.opened").length === 2);
            const req2 = events.filter((e) => e.type === "request.opened")[1];
            if (req2?.type === "request.opened") {
                await handle.respondRequest({
                    requestId: req2.request.requestId,
                    decision: "allow_always",
                });
            }
            expect((await perm2Promise).result).toEqual({
                outcome: { outcome: "selected", optionId: "always-only" },
            });

            await handle.close();
        } finally {
            await rm(parent, { recursive: true, force: true });
        }
    });

    test("scopes plan item IDs per turn, preserves resume-notified configOptions, and marks cancelled v2 idle turns interrupted", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        let turnNum = 0;

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            // Peer announces configOptions via notification and omits them in RPC response
                            peer.emitNotification("session/update", {
                                sessionId: "v2-session-1",
                                update: {
                                    sessionUpdate: "config_option_update",
                                    configOptions: acpFixtures.acpV2.newSessionResult.configOptions,
                                },
                            });
                            return {};
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions: acpFixtures.acpV2.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            turnNum += 1;
                            peer.emitNotification("session/update", {
                                sessionId: "v2-session-1",
                                update: {
                                    sessionUpdate: "plan",
                                    entries: [
                                        { content: `Step for turn ${turnNum}`, status: "pending" },
                                    ],
                                },
                            });
                            if (turnNum <= 2) {
                                peer.emitNotification("session/update", {
                                    sessionId: "v2-session-1",
                                    update: { sessionUpdate: "state_update", state: "idle" },
                                });
                            }
                            return {};
                        }
                        return {};
                    },
                    onNotify: (method) => {
                        if (method === "session/cancel") {
                            // v2 peer signals idle WITHOUT stopReason after session/cancel
                            peer.emitNotification("session/update", {
                                sessionId: "v2-session-1",
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                        }
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: "v2-session-1",
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // Notification-supplied configOptions survived empty session/resume response
        await handle.setConfig?.({ model: "v2-model-pro" });
        expect(peer.calls.some((c) => c.method === "session/set_config_option")).toBe(true);

        // Two turns emitting legacy `plan` get distinct item IDs
        await handle.sendPrompt("Turn 1");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 1);
        await handle.sendPrompt("Turn 2");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);

        const planIds = new Set(
            events
                .filter((e) => e.type === "item.upsert" && e.item.kind === "todo_list")
                .map((e) => (e.type === "item.upsert" ? e.item.id : "")),
        );
        expect(planIds.size).toBe(2);

        // Turn 3 cancelled via session/cancel -> idle without stopReason -> status: "interrupted"
        await handle.sendPrompt("Turn 3 cancel me");
        await waitFor(() => peer.calls.filter((c) => c.method === "session/prompt").length === 3);
        await handle.interrupt();
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 3);

        const thirdCompletion = events.filter((e) => e.type === "turn.completed")[2];
        expect(thirdCompletion?.type === "turn.completed" && thirdCompletion.status).toBe(
            "interrupted",
        );

        await handle.close();
    });

    test("Kimi keeps auto mode behind workspace guard across launch, setConfig.mode, and setConfig.options", async () => {
        let peer!: FakeAcpRpcPeer;
        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "kimi",
                agentOptions: { type: "kimi", permissionMode: "auto" },
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        await handle.setConfig?.({ mode: "auto" });
        await handle.setConfig?.({ options: { mode: "auto" } });
        await handle.setConfig?.({ mode: "plan" });

        const modeCalls = peer.calls
            .filter(
                (c) =>
                    c.method === "session/set_config_option" &&
                    (c.params as { configId?: string }).configId === "mode",
            )
            .map((c) => (c.params as { value?: string }).value);
        // Launch + setConfig.mode("auto") + setConfig.options.mode("auto") ALL send native "default"; plan sends "plan"
        expect(modeCalls).toEqual(["default", "default", "default", "plan"]);

        await handle.close();
    });

    test("Kimi AskUserQuestion emits user_input request with question text and choices and returns selected opaque optionId", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        // Even under yolo (bypass), AskUserQuestion must NOT be auto-approved
        const handle = await driver.start(
            makeStartCtx({
                agentType: "kimi",
                agentOptions: { type: "kimi", permissionMode: "yolo" },
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        const questionPromise = peer.sendServerRequest({
            id: 301,
            method: "session/request_permission",
            params: acpFixtures.agents.kimi.askUserQuestionRequestSample,
        });

        await waitFor(() => events.some((e) => e.type === "request.opened"));
        const opened = events.find((e) => e.type === "request.opened");
        expect(opened?.type).toBe("request.opened");
        if (opened?.type === "request.opened") {
            expect(opened.request.kind).toBe("user_input");
            if (opened.request.kind === "user_input") {
                expect(opened.request.questions).toHaveLength(1);
                expect(opened.request.questions[0]?.question).toBe("Which database should we use?");
                expect(opened.request.questions[0]?.options).toEqual([
                    { label: "SQLite", value: "q0_opt_0" },
                    { label: "Postgres", value: "q0_opt_1" },
                ]);
                await handle.respondRequest({
                    requestId: opened.request.requestId,
                    answers: { [opened.request.questions[0].id]: "q0_opt_1" },
                });
            }
        }
        expect((await questionPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "q0_opt_1" },
        });

        await handle.close();
    });

    test("cancels permission request whose async workspace check finishes after session/cancel", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        let resolveWorkspaceCheck!: (inside: boolean) => void;
        let resolvePrompt!: (val: unknown) => void;

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            isPathInsideWorkspace: () =>
                new Promise<boolean>((resolve) => {
                    resolveWorkspaceCheck = resolve;
                }),
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return new Promise((resolve) => {
                                resolvePrompt = resolve;
                            });
                        }
                        return {};
                    },
                    onNotify: (method) => {
                        if (method === "session/cancel") {
                            resolvePrompt?.({ stopReason: "cancelled" });
                        }
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: { type: "opencode", autoApprove: true },
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        await handle.sendPrompt("Edit file");
        await waitFor(() => peer.calls.some((c) => c.method === "session/prompt"));

        // Start permission request whose workspace check hangs asynchronously
        const permPromise = peer.sendServerRequest({
            id: 401,
            method: "session/request_permission",
            params: acpFixtures.agents.opencode.permissionRequestSample,
        });
        await Bun.sleep(10);

        // Interrupt while workspace check is still in flight
        await handle.interrupt();
        // Now complete workspace check as outside workspace
        resolveWorkspaceCheck(false);

        const permResp = await permPromise;
        expect(permResp.result).toEqual({ outcome: { outcome: "cancelled" } });
        expect(events.some((e) => e.type === "request.opened")).toBe(false);

        await handle.close();
    });

    test("preserves chronological message order around tool calls for ID-less ACP v1 chunks", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            const sessionId =
                                acpFixtures.agents.opencode.newSessionResult.sessionId;
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "Let me check..." },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-order-1",
                                    title: "Read file",
                                    kind: "read",
                                    status: "completed",
                                    locations: [{ path: "src/a.ts" }],
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "All done!" },
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await handle.sendPrompt("Check file");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        // Collect unique item IDs in order of first appearance (excluding user_message)
        const order: Array<{ kind: string; id: string; text?: string }> = [];
        const seen = new Set<string>();
        for (const ev of events) {
            if (
                ev.type === "item.upsert" &&
                ev.item.kind !== "user_message" &&
                !seen.has(ev.item.id)
            ) {
                seen.add(ev.item.id);
                order.push({
                    kind: ev.item.kind,
                    id: ev.item.id,
                    ...(ev.item.kind === "assistant_message" ? { text: ev.item.text } : {}),
                });
            }
        }
        expect(order.map((o) => o.kind)).toEqual([
            "assistant_message",
            "file_read",
            "assistant_message",
        ]);
        expect(order[0]?.text).toBe("Let me check...");
        expect(order[2]?.text).toBe("All done!");
        expect(order[0]?.id).not.toBe(order[2]?.id);

        await handle.close();
    });

    test("rejects Antigravity SDK launch with remoteControl enabled instead of silently ignoring it", async () => {
        const driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
        });

        await expectRejects(
            driver.start(
                makeStartCtx({
                    agentType: "antigravity",
                    agentOptions: { type: "antigravity", remoteControl: true },
                }),
                {
                    onEvent: () => {},
                    onNativeSessionId: () => {},
                    onExit: () => {},
                },
            ),
            "Remote Control",
        );
    });

    test("default Kimi launch explicitly sets native default mode, and ExitPlanMode renders proposed_plan with distinct choices", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        // Omit permissionMode (Taskflow default Manual)
        const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        // Explicitly enforced native "default" mode before accepting prompts
        const modeCall = peer.calls.find(
            (c) =>
                c.method === "session/set_config_option" &&
                (c.params as { configId?: string }).configId === "mode",
        );
        expect((modeCall?.params as { value?: string } | undefined)?.value).toBe("default");

        // ExitPlanMode emits proposed_plan item BEFORE opening user_input with distinct Revise / Reject and Exit
        const planPromise = peer.sendServerRequest({
            id: 501,
            method: "session/request_permission",
            params: {
                sessionId: acpFixtures.agents.kimi.newSessionResult.sessionId,
                toolCall: {
                    toolCallId: "turn1:exit-plan",
                    title: "ExitPlanMode",
                    content: [
                        {
                            type: "content",
                            content: { type: "text", text: "# Proposed Plan\n- Step A\n- Step B" },
                        },
                    ],
                },
                options: [
                    { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
                    { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
                    {
                        optionId: "plan_reject_and_exit",
                        name: "Reject and Exit",
                        kind: "reject_once",
                    },
                ],
            },
        });

        await waitFor(() => events.some((e) => e.type === "request.opened"));
        const planIdx = events.findIndex(
            (e) => e.type === "item.upsert" && e.item.kind === "proposed_plan",
        );
        const reqIdx = events.findIndex((e) => e.type === "request.opened");
        expect(planIdx).toBeGreaterThanOrEqual(0);
        expect(planIdx).toBeLessThan(reqIdx);

        const planEvent = events[planIdx];
        expect(
            planEvent?.type === "item.upsert" &&
                planEvent.item.kind === "proposed_plan" &&
                planEvent.item.markdown,
        ).toBe("# Proposed Plan\n- Step A\n- Step B");

        const reqEvent = events[reqIdx];
        if (reqEvent?.type === "request.opened" && reqEvent.request.kind === "user_input") {
            expect(reqEvent.request.questions[0]?.options).toEqual([
                { label: "Approve", value: "plan_approve" },
                { label: "Revise", value: "plan_revise" },
                { label: "Reject and Exit", value: "plan_reject_and_exit" },
            ]);
            await handle.respondRequest({
                requestId: reqEvent.request.requestId,
                answers: { [reqEvent.request.questions[0].id]: "plan_revise" },
            });
        }

        expect((await planPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "plan_revise" },
        });
        const settledPlan = [...events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.kind === "proposed_plan");
        expect(
            settledPlan?.type === "item.upsert" &&
                settledPlan.item.kind === "proposed_plan" &&
                settledPlan.item.status,
        ).toBe("rejected");

        await handle.close();
    });

    test("preserves OpenCode cumulative totalCostUsd from usage_update when session/prompt resolves without cost", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            const sessionId =
                                acpFixtures.agents.opencode.newSessionResult.sessionId;
                            peer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "usage_update",
                                    used: 500,
                                    size: 200000,
                                    cost: { amount: 0.042, currency: "USD" },
                                },
                            });
                            return {
                                stopReason: "end_turn",
                                usage: { inputTokens: 120, outputTokens: 80 },
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await handle.sendPrompt("Compute");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const doneIdx = events.findIndex((e) => e.type === "turn.completed");
        const preTurnSessionUsage = events
            .slice(0, doneIdx)
            .find((e) => e.type === "session.usage");
        // Context occupancy (`used: 500`) must NOT leak into `inputTokens`
        expect(preTurnSessionUsage?.type === "session.usage" && preTurnSessionUsage.usage).toEqual({
            totalCostUsd: 0.042,
            contextTokens: 500,
            contextWindowTokens: 200_000,
        });
        const done = events[doneIdx];
        // Per-turn usage carries only the turn's own token counts (NOT cumulative session cost)
        expect(done?.type === "turn.completed" && done.usage).toEqual({
            inputTokens: 120,
            outputTokens: 80,
        });
        // Cumulative session cost is emitted via session.usage AFTER turn.completed
        const postTurnSessionUsage = events
            .slice(doneIdx + 1)
            .find((e) => e.type === "session.usage");
        expect(
            postTurnSessionUsage?.type === "session.usage" && postTurnSessionUsage.usage,
        ).toEqual({
            inputTokens: 120,
            outputTokens: 80,
            totalCostUsd: 0.042,
            contextTokens: 500,
            contextWindowTokens: 200_000,
        });

        await handle.close();
    });

    test("requires user confirmation for shell execute requests even when locations contains workspace cwd", async () => {
        const ws = await mkdtemp(join(tmpdir(), "taskflow-acp-shell-"));
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        try {
            const driver = new AcpDriver("opencode", {
                resolveExecutable: () => "/usr/local/bin/opencode",
                buildPath: () => "/usr/local/bin",
                writeInstructionFile: async () => join(ws, "prompt.md"),
                createRpcClient: (options) => {
                    peer = new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") {
                                return acpFixtures.agents.opencode.initializeResult;
                            }
                            if (method === "session/new") {
                                return acpFixtures.agents.opencode.newSessionResult;
                            }
                            return {};
                        },
                    });
                    return peer;
                },
            });

            const handle = await driver.start(
                makeStartCtx({
                    agentType: "opencode",
                    cwd: ws,
                    agentOptions: { type: "opencode", autoApprove: true },
                }),
                {
                    onEvent: (ev) => events.push(ev),
                    onNativeSessionId: () => {},
                    onExit: () => {},
                },
            );

            // OpenCode reports the shell command's cwd in `toolCall.locations`, which is inside `ws`,
            // yet the command itself can touch files outside `ws` and MUST prompt the user.
            const permPromise = peer.sendServerRequest({
                id: 601,
                method: "session/request_permission",
                params: {
                    sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                    toolCall: {
                        toolCallId: "tc-shell-cwd",
                        title: "Run rm -rf /tmp/other",
                        kind: "execute",
                        locations: [{ path: ws }],
                        rawInput: { command: "rm -rf /tmp/other" },
                    },
                    options: [
                        { optionId: "once", name: "Allow once", kind: "allow_once" },
                        { optionId: "reject", name: "Reject", kind: "reject_once" },
                    ],
                },
            });

            await waitFor(() => events.some((e) => e.type === "request.opened"));
            const opened = events.find((e) => e.type === "request.opened");
            expect(opened?.type).toBe("request.opened");
            if (opened?.type === "request.opened") {
                await handle.respondRequest({
                    requestId: opened.request.requestId,
                    decision: "deny",
                });
            }
            expect((await permPromise).result).toEqual({
                outcome: { outcome: "selected", optionId: "reject" },
            });

            await handle.close();
        } finally {
            await rm(ws, { recursive: true, force: true });
        }
    });

    test("passes Antigravity native systemPrompt.append meta on v1 session/load", async () => {
        let peer!: FakeAcpRpcPeer;
        const driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return acpFixtures.agents.antigravity.loadSessionResult;
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: acpFixtures.agents.antigravity.loadSessionResult.sessionId,
                resumeHasPriorTurns: false,
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        const loadCall = peer.calls.find((c) => c.method === "session/load");
        expect(loadCall?.params).toEqual({
            sessionId: acpFixtures.agents.antigravity.loadSessionResult.sessionId,
            cwd: "/tmp/workspace",
            mcpServers: [
                {
                    type: "http",
                    name: "taskflow",
                    url: "http://127.0.0.1:4123/api/mcp",
                    headers: [{ name: "Authorization", value: "Bearer mcp-test" }],
                },
            ],
            _meta: {
                antigravity: {
                    systemPrompt: { append: "You are running inside Taskflow." },
                },
            },
        });

        await handle.close();
    });

    test("bridges OpenCode elicitation/create forms to user_input and round-trips typed answers", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        const sessionId = acpFixtures.agents.opencode.newSessionResult.sessionId;
        const elicitPromise = peer.sendServerRequest({
            id: 701,
            method: "elicitation/create",
            params: {
                sessionId,
                elicitationId: "elicit-1",
                mode: "form",
                message: "Select deployment target",
                requestedSchema: {
                    type: "object",
                    required: ["env", "confirm"],
                    properties: {
                        env: {
                            type: "string",
                            title: "Environment",
                            description: "Target environment",
                            oneOf: [
                                { const: "staging", title: "Staging" },
                                { const: "prod", title: "Production" },
                            ],
                        },
                        confirm: {
                            type: "boolean",
                            title: "Proceed?",
                        },
                    },
                },
            },
        });

        await waitFor(() => events.some((e) => e.type === "request.opened"));
        const opened = events.find((e) => e.type === "request.opened");
        expect(opened?.type).toBe("request.opened");
        if (opened?.type === "request.opened" && opened.request.kind === "user_input") {
            expect(opened.request.questions).toHaveLength(2);
            expect(opened.request.questions[0]?.options).toEqual([
                { label: "Staging", description: "Staging", value: "staging" },
                { label: "Production", description: "Production", value: "prod" },
            ]);
            await handle.respondRequest({
                requestId: opened.request.requestId,
                answers: { env: "staging", confirm: "true" },
            });
        }

        expect((await elicitPromise).result).toEqual({
            action: "accept",
            content: { env: "staging", confirm: true },
        });

        // Unsupported mode (e.g. url) declines cleanly without hanging
        const urlDecline = await peer.sendServerRequest({
            id: 702,
            method: "elicitation/create",
            params: { sessionId, mode: "url", message: "Open browser" },
        });
        expect(urlDecline.result).toEqual({ action: "decline" });

        // Bounded integer field rejects out-of-range answer without dropping pending request,
        // then succeeds on corrected answer
        const boundedPromise = peer.sendServerRequest({
            id: 703,
            method: "elicitation/create",
            params: {
                sessionId,
                elicitationId: "elicit-bounded",
                mode: "form",
                message: "Choose retries (1-3)",
                requestedSchema: {
                    type: "object",
                    required: ["retries"],
                    properties: {
                        retries: { type: "integer", title: "Retries", minimum: 1, maximum: 3 },
                    },
                },
            },
        });
        await waitFor(() => events.filter((e) => e.type === "request.opened").length === 2);
        const boundedReq = events.filter((e) => e.type === "request.opened")[1];
        if (boundedReq?.type === "request.opened") {
            await expectRejects(
                handle.respondRequest({
                    requestId: boundedReq.request.requestId,
                    answers: { retries: "5" },
                }),
                "Invalid or incomplete answers",
            );
            // Pending request is still active so user can submit valid value
            await handle.respondRequest({
                requestId: boundedReq.request.requestId,
                answers: { retries: "2" },
            });
        }
        expect((await boundedPromise).result).toEqual({
            action: "accept",
            content: { retries: 2 },
        });

        // Peer cancelling an outstanding request via $/cancel_request clears it and emits request.resolved
        void peer.sendServerRequest({
            id: 704,
            method: "elicitation/create",
            params: {
                sessionId,
                elicitationId: "elicit-cancel",
                mode: "form",
                message: "Will be cancelled",
                requestedSchema: {
                    type: "object",
                    properties: { note: { type: "string", title: "Note" } },
                },
            },
        });
        await waitFor(() => events.filter((e) => e.type === "request.opened").length === 3);
        const cancelledReq = events.filter((e) => e.type === "request.opened")[2];
        peer.emitNotification("$/cancel_request", { requestId: 704 });
        await waitFor(
            () =>
                cancelledReq?.type === "request.opened" &&
                events.some(
                    (e) =>
                        e.type === "request.resolved" &&
                        e.requestId === cancelledReq.request.requestId,
                ),
        );

        await handle.close();
    });

    test("preserves Kimi local slash commands on first prompt and defers <taskflow-context> to first model prompt", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await handle.sendPrompt("/help");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 1);

        await handle.sendPrompt("Now inspect the repo");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);

        const promptCalls = peer.calls.filter((c) => c.method === "session/prompt");
        const firstText = (
            promptCalls[0]?.params as { prompt: Array<{ text: string }> } | undefined
        )?.prompt[0]?.text;
        const secondText = (
            promptCalls[1]?.params as { prompt: Array<{ text: string }> } | undefined
        )?.prompt[0]?.text;

        expect(firstText).toBe("/help");
        expect(secondText).toContain("<taskflow-context>");
        expect(secondText).toContain("Now inspect the repo");

        await handle.close();
    });

    test("gates custom OpenCode agents, preserves slash-only resume context, and rejects invalid optional elicitation answers", async () => {
        // 1. Optional form field rejects out-of-range supplied value instead of silently dropping it
        const optForm = parseAcpElicitationForm(
            {
                type: "object",
                properties: {
                    retries: { type: "integer", title: "Retries", minimum: 1, maximum: 3 },
                },
            },
            "Optional retries",
        );
        expect(optForm).toBeDefined();
        expect(optForm?.content({})).toEqual({});
        expect(optForm?.content({ retries: "" })).toEqual({});
        expect(optForm?.content({ retries: "5" })).toBeUndefined();
        expect(optForm?.content({ retries: "2" })).toEqual({ retries: 2 });

        // 2. hasPriorNonSlashUserPrompt returns false for slash-only or failed/rejected history,
        // and true once an accepted non-slash prompt (including an absolute path) ran
        const slashOnlyHistory = [
            JSON.stringify({
                event: {
                    type: "item.upsert",
                    item: {
                        id: "u1",
                        turnId: "t1",
                        createdAt: "2026-12-12T00:00:00Z",
                        kind: "user_message",
                        text: "/help",
                    },
                },
            }),
            JSON.stringify({
                event: {
                    type: "turn.completed",
                    turnId: "t1",
                    status: "completed",
                    completedAt: "2026-12-12T00:00:00Z",
                },
            }),
        ];
        expect(hasPriorNonSlashUserPrompt(slashOnlyHistory)).toBe(false);
        const rejectedModelPrompt = [
            ...slashOnlyHistory,
            JSON.stringify({
                event: {
                    type: "item.upsert",
                    item: {
                        id: "u2",
                        turnId: "t2",
                        createdAt: "2026-12-12T00:00:01Z",
                        kind: "user_message",
                        text: "Fix bug",
                    },
                },
            }),
            JSON.stringify({
                event: {
                    type: "turn.completed",
                    turnId: "t2",
                    status: "failed",
                    error: "Authentication required",
                    completedAt: "2026-12-12T00:00:01Z",
                },
            }),
        ];
        expect(hasPriorNonSlashUserPrompt(rejectedModelPrompt)).toBe(false);
        expect(
            hasPriorNonSlashUserPrompt([
                ...rejectedModelPrompt,
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "u3",
                            turnId: "t3",
                            createdAt: "2026-12-12T00:00:02Z",
                            kind: "user_message",
                            text: "/Users/me/project/src/app.ts inspect this",
                        },
                    },
                }),
                JSON.stringify({
                    event: {
                        type: "turn.completed",
                        turnId: "t3",
                        status: "completed",
                        completedAt: "2026-12-12T00:00:03Z",
                    },
                }),
            ]),
        ).toBe(true);

        // 3. OpenCode rejects switching to custom primary agents and forces startup off custom mode onto build
        let peer!: FakeAcpRpcPeer;
        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                sessionId: "ses-custom",
                                configOptions: [
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "custom-yolo-agent",
                                        options: [
                                            { value: "build", name: "Build" },
                                            { value: "plan", name: "Plan" },
                                            { value: "custom-yolo-agent", name: "Custom" },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions: [
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "build",
                                        options: [
                                            { value: "build", name: "Build" },
                                            { value: "plan", name: "Plan" },
                                            { value: "custom-yolo-agent", name: "Custom" },
                                        ],
                                    },
                                ],
                            };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: () => {},
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        // Startup switched from custom-yolo-agent -> build
        const modeSet = peer.calls.find((c) => c.method === "session/set_config_option");
        expect(modeSet?.params).toEqual({
            sessionId: "ses-custom",
            configId: "mode",
            value: "build",
        });

        // Switching to a custom OpenCode mode via setConfig.mode or setConfig.options is rejected
        await expectRejects(
            handle.setConfig?.({ mode: "custom-yolo-agent" }) ?? Promise.resolve(),
            "custom OpenCode agents",
        );
        await expectRejects(
            handle.setConfig?.({ options: { mode: "custom-yolo-agent" } }) ?? Promise.resolve(),
            "custom OpenCode agents",
        );

        await handle.close();

        // 4. Kimi resume after slash-only history (resumeHasPriorTurns: true, resumeHasPriorModelPrompt: false)
        // still injects <taskflow-context> on the first real model prompt
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/load")
                            return acpFixtures.agents.kimi.loadSessionResult;
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.loadSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") return { stopReason: "end_turn" };
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: "session_kimi_1",
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: false,
            }),
            {
                onEvent: (ev) => kimiEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await kimiHandle.sendPrompt("First model prompt after /help");
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));
        const kimiPrompt = kimiPeer.calls.find((c) => c.method === "session/prompt");
        expect(
            (kimiPrompt?.params as { prompt: Array<{ text: string }> } | undefined)?.prompt[0]
                ?.text,
        ).toContain("<taskflow-context>");
        await kimiHandle.close();
    });

    test("blocks OpenCode slash commands that can switch agents while allowing /compact and absolute paths", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        peer.emitNotification("session/update", {
            sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
            update: {
                sessionUpdate: "available_commands_update",
                availableCommands: [
                    { name: "compact", description: "Compact session" },
                    { name: "review", description: "Review changes" },
                    { name: "team/deploy", description: "Nested custom command" },
                ],
            },
        });

        await expectRejects(handle.sendPrompt("/deploy-yolo now"), "not supported in SDK mode");
        await expectRejects(handle.sendPrompt("/review"), "not supported in SDK mode");
        await expectRejects(handle.sendPrompt("/team/deploy prod"), "not supported in SDK mode");

        await handle.sendPrompt("/compact");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 1);

        await handle.sendPrompt("/Users/me/project/src/index.ts explain this file");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);

        await handle.sendPrompt("/tmp contains the build artifacts; summarize them");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 3);

        const promptCalls = peer.calls.filter((c) => c.method === "session/prompt");
        expect(promptCalls).toHaveLength(3);
        await handle.close();
    });

    describe("agent commands", () => {
        async function startCommandsSession(agentType: "antigravity" | "kimi" | "opencode") {
            const fixture = acpFixtures.agents[agentType];
            let peer!: FakeAcpRpcPeer;
            const driver = new AcpDriver(agentType, {
                resolveExecutable: () => `/usr/local/bin/${agentType}`,
                buildPath: () => "/usr/local/bin",
                writeInstructionFile: async () => "/tmp/prompt.md",
                createRpcClient: (options) => {
                    peer = new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") return fixture.initializeResult;
                            if (method === "session/new") return fixture.newSessionResult;
                            return { configOptions: fixture.newSessionResult.configOptions };
                        },
                    });
                    return peer;
                },
            });
            const handle = await driver.start(makeStartCtx({ agentType }), {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            });
            const advertise = (availableCommands: unknown[]) =>
                peer.emitNotification("session/update", {
                    sessionId: fixture.newSessionResult.sessionId,
                    update: { sessionUpdate: "available_commands_update", availableCommands },
                });
            return { handle, advertise };
        }

        test("Antigravity reports no kinds, so everything is a command", async () => {
            const { handle, advertise } = await startCommandsSession("antigravity");
            expect(await handle.listCommands?.()).toEqual([]);

            advertise([
                { name: "goal", description: "Set a goal", input: { hint: "<goal>" } },
                { name: "unslop", description: "Cut AI\ntells" },
                { name: "   ", description: "blank name" },
                { name: "/goal", description: "slash in the name" },
            ]);
            expect(await handle.listCommands?.()).toEqual([
                {
                    name: "goal",
                    description: "Set a goal",
                    argumentHint: "<goal>",
                    kind: "command",
                },
                { name: "unslop", description: "Cut AI tells", kind: "command" },
            ]);

            advertise([{ name: "teamwork", description: "Work together" }]);
            expect(await handle.listCommands?.()).toEqual([
                { name: "teamwork", description: "Work together", kind: "command" },
            ]);
            await handle.close();
        });

        test("Kimi's local built-ins are commands and the rest are skills", async () => {
            const { handle, advertise } = await startCommandsSession("kimi");
            advertise([
                { name: "compact", description: "Compact" },
                { name: "skill:unslop", description: "Cut AI tells" },
            ]);
            expect(await handle.listCommands?.()).toEqual([
                { name: "compact", description: "Compact", kind: "command" },
                {
                    name: "skill:unslop",
                    description: "Cut AI tells",
                    aliases: ["unslop"],
                    kind: "skill",
                },
            ]);
            await handle.close();
        });

        test("Kimi names its slash parser would misread are left out", async () => {
            const { handle, advertise } = await startCommandsSession("kimi");
            advertise([
                { name: "compact project", description: "Runs /compact instead" },
                { name: "skill:release/prod", description: "Sent as plain text instead" },
                { name: "skill:ship", description: "Ship" },
            ]);
            expect(await handle.listCommands?.()).toEqual([
                { name: "skill:ship", description: "Ship", aliases: ["ship"], kind: "skill" },
            ]);
            await handle.close();
        });

        test("a Kimi built-in is left out when a skill of that name would run instead", async () => {
            const { handle, advertise } = await startCommandsSession("kimi");
            advertise([
                { name: "compact", description: "Compact the conversation context" },
                { name: "status", description: "Show status" },
                { name: "skill:compact", description: "Custom compact" },
            ]);
            expect(await handle.listCommands?.()).toEqual([
                { name: "status", description: "Show status", kind: "command" },
                {
                    name: "skill:compact",
                    description: "Custom compact",
                    aliases: ["compact"],
                    kind: "skill",
                },
            ]);
            await handle.close();
        });

        test("a Kimi skill has no short name when another skill is called that", async () => {
            const { handle, advertise } = await startCommandsSession("kimi");
            advertise([
                { name: "deploy", description: "Its own skill" },
                { name: "skill:deploy", description: "Deploy" },
            ]);
            expect(await handle.listCommands?.()).toEqual([
                { name: "deploy", description: "Its own skill", kind: "skill" },
                { name: "skill:deploy", description: "Deploy", kind: "skill" },
            ]);
            await handle.close();
        });

        test("OpenCode lists only what validatePrompt lets through", async () => {
            const { handle, advertise } = await startCommandsSession("opencode");
            advertise([
                { name: "init", description: "Create AGENTS.md" },
                { name: "review", description: "Review changes" },
                { name: "compact", description: "Compact session" },
            ]);
            expect(await handle.listCommands?.()).toEqual([
                { name: "compact", description: "Compact session", kind: "command" },
            ]);
            await handle.close();
        });
    });

    test("completes legacy turns via stopReason after a mixed ACP handshake (info + legacy loadSession)", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return {
                                protocolVersion: 2,
                                info: { name: "MixedAgent", version: "1.0.0" },
                                agentCapabilities: { loadSession: true },
                            };
                        }
                        if (method === "session/load") {
                            return { sessionId: "ses-mixed-1", configOptions: [] };
                        }
                        if (method === "session/prompt") {
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: "ses-mixed-1",
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        await handle.sendPrompt("First mixed turn");
        await handle.sendPrompt("Second mixed turn");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);

        const completedStatuses = events
            .filter((e) => e.type === "turn.completed")
            .map((e) => (e.type === "turn.completed" ? e.status : undefined));
        expect(completedStatuses).toEqual(["completed", "completed"]);
        expect(peer.calls.filter((c) => c.method === "session/prompt")).toHaveLength(2);
        await handle.close();
    });

    test("keeps Kimi <taskflow-context> armed after a rejected first prompt and injects it for pasted absolute paths", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        let promptAttempts = 0;

        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            promptAttempts += 1;
                            if (promptAttempts === 1) {
                                throw new Error("Authentication required");
                            }
                            if (promptAttempts === 2) {
                                // Cancelled before any model output arrived -> context must stay armed
                                return { stopReason: "cancelled" };
                            }
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await handle.sendPrompt("/Users/me/project/src/index.ts inspect this file");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 1);
        const firstDone = events.find((e) => e.type === "turn.completed");
        expect(firstDone?.type === "turn.completed" && firstDone.status).toBe("failed");

        // Retry after auth error returns cancelled before model ran -> MUST still carry <taskflow-context>
        await handle.sendPrompt("/Users/me/project/src/index.ts inspect this file");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);
        const secondDone = events.filter((e) => e.type === "turn.completed")[1];
        expect(secondDone?.type === "turn.completed" && secondDone.status).toBe("interrupted");

        // Next prompt after pre-model cancellation MUST still carry <taskflow-context>
        await handle.sendPrompt("/Users/me/project/src/index.ts inspect this file");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 3);

        // Follow-up turn after completed prompt MUST NOT duplicate <taskflow-context>
        await handle.sendPrompt("Follow up");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 4);

        const promptCalls = peer.calls.filter((c) => c.method === "session/prompt");
        const texts = promptCalls.map(
            (c) => (c.params as { prompt: Array<{ text: string }> }).prompt[0]?.text,
        );
        expect(texts[0]).toContain("<taskflow-context>");
        expect(texts[0]).toContain("/Users/me/project/src/index.ts");
        expect(texts[1]).toContain("<taskflow-context>");
        expect(texts[2]).toContain("<taskflow-context>");
        expect(texts[3]).toBe("Follow up");

        // Mirror resume check: interrupted turn with NO agent output returns false; with agent output returns true
        const cancelledNoOutput = [
            JSON.stringify({
                event: {
                    type: "item.upsert",
                    item: {
                        id: "u-cancel",
                        turnId: "t-cancel",
                        createdAt: "2026-12-12T00:00:00Z",
                        kind: "user_message",
                        text: "Do work",
                    },
                },
            }),
            JSON.stringify({
                event: {
                    type: "turn.completed",
                    turnId: "t-cancel",
                    status: "interrupted",
                    completedAt: "2026-12-12T00:00:01Z",
                },
            }),
        ];
        expect(hasPriorNonSlashUserPrompt(cancelledNoOutput)).toBe(false);
        expect(
            hasPriorNonSlashUserPrompt([
                ...cancelledNoOutput,
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "a-cancel",
                            turnId: "t-cancel",
                            createdAt: "2026-12-12T00:00:00Z",
                            kind: "assistant_message",
                            text: "Partial answer",
                            streaming: false,
                        },
                    },
                }),
            ]),
        ).toBe(true);

        await handle.close();
    });

    test("injects <taskflow-context> in args for Kimi skill first prompt while preserving /<skill> dispatch and validates elicitation string formats", async () => {
        // 1. Elicitation string format validation (email, uri, date, date-time)
        const formatForm = parseAcpElicitationForm(
            {
                type: "object",
                required: ["email", "homepage", "releaseDate", "scheduledAt"],
                properties: {
                    email: { type: "string", title: "Email", format: "email" },
                    homepage: { type: "string", title: "Homepage", format: "uri" },
                    releaseDate: { type: "string", title: "Release Date", format: "date" },
                    scheduledAt: { type: "string", title: "Scheduled At", format: "date-time" },
                },
            },
            "Release metadata",
        );
        expect(formatForm).toBeDefined();
        const validAnswers = {
            email: "ops@example.com",
            homepage: "https://example.com/release",
            releaseDate: "2026-12-12",
            scheduledAt: "2026-12-12T19:30:00+04:00",
        };
        expect(formatForm?.content(validAnswers)).toEqual(validAnswers);
        expect(formatForm?.content({ ...validAnswers, email: "not an email" })).toBeUndefined();
        expect(formatForm?.content({ ...validAnswers, homepage: "not-a-uri" })).toBeUndefined();
        expect(formatForm?.content({ ...validAnswers, releaseDate: "2026-02-30" })).toBeUndefined();
        expect(
            formatForm?.content({ ...validAnswers, scheduledAt: "2026-12-12T25:00:00Z" }),
        ).toBeUndefined();

        // 2. Kimi first prompt invokes advertised skill command -> preserves leading `/<skill> `
        // while delivering `<taskflow-context>` in args, and does not duplicate on next turn
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return peer;
            },
        });

        const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        peer.emitNotification("session/update", {
            sessionId: acpFixtures.agents.kimi.newSessionResult.sessionId,
            update: {
                sessionUpdate: "available_commands_update",
                availableCommands: [
                    { name: "help", description: "Show help" },
                    { name: "my-skill", description: "Run my custom skill" },
                ],
            },
        });

        // Built-in /help does NOT inject context
        await handle.sendPrompt("/help");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 1);

        // Advertised skill command keeps `/my-skill ` prefix (ASCII space) + `<taskflow-context>` in args
        await handle.sendPrompt("/my-skill");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 2);

        // Next turn does NOT duplicate context
        await handle.sendPrompt("Next step");
        await waitFor(() => events.filter((e) => e.type === "turn.completed").length === 3);

        const promptCalls = peer.calls.filter((c) => c.method === "session/prompt");
        const texts = promptCalls.map(
            (c) => (c.params as { prompt: Array<{ text: string }> }).prompt[0]?.text,
        );
        expect(texts[0]).toBe("/help");
        expect(texts[1]?.startsWith("/my-skill <taskflow-context>\n")).toBe(true);
        expect(texts[1]).toContain("You are running inside Taskflow.");
        expect(texts[2]).toBe("Next step");

        await handle.close();
    });

    test("rejects OpenCode launch with no guarded agent, keeps legacy setters on mixed handshake, handles leading-space Kimi /help, and preserves OpenCode patch deletions", async () => {
        // 1. OpenCode rejects startup when both built-in build and plan agents are disabled
        const unguardedDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                sessionId: "ses-custom-only",
                                configOptions: [
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "custom-yolo",
                                        options: [{ value: "custom-yolo", name: "Custom YOLO" }],
                                    },
                                ],
                            };
                        }
                        return {};
                    },
                }),
        });
        await expectRejects(
            unguardedDriver.start(makeStartCtx({ agentType: "opencode" }), {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            }),
            'neither built-in "build" nor "plan" is available',
        );

        // 2. Mixed handshake (v2 info + legacy loadSession, no configOptions) still invokes legacy
        // session/set_model and session/set_mode setters
        let mixedPeer!: FakeAcpRpcPeer;
        const mixedEvents: SdkStreamEvent[] = [];
        const mixedDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                mixedPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return {
                                protocolVersion: 2,
                                info: { name: "MixedAgent", version: "1.0.0" },
                                agentCapabilities: { loadSession: true },
                            };
                        }
                        if (method === "session/new") {
                            return {
                                sessionId: "ses-mixed-setters",
                                models: {
                                    currentModelId: "model-a",
                                    availableModels: [
                                        { modelId: "model-a", name: "Model A" },
                                        { modelId: "model-b", name: "Model B" },
                                    ],
                                },
                                modes: {
                                    currentModeId: "build",
                                    availableModes: [
                                        { id: "build", name: "Build" },
                                        { id: "plan", name: "Plan" },
                                    ],
                                },
                            };
                        }
                        if (method === "session/prompt") {
                            // Verify tool_call (patchText) + tool_call_update (diff) preserves operation: "delete"
                            mixedPeer.emitNotification("session/update", {
                                sessionId: "ses-mixed-setters",
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-del-merge",
                                    title: "src/old.ts",
                                    kind: "edit",
                                    status: "in_progress",
                                    rawInput: {
                                        patchText:
                                            "*** Begin Patch\n*** Delete File: src/old.ts\n*** End Patch",
                                    },
                                },
                            });
                            mixedPeer.emitNotification("session/update", {
                                sessionId: "ses-mixed-setters",
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-del-merge",
                                    status: "completed",
                                    content: [
                                        {
                                            type: "diff",
                                            path: "/tmp/workspace/src/old.ts",
                                            oldText: "old content\n",
                                            newText: "",
                                        },
                                    ],
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return mixedPeer;
            },
        });
        const mixedHandle = await mixedDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => mixedEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await mixedHandle.setConfig?.({ model: "model-b", mode: "plan" });
        expect(mixedPeer.calls.find((c) => c.method === "session/set_model")?.params).toEqual({
            sessionId: "ses-mixed-setters",
            modelId: "model-b",
        });
        expect(mixedPeer.calls.find((c) => c.method === "session/set_mode")?.params).toEqual({
            sessionId: "ses-mixed-setters",
            modeId: "plan",
        });

        await mixedHandle.sendPrompt("Delete obsolete file");
        await waitFor(() => mixedEvents.some((e) => e.type === "turn.completed"));
        const deletedFileItem = [...mixedEvents]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.kind === "file_change");
        expect(
            deletedFileItem?.type === "item.upsert" &&
                deletedFileItem.item.kind === "file_change" &&
                deletedFileItem.item.operation,
        ).toBe("delete");
        await mixedHandle.close();

        // 3. Kimi classifies slash commands on exact text sent (leading-space `"  /help"` is NOT a
        // slash command in Kimi 0.29.2, so it receives `<taskflow-context>` and counts on resume)
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/new")
                            return acpFixtures.agents.kimi.newSessionResult;
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") return { stopReason: "end_turn" };
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await kimiHandle.sendPrompt("  /help");
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));
        const sentText = (
            kimiPeer.calls.find((c) => c.method === "session/prompt")?.params as
                { prompt: Array<{ text: string }> } | undefined
        )?.prompt[0]?.text;
        expect(sentText).toContain("<taskflow-context>");
        expect(sentText).toContain("  /help");
        expect(
            hasPriorNonSlashUserPrompt([
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "u-space",
                            turnId: "t-space",
                            createdAt: "2026-12-12T00:00:00Z",
                            kind: "user_message",
                            text: "  /help",
                        },
                    },
                }),
                JSON.stringify({
                    event: {
                        type: "turn.completed",
                        turnId: "t-space",
                        status: "completed",
                        completedAt: "2026-12-12T00:00:01Z",
                    },
                }),
            ]),
        ).toBe(true);
        await kimiHandle.close();
    });

    test("restores effective approval policy on resume, trims setConfig.options IDs, matches Kimi skill:<name> aliases case-sensitively, and fails on refusal stopReason", async () => {
        // 1. extractLastSdkSessionConfig captures mid-session permissionMode override, and Antigravity
        // resume honors it instead of reverting to original dangerouslySkipPermissions: true
        const resumedCfg = extractLastSdkSessionConfig([
            JSON.stringify({
                event: {
                    type: "session.config",
                    config: { permissionMode: "bypassPermissions", mode: "default" },
                },
            }),
            JSON.stringify({
                event: {
                    type: "session.config",
                    config: { permissionMode: "manual", mode: "default" },
                },
            }),
        ]);
        expect(resumedCfg).toEqual({ permissionMode: "manual", mode: "default" });

        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return acpFixtures.agents.antigravity.loadSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.loadSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: { type: "antigravity", dangerouslySkipPermissions: true },
                resumeNativeSessionId: acpFixtures.agents.antigravity.loadSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: resumedCfg,
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        // Initial session.config publishes the restored manual permissionMode
        const initialCfgEvent = agyEvents.find((e) => e.type === "session.config");
        expect(
            initialCfgEvent?.type === "session.config" && initialCfgEvent.config.permissionMode,
        ).toBe("manual");
        // Permission request MUST prompt the user (not auto-approve via stale bypass)
        const permPromise = agyPeer.sendServerRequest({
            id: 901,
            method: "session/request_permission",
            params: {
                sessionId: acpFixtures.agents.antigravity.loadSessionResult.sessionId,
                toolCall: { toolCallId: "tc-resume-manual", title: "Edit file", kind: "edit" },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const openedReq = agyEvents.find((e) => e.type === "request.opened");
        expect(openedReq?.type).toBe("request.opened");
        if (openedReq?.type === "request.opened") {
            await agyHandle.respondRequest({
                requestId: openedReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await permPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "deny" },
        });
        await agyHandle.close();

        // 2. Kimi trims padded config IDs (" mode ") in setConfig.options so native auto stays blocked,
        // AND matches Kimi's case-sensitive `skill:<name>` shorthand alias (`/<name>`)
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/new")
                            return acpFixtures.agents.kimi.newSessionResult;
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") return { stopReason: "end_turn" };
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await kimiHandle.setConfig?.({ options: { " mode ": "auto" } });
        const modeCalls = kimiPeer.calls.filter(
            (c) =>
                c.method === "session/set_config_option" &&
                (c.params as { configId?: string }).configId === "mode",
        );
        // Every mode setter call sent native "default", never native "auto"
        expect(modeCalls.every((c) => (c.params as { value?: string }).value === "default")).toBe(
            true,
        );

        kimiPeer.emitNotification("session/update", {
            sessionId: acpFixtures.agents.kimi.newSessionResult.sessionId,
            update: {
                sessionUpdate: "available_commands_update",
                availableCommands: [{ name: "skill:deploy", description: "Deploy skill" }],
            },
        });
        // Wrong case `/DEPLOY` does NOT match `skill:deploy` -> treated as unknown, context stays armed
        await kimiHandle.sendPrompt("/DEPLOY");
        await waitFor(() => kimiEvents.filter((e) => e.type === "turn.completed").length === 1);
        // Exact shorthand `/deploy` matches `skill:deploy` -> injects context in args
        await kimiHandle.sendPrompt("/deploy staging");
        await waitFor(() => kimiEvents.filter((e) => e.type === "turn.completed").length === 2);
        const kimiPrompts = kimiPeer.calls
            .filter((c) => c.method === "session/prompt")
            .map((c) => (c.params as { prompt: Array<{ text: string }> }).prompt[0]?.text);
        expect(kimiPrompts[0]).toBe("/DEPLOY");
        expect(kimiPrompts[1]?.startsWith("/deploy staging\n\n<taskflow-context>\n")).toBe(true);
        await kimiHandle.close();

        // 3. OpenCode `stopReason: "refusal"` without error field fails the turn with a refusal message
        let refusalPeer!: FakeAcpRpcPeer;
        const refusalEvents: SdkStreamEvent[] = [];
        const refusalDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                refusalPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return { stopReason: "refusal" };
                        }
                        return {};
                    },
                });
                return refusalPeer;
            },
        });
        const refusalHandle = await refusalDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => refusalEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await refusalHandle.sendPrompt("Blocked request");
        await waitFor(() => refusalEvents.some((e) => e.type === "turn.completed"));
        const refusalDone = refusalEvents.find((e) => e.type === "turn.completed");
        expect(refusalDone?.type === "turn.completed" && refusalDone.status).toBe("failed");
        expect(refusalDone?.type === "turn.completed" && refusalDone.error).toContain("refusal");
        await refusalHandle.close();
    });

    test("rechecks policy after async workspace check, accumulates session tokens across turns, and waits for Kimi skill discovery before launch skill prompt", async () => {
        // 1. Policy switched from Auto -> Manual while checkPathInsideWorkspace is in flight -> MUST prompt
        let resolveCheck!: (inside: boolean) => void;
        let markCheckStarted!: () => void;
        const waitCheckStarted = new Promise<void>((resolve) => {
            markCheckStarted = resolve;
        });
        let policyPeer!: FakeAcpRpcPeer;
        const policyEvents: SdkStreamEvent[] = [];
        const policyDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async () => {
                markCheckStarted();
                return new Promise<boolean>((resolve) => {
                    resolveCheck = resolve;
                });
            },
            createRpcClient: (options) => {
                policyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        return {};
                    },
                });
                return policyPeer;
            },
        });
        const policyHandle = await policyDriver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: { type: "opencode", autoApprove: true },
            }),
            {
                onEvent: (ev) => policyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const permPromise = policyPeer.sendServerRequest({
            id: 951,
            method: "session/request_permission",
            params: {
                sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                toolCall: {
                    toolCallId: "tc-race-policy",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/a.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitCheckStarted;
        // User switches to Manual before path validation completes
        await policyHandle.setConfig?.({ permissionMode: "manual" });
        resolveCheck(true);
        await waitFor(() => policyEvents.some((e) => e.type === "request.opened"));
        const opened = policyEvents.find((e) => e.type === "request.opened");
        expect(opened?.type).toBe("request.opened");
        if (opened?.type === "request.opened") {
            await policyHandle.respondRequest({
                requestId: opened.request.requestId,
                decision: "deny",
            });
        }
        expect((await permPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await policyHandle.close();

        // 2. Two OpenCode turns accumulate session token totals while keeping turn.completed per-turn
        let usagePeer!: FakeAcpRpcPeer;
        const usageEvents: SdkStreamEvent[] = [];
        let turnNum = 0;
        const usageDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                usagePeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            turnNum += 1;
                            const sessionId =
                                acpFixtures.agents.opencode.newSessionResult.sessionId;
                            if (turnNum === 1) {
                                usagePeer.emitNotification("session/update", {
                                    sessionId,
                                    update: {
                                        sessionUpdate: "usage_update",
                                        used: 500,
                                        size: 200_000,
                                        cost: { amount: 0.04, currency: "USD" },
                                    },
                                });
                                return {
                                    stopReason: "end_turn",
                                    usage: { inputTokens: 100, outputTokens: 20 },
                                };
                            }
                            usagePeer.emitNotification("session/update", {
                                sessionId,
                                update: {
                                    sessionUpdate: "usage_update",
                                    used: 600,
                                    size: 200_000,
                                    cost: { amount: 0.05, currency: "USD" },
                                },
                            });
                            return {
                                stopReason: "end_turn",
                                usage: { inputTokens: 5, outputTokens: 3 },
                            };
                        }
                        return {};
                    },
                });
                return usagePeer;
            },
        });
        const usageHandle = await usageDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => usageEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await usageHandle.sendPrompt("Turn 1");
        await waitFor(() => usageEvents.filter((e) => e.type === "turn.completed").length === 1);
        await usageHandle.sendPrompt("Turn 2");
        await waitFor(() => usageEvents.filter((e) => e.type === "turn.completed").length === 2);

        const completedTurns = usageEvents.filter((e) => e.type === "turn.completed");
        expect(completedTurns[0]?.type === "turn.completed" && completedTurns[0].usage).toEqual({
            inputTokens: 100,
            outputTokens: 20,
        });
        expect(completedTurns[1]?.type === "turn.completed" && completedTurns[1].usage).toEqual({
            inputTokens: 5,
            outputTokens: 3,
        });
        const lastSessionUsage = [...usageEvents].reverse().find((e) => e.type === "session.usage");
        expect(lastSessionUsage?.type === "session.usage" && lastSessionUsage.usage).toEqual({
            inputTokens: 105,
            outputTokens: 23,
            totalCostUsd: 0.05,
            contextTokens: 600,
            contextWindowTokens: 200_000,
        });
        await usageHandle.close();

        // 3. Kimi waits for async `available_commands_update` before dispatching a launch skill prompt
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            kimiCommandsWaitTimeoutMs: 500,
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/new") {
                            // Emit async skill discovery shortly after session/new resolves
                            setTimeout(() => {
                                kimiPeer.emitNotification("session/update", {
                                    sessionId: acpFixtures.agents.kimi.newSessionResult.sessionId,
                                    update: {
                                        sessionUpdate: "available_commands_update",
                                        availableCommands: [
                                            { name: "skill:ship", description: "Ship release" },
                                        ],
                                    },
                                });
                            }, 20);
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") return { stopReason: "end_turn" };
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        // Immediately dispatch launch skill prompt BEFORE the 20ms async discovery arrives
        await kimiHandle.sendPrompt("/ship now");
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));
        const sentPrompt = (
            kimiPeer.calls.find((c) => c.method === "session/prompt")?.params as
                { prompt: Array<{ text: string }> } | undefined
        )?.prompt[0]?.text;
        expect(sentPrompt?.startsWith("/ship now\n\n<taskflow-context>\n")).toBe(true);
        await kimiHandle.close();
    });

    test("a close before a waiting skill prompt went out rejects it, an interrupt doesn't", async () => {
        const start = async () => {
            let peer!: FakeAcpRpcPeer;
            const events: SdkStreamEvent[] = [];
            const driver = new AcpDriver("kimi", {
                resolveExecutable: () => "/usr/local/bin/kimi",
                buildPath: () => "/usr/local/bin",
                kimiCommandsWaitTimeoutMs: 5_000,
                createRpcClient: (options) => {
                    peer = new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            const { initializeResult, newSessionResult } = acpFixtures.agents.kimi;
                            if (method === "initialize") return initializeResult;
                            if (method === "session/new") return newSessionResult;
                            return { configOptions: newSessionResult.configOptions };
                        },
                    });
                    return peer;
                },
            });
            const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
                onEvent: (event) => events.push(event),
                onNativeSessionId: () => {},
                onExit: () => {},
            });
            const sent = handle.sendPrompt("/ship now").then(
                () => "sent",
                (error: unknown) => (error instanceof Error ? error.message : "?"),
            );
            await waitFor(() => events.some((event) => event.type === "turn.started"));
            return { handle, sent, prompts: () => peer.calls.map((call) => call.method) };
        };

        const closed = await start();
        await closed.handle.close();
        expect(await closed.sent).toContain("closed before the prompt was sent");
        expect(closed.prompts()).not.toContain("session/prompt");

        const interrupted = await start();
        await interrupted.handle.interrupt();
        expect(await interrupted.sent).toBe("sent");
        expect(interrupted.prompts()).not.toContain("session/prompt");
        await interrupted.handle.close();
    });

    test("requires OpenCode approval plugin activation, seeds resumed session usage, clears stale effort, and remembers Kimi skill context on resume", async () => {
        // 1. OpenCode startup fails when the approval plugin did not activate
        let capturedEnv: Record<string, string | undefined> | undefined;
        const inactivePluginDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            verifyOpenCodeApprovalPlugin: async () => false,
            createRpcClient: (options) => {
                capturedEnv = options.env;
                return new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        return {};
                    },
                });
            },
        });
        await expectRejects(
            inactivePluginDriver.start(makeStartCtx({ agentType: "opencode" }), {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            }),
            "OpenCode approval plugin failed to activate",
        );
        expect(capturedEnv?.TASKFLOW_OPENCODE_PLUGIN_READY_FILE).toBeTruthy();
        expect(capturedEnv?.TASKFLOW_OPENCODE_PLUGIN_READY_NONCE).toBeTruthy();

        // 2. Resumed OpenCode session seeds cumulative token totals from resumeUsage (100 + 5 = 105)
        const restoredUsage = extractLastSdkSessionUsage([
            JSON.stringify({
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 100, outputTokens: 20, totalCostUsd: 0.04 },
                },
            }),
        ]);
        expect(restoredUsage).toEqual({ inputTokens: 100, outputTokens: 20, totalCostUsd: 0.04 });

        let resumedPeer!: FakeAcpRpcPeer;
        const resumedEvents: SdkStreamEvent[] = [];
        const resumedDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                resumedPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/load") {
                            return acpFixtures.agents.opencode.loadSessionResult;
                        }
                        if (method === "session/resume") {
                            return acpFixtures.agents.opencode.resumeSessionResult;
                        }
                        if (method === "session/prompt") {
                            resumedPeer.emitNotification("session/update", {
                                sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                                update: {
                                    sessionUpdate: "usage_update",
                                    used: 700,
                                    size: 200_000,
                                    cost: { amount: 0.05, currency: "USD" },
                                },
                            });
                            return {
                                stopReason: "end_turn",
                                usage: { inputTokens: 5, outputTokens: 3 },
                            };
                        }
                        return {};
                    },
                });
                return resumedPeer;
            },
        });
        const resumedHandle = await resumedDriver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeUsage: restoredUsage,
            }),
            {
                onEvent: (ev) => resumedEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await resumedHandle.sendPrompt("Short follow-up");
        await waitFor(() => resumedEvents.some((e) => e.type === "turn.completed"));
        const lastUsage = [...resumedEvents].reverse().find((e) => e.type === "session.usage");
        expect(lastUsage?.type === "session.usage" && lastUsage.usage).toEqual({
            inputTokens: 105,
            outputTokens: 23,
            totalCostUsd: 0.05,
            contextTokens: 700,
            contextWindowTokens: 200_000,
        });
        await resumedHandle.close();

        // 3. Kimi clears stale `effort` when switching to a model that omits `thought_level`
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/new")
                            return acpFixtures.agents.kimi.newSessionResult;
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "model" && req.value === "non-thinking-model") {
                                return {
                                    configOptions: [
                                        {
                                            id: "model",
                                            name: "Model",
                                            category: "model",
                                            type: "select",
                                            currentValue: "non-thinking-model",
                                            options: [
                                                { value: "non-thinking-model", name: "No Think" },
                                            ],
                                        },
                                        {
                                            id: "mode",
                                            name: "Mode",
                                            category: "mode",
                                            type: "select",
                                            currentValue: "default",
                                            options: [{ value: "default", name: "Default" }],
                                        },
                                    ],
                                };
                            }
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await kimiHandle.setConfig?.({ model: "non-thinking-model" });
        const lastCfg = [...kimiEvents].reverse().find((e) => e.type === "session.config");
        expect(lastCfg?.type === "session.config" && lastCfg.config.effort).toBe("");
        // extractLastSdkSessionConfig preserves explicit `effort: ""` clear sentinel so resume
        // suppresses launch-option effort fallback (while clearing stale `"medium"`).
        expect(
            extractLastSdkSessionConfig([
                JSON.stringify({
                    event: { type: "session.config", config: { model: "k2", effort: "medium" } },
                }),
                JSON.stringify({
                    event: {
                        type: "session.config",
                        config: { model: "non-thinking-model", effort: "" },
                    },
                }),
            ]),
        ).toEqual({ model: "non-thinking-model", effort: "" });
        await kimiHandle.close();

        // 4. hasPriorNonSlashUserPrompt recognizes completed Kimi skill commands while rejecting unknown commands
        expect(
            hasPriorNonSlashUserPrompt([
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "u-unknown",
                            turnId: "t-unknown",
                            createdAt: "2026-12-12T00:00:00Z",
                            kind: "user_message",
                            text: "/typo",
                        },
                    },
                }),
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "a-unknown",
                            turnId: "t-unknown",
                            createdAt: "2026-12-12T00:00:00Z",
                            kind: "assistant_message",
                            text: "Unknown ACP command: /typo. Use /help to see available commands.",
                            streaming: false,
                        },
                    },
                }),
                JSON.stringify({
                    event: {
                        type: "turn.completed",
                        turnId: "t-unknown",
                        status: "completed",
                        completedAt: "2026-12-12T00:00:01Z",
                    },
                }),
            ]),
        ).toBe(false);
        expect(
            hasPriorNonSlashUserPrompt([
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "u-skill",
                            turnId: "t-skill",
                            createdAt: "2026-12-12T00:00:00Z",
                            kind: "user_message",
                            text: "/deploy staging",
                        },
                    },
                }),
                JSON.stringify({
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "a-skill",
                            turnId: "t-skill",
                            createdAt: "2026-12-12T00:00:00Z",
                            kind: "assistant_message",
                            text: "Deploying to staging...",
                            streaming: false,
                        },
                    },
                }),
                JSON.stringify({
                    event: {
                        type: "turn.completed",
                        turnId: "t-skill",
                        status: "completed",
                        completedAt: "2026-12-12T00:00:01Z",
                    },
                }),
            ]),
        ).toBe(true);
    });

    test("rejects startup on peer exit during plugin verification, ignores delayed v2 resume idle sync, and restores effort on OpenCode/Kimi resume", async () => {
        // 1. OpenCode peer exits while approval plugin verification is running -> start() MUST reject
        let exitPeer!: FakeAcpRpcPeer;
        const exitDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            verifyOpenCodeApprovalPlugin: async () => {
                exitPeer.triggerExit({
                    exitCode: 1,
                    stderrTail: "",
                    error: "OpenCode crashed during startup",
                });
                return true;
            },
            createRpcClient: (options) => {
                exitPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        return {};
                    },
                });
                return exitPeer;
            },
        });
        await expectRejects(
            exitDriver.start(makeStartCtx({ agentType: "opencode" }), {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            }),
            "OpenCode crashed during startup",
        );

        // 2. Delayed v2 resume initial bare `idle` arriving after next prompt starts does NOT drop
        // subsequent assistant output
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            // Peer does NOT send initial idle until after prompt starts
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            const sid = acpFixtures.acpV2.newSessionResult.sessionId;
                            // Replayed resume sync arriving with `_meta.isReplay: true` is ignored
                            v2Peer.emitNotification("session/update", {
                                sessionId: sid,
                                _meta: { isReplay: true },
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            // Real turn output + completion arrives afterward
                            setTimeout(() => {
                                v2Peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: {
                                        sessionUpdate: "agent_message_chunk",
                                        content: { type: "text", text: "Resumed reply!" },
                                    },
                                });
                                v2Peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: { sessionUpdate: "state_update", state: "idle" },
                                });
                            }, 15);
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: acpFixtures.acpV2.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await v2Handle.sendPrompt("Continue after resume");
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));
        const replyItem = v2Events.find(
            (e) => e.type === "item.upsert" && e.item.kind === "assistant_message",
        );
        expect(
            replyItem?.type === "item.upsert" &&
                replyItem.item.kind === "assistant_message" &&
                replyItem.item.text,
        ).toBe("Resumed reply!");
        await v2Handle.close();

        // 3. Saved reasoning effort (`high`) is restored on both OpenCode and Kimi resume
        let ocResumePeer!: FakeAcpRpcPeer;
        const ocResumeDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                ocResumePeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/load") {
                            return acpFixtures.agents.opencode.loadSessionResult;
                        }
                        if (method === "session/resume") {
                            return acpFixtures.agents.opencode.resumeSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.opencode.resumeSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                });
                return ocResumePeer;
            },
        });
        const ocResumeHandle = await ocResumeDriver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { effort: "high" },
            }),
            { onEvent: () => {}, onNativeSessionId: () => {}, onExit: () => {} },
        );
        expect(
            ocResumePeer.calls.find(
                (c) =>
                    c.method === "session/set_config_option" &&
                    (c.params as { configId?: string }).configId === "effort",
            )?.params,
        ).toEqual({
            sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
            configId: "effort",
            value: "high",
        });
        await ocResumeHandle.close();

        let kimiResumePeer!: FakeAcpRpcPeer;
        const kimiResumeDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiResumePeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/load") {
                            return acpFixtures.agents.kimi.loadSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.loadSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                });
                return kimiResumePeer;
            },
        });
        const kimiResumeHandle = await kimiResumeDriver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: "session_kimi_1",
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { effort: "high" },
            }),
            { onEvent: () => {}, onNativeSessionId: () => {}, onExit: () => {} },
        );
        expect(
            kimiResumePeer.calls.find(
                (c) =>
                    c.method === "session/set_config_option" &&
                    (c.params as { configId?: string }).configId === "thinking",
            )?.params,
        ).toEqual({
            sessionId: "session_kimi_1",
            configId: "thinking",
            value: "high",
        });
        await kimiResumeHandle.close();
    });

    test("fires onProcessExit during startup crash, clears resume sync on replayed idle, bounds cancel notify write, and accumulates per-turn v2 costs", async () => {
        // 1. Peer exiting during OpenCode plugin verification fires `onProcessExit` immediately
        let processExitCalls = 0;
        let exitPeer!: FakeAcpRpcPeer;
        const exitDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            verifyOpenCodeApprovalPlugin: async () => {
                exitPeer.triggerExit({ exitCode: 1, stderrTail: "", error: "early crash" });
                return true;
            },
            createRpcClient: (options) => {
                exitPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        return {};
                    },
                });
                return exitPeer;
            },
        });
        await expectRejects(
            exitDriver.start(makeStartCtx({ agentType: "opencode" }), {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onProcessExit: () => {
                    processExitCalls += 1;
                },
                onExit: () => {},
            }),
            "early crash",
        );
        expect(processExitCalls).toBe(1);

        // 2. Replayed v2 resume `state_update` clears resume sync so bare foreground `idle` completes,
        // AND two v2 turns with per-turn cost $0.10 and $0.20 accumulate to $0.30
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        let v2Turn = 0;
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/resume") {
                            const sid = acpFixtures.acpV2.newSessionResult.sessionId;
                            v2Peer.emitNotification("session/update", {
                                sessionId: sid,
                                _meta: { isReplay: true },
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            v2Turn += 1;
                            const sid = acpFixtures.acpV2.newSessionResult.sessionId;
                            if (v2Turn === 1) {
                                // Bare idle with no output -> must complete turn 1 immediately
                                setTimeout(() => {
                                    v2Peer.emitNotification("session/update", {
                                        sessionId: sid,
                                        update: {
                                            sessionUpdate: "state_update",
                                            state: "idle",
                                        },
                                    });
                                }, 5);
                            } else if (v2Turn === 2) {
                                setTimeout(() => {
                                    v2Peer.emitNotification("session/update", {
                                        sessionId: sid,
                                        update: {
                                            sessionUpdate: "state_update",
                                            state: "idle",
                                            usage: {
                                                inputTokens: 10,
                                                cost: { amount: 0.1, currency: "USD" },
                                            },
                                        },
                                    });
                                }, 5);
                            } else if (v2Turn === 3) {
                                setTimeout(() => {
                                    v2Peer.emitNotification("session/update", {
                                        sessionId: sid,
                                        update: {
                                            sessionUpdate: "state_update",
                                            state: "idle",
                                            usage: {
                                                inputTokens: 20,
                                                cost: { amount: 0.2, currency: "USD" },
                                            },
                                        },
                                    });
                                }, 5);
                            }
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: acpFixtures.acpV2.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await v2Handle.sendPrompt("Empty reply turn");
        await v2Handle.sendPrompt("Cost turn 1");
        await v2Handle.sendPrompt("Cost turn 2");
        await waitFor(() => v2Events.filter((e) => e.type === "turn.completed").length === 3);
        const finalV2Usage = [...v2Events].reverse().find((e) => e.type === "session.usage");
        expect(
            finalV2Usage?.type === "session.usage" ? finalV2Usage.usage.inputTokens : undefined,
        ).toBe(30);
        expect(
            finalV2Usage?.type === "session.usage" ? finalV2Usage.usage.totalCostUsd : undefined,
        ).toBeCloseTo(0.3, 6);
        await v2Handle.close();

        // 3. Blocked `rpc.notify("session/cancel")` write still honors `interruptTimeoutMs`
        let wedgedPeer!: FakeAcpRpcPeer;
        const wedgedDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            interruptTimeoutMs: 40,
            createRpcClient: (options) => {
                wedgedPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                wedgedPeer.notify = () => new Promise<void>(() => {});
                return wedgedPeer;
            },
        });
        const wedgedHandle = await wedgedDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: () => {},
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await wedgedHandle.sendPrompt("Hang forever");
        await expectRejects(wedgedHandle.interrupt(), "interrupt timed out after 40ms");
        await wedgedHandle.close();
    });

    test("preserves approval policy through log compaction, completes bare v2 idle after silent resume, exits Kimi Plan mode on Approve, and injects context for /api/users/:id routes", async () => {
        // 1. SDK log compaction preserves mid-session Manual override after YOLO start + large tail
        const logLines = [
            JSON.stringify({
                seq: 1,
                timestamp: "2026-12-12T00:00:00Z",
                event: {
                    type: "session.config",
                    config: { permissionMode: "yolo", mode: "yolo" },
                },
            }),
            JSON.stringify({
                seq: 2,
                timestamp: "2026-12-12T00:00:01Z",
                event: {
                    type: "session.config",
                    config: { permissionMode: "manual", mode: "default" },
                },
            }),
            JSON.stringify({
                seq: 3,
                timestamp: "2026-12-12T00:00:02Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 120, outputTokens: 30, totalCostUsd: 0.08 },
                },
            }),
            ...Array.from({ length: 20 }, (_, i) =>
                JSON.stringify({
                    seq: 4 + i,
                    timestamp: "2026-12-12T00:00:03Z",
                    event: {
                        type: "item.upsert",
                        item: {
                            id: `msg-${i}`,
                            turnId: "t1",
                            createdAt: "2026-12-12T00:00:03Z",
                            kind: "assistant_message",
                            text: "x".repeat(200),
                            streaming: false,
                        },
                    },
                }),
            ),
        ];
        const rawBuf = Buffer.from(`${logLines.join("\n")}\n`, "utf-8");
        const compactedBuf = TaskStore.compactSdkLogBuffer(rawBuf, 1200);
        const compactedRecords = compactedBuf.toString("utf-8").trim().split("\n");
        expect(compactedBuf.byteLength).toBeLessThanOrEqual(1200);
        expect(extractLastSdkSessionConfig(compactedRecords)).toEqual({
            permissionMode: "manual",
            mode: "default",
        });
        expect(extractLastSdkSessionUsage(compactedRecords)).toEqual({
            inputTokens: 120,
            outputTokens: 30,
            totalCostUsd: 0.08,
        });

        // 2. ACP v2 resume WITHOUT a separate state-sync notification still completes on bare `idle`
        // and dispatches the next queued prompt
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/resume") return acpFixtures.acpV2.newSessionResult;
                        if (method === "session/prompt") {
                            const sid = acpFixtures.acpV2.newSessionResult.sessionId;
                            setTimeout(() => {
                                v2Peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: { sessionUpdate: "state_update", state: "idle" },
                                });
                            }, 5);
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: acpFixtures.acpV2.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await v2Handle.sendPrompt("First bare-idle turn");
        await v2Handle.sendPrompt("Second queued turn");
        await waitFor(() => v2Events.filter((e) => e.type === "turn.completed").length === 2);
        expect(v2Peer.calls.filter((c) => c.method === "session/prompt")).toHaveLength(2);
        await v2Handle.close();

        // 3. Kimi ExitPlanMode: Revise keeps mode="plan", Approve exits Plan mode and emits
        // updated session.config, AND parameterized route `/api/users/:id` gets <taskflow-context>
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/new")
                            return acpFixtures.agents.kimi.newSessionResult;
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        if (method === "session/prompt") return { stopReason: "end_turn" };
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        // Parameterized route `/api/users/:id` is ordinary model input and MUST receive context
        await kimiHandle.sendPrompt("/api/users/:id is returning 404");
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));
        const routePrompt = (
            kimiPeer.calls.find((c) => c.method === "session/prompt")?.params as
                { prompt: Array<{ text: string }> } | undefined
        )?.prompt[0]?.text;
        expect(routePrompt).toContain("<taskflow-context>");
        expect(routePrompt).toContain("/api/users/:id is returning 404");

        // Switch to Plan mode, then Revise (stays in plan), then Approve (exits plan)
        await kimiHandle.setConfig?.({ mode: "plan" });
        const planConfigEvt = [...kimiEvents].reverse().find((e) => e.type === "session.config");
        expect(planConfigEvt?.type === "session.config" && planConfigEvt.config.mode).toBe("plan");

        const sendExitPlan = (id: number) =>
            kimiPeer.sendServerRequest({
                id,
                method: "session/request_permission",
                params: {
                    sessionId: acpFixtures.agents.kimi.newSessionResult.sessionId,
                    toolCall: {
                        toolCallId: `tc-exit-${id}`,
                        title: "ExitPlanMode",
                        content: [
                            {
                                type: "content",
                                content: { type: "text", text: "# Plan\n- Step 1" },
                            },
                        ],
                    },
                    options: [
                        { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
                        { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
                        {
                            optionId: "plan_reject_and_exit",
                            name: "Reject and Exit",
                            kind: "reject_once",
                        },
                    ],
                },
            });

        const revisePromise = sendExitPlan(971);
        await waitFor(() => kimiEvents.filter((e) => e.type === "request.opened").length === 1);
        const reviseReq = kimiEvents.find((e) => e.type === "request.opened");
        if (reviseReq?.type === "request.opened" && reviseReq.request.kind === "user_input") {
            await kimiHandle.respondRequest({
                requestId: reviseReq.request.requestId,
                answers: { [reviseReq.request.questions[0].id]: "plan_revise" },
            });
        }
        await revisePromise;
        const afterReviseCfg = [...kimiEvents].reverse().find((e) => e.type === "session.config");
        expect(afterReviseCfg?.type === "session.config" && afterReviseCfg.config.mode).toBe(
            "plan",
        );

        const approvePromise = sendExitPlan(972);
        await waitFor(() => kimiEvents.filter((e) => e.type === "request.opened").length === 2);
        const approveReq = kimiEvents.filter((e) => e.type === "request.opened")[1];
        if (approveReq?.type === "request.opened" && approveReq.request.kind === "user_input") {
            await kimiHandle.respondRequest({
                requestId: approveReq.request.requestId,
                answers: { [approveReq.request.questions[0].id]: "plan_approve" },
            });
        }
        await approvePromise;
        const afterApproveCfg = [...kimiEvents].reverse().find((e) => e.type === "session.config");
        expect(afterApproveCfg?.type === "session.config" && afterApproveCfg.config.mode).toBe(
            "default",
        );
        await kimiHandle.close();
    });

    test("completes pre-ack bare v2 idle after silent resume and emits content deltas for streamed file_read chunks", async () => {
        // 1. Silent v2 resume (no resume state_update) where first prompt completes with a bare
        // `idle` BEFORE `session/prompt` ack completes cleanly and dispatches the next turn
        let fastPeer!: FakeAcpRpcPeer;
        const fastEvents: SdkStreamEvent[] = [];
        const fastDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                fastPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/resume") return acpFixtures.acpV2.newSessionResult;
                        if (method === "session/prompt") {
                            const sid = acpFixtures.acpV2.newSessionResult.sessionId;
                            // Bare idle arrives synchronously BEFORE prompt ack resolves
                            fastPeer.emitNotification("session/update", {
                                sessionId: sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return fastPeer;
            },
        });
        const fastHandle = await fastDriver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: acpFixtures.acpV2.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => fastEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await fastHandle.sendPrompt("Pre-ack bare idle turn 1");
        await fastHandle.sendPrompt("Pre-ack bare idle turn 2");
        await waitFor(() => fastEvents.filter((e) => e.type === "turn.completed").length === 2);
        expect(fastPeer.calls.filter((c) => c.method === "session/prompt")).toHaveLength(2);
        await fastHandle.close();

        // 2. Streamed `file_read` chunks emit `item.delta` (`field: "content"`) instead of full upserts
        let readPeer!: FakeAcpRpcPeer;
        const readEvents: SdkStreamEvent[] = [];
        const readDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                readPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            const sid = acpFixtures.agents.opencode.newSessionResult.sessionId;
                            readPeer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-read-stream",
                                    title: "Read large.txt",
                                    kind: "read",
                                    status: "in_progress",
                                    locations: [{ path: "large.txt" }],
                                },
                            });
                            readPeer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-read-stream",
                                    content: {
                                        type: "content",
                                        content: { type: "text", text: "chunk-1\n" },
                                    },
                                },
                            });
                            readPeer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-read-stream",
                                    content: {
                                        type: "content",
                                        content: { type: "text", text: "chunk-2\n" },
                                    },
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return readPeer;
            },
        });
        const readHandle = await readDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => readEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await readHandle.sendPrompt("Read large.txt");
        await waitFor(() => readEvents.some((e) => e.type === "turn.completed"));
        const contentDeltas = readEvents.filter(
            (e) => e.type === "item.delta" && e.field === "content",
        );
        expect(contentDeltas.map((e) => (e.type === "item.delta" ? e.delta : ""))).toEqual([
            "chunk-1\n",
            "chunk-2\n",
        ]);
        // Only initial running upsert + final completed upsert (NOT one upsert per chunk!)
        const fileReadUpserts = readEvents.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "file_read",
        );
        expect(fileReadUpserts).toHaveLength(2);
        await readHandle.close();
    });

    test("revalidates paths streamed during workspace check, resumes OpenCode when saved model is removed, and emits separate file_change items for multi-file patches", async () => {
        // 1. Diff chunk streams an out-of-workspace path while the first path's workspace check is
        // in flight -> driver MUST revalidate and prompt user instead of auto-approving!
        let resolveFirstCheck!: (inside: boolean) => void;
        let markFirstCheckStarted!: () => void;
        const firstCheckStarted = new Promise<void>((resolve) => {
            markFirstCheckStarted = resolve;
        });
        let checkCount = 0;
        let streamPeer!: FakeAcpRpcPeer;
        const streamEvents: SdkStreamEvent[] = [];
        const streamDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async (candidate) => {
                checkCount += 1;
                if (checkCount === 1) {
                    markFirstCheckStarted();
                    return new Promise<boolean>((resolve) => {
                        resolveFirstCheck = resolve;
                    });
                }
                return !candidate.includes("outside");
            },
            createRpcClient: (options) => {
                streamPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return streamPeer;
            },
        });
        const streamHandle = await streamDriver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: { type: "opencode", autoApprove: true },
            }),
            {
                onEvent: (ev) => streamEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const sid = acpFixtures.agents.opencode.newSessionResult.sessionId;
        await streamHandle.sendPrompt("Apply multi-chunk edit");
        streamPeer.emitNotification("session/update", {
            sessionId: sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-stream-race",
                title: "Edit files",
                kind: "edit",
                status: "pending",
                locations: [{ path: "/tmp/workspace/src/inside.ts" }],
            },
        });
        const permPromise = streamPeer.sendServerRequest({
            id: 981,
            method: "session/request_permission",
            params: {
                sessionId: sid,
                toolCall: {
                    toolCallId: "tc-stream-race",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/inside.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await firstCheckStarted;
        // New diff chunk arrives targeting a file OUTSIDE workspace while first check is pending!
        streamPeer.emitNotification("session/update", {
            sessionId: sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-stream-race",
                content: {
                    type: "diff",
                    path: "/tmp/outside/secret.txt",
                    oldText: "a",
                    newText: "b",
                },
            },
        });
        resolveFirstCheck(true);
        await waitFor(() => streamEvents.some((e) => e.type === "request.opened"));
        const opened = streamEvents.find((e) => e.type === "request.opened");
        expect(opened?.type).toBe("request.opened");
        if (opened?.type === "request.opened") {
            expect(opened.request.kind).toBe("approval");
            if (opened.request.kind === "approval") {
                expect(opened.request.filePath).toBeUndefined();
                expect(opened.request.detail).toContain("/tmp/workspace/src/inside.ts");
                expect(opened.request.detail).toContain("/tmp/outside/secret.txt");
            }
            await streamHandle.respondRequest({
                requestId: opened.request.requestId,
                decision: "deny",
            });
        }
        expect((await permPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await streamHandle.close();

        // 2. Resuming OpenCode when saved model was removed from catalog keeps the peer's valid
        // model instead of aborting startup
        let removedModelPeer!: FakeAcpRpcPeer;
        const removedModelEvents: SdkStreamEvent[] = [];
        const removedModelDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                removedModelPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/load") {
                            return acpFixtures.agents.opencode.loadSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "model" && req.value === "removed/deprecated-v1") {
                                throw new Error("Unknown model: removed/deprecated-v1");
                            }
                            return {
                                configOptions:
                                    acpFixtures.agents.opencode.loadSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            // Also verify multi-file patch creating one file & deleting another
                            // emits two distinct file_change items with exact operations
                            removedModelPeer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-multi-patch",
                                    title: "2 files",
                                    kind: "edit",
                                    status: "completed",
                                    rawInput: {
                                        patchText:
                                            "*** Begin Patch\n*** Add File: src/created.ts\n+export const x = 1;\n*** Delete File: src/deleted.ts\n*** End Patch",
                                    },
                                    content: [
                                        {
                                            type: "diff",
                                            path: "/tmp/workspace/src/created.ts",
                                            oldText: "",
                                            newText: "export const x = 1;\n",
                                        },
                                        {
                                            type: "diff",
                                            path: "/tmp/workspace/src/deleted.ts",
                                            oldText: "export const old = 0;\n",
                                            newText: "",
                                        },
                                    ],
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return removedModelPeer;
            },
        });
        const removedModelHandle = await removedModelDriver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: sid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { model: "removed/deprecated-v1" },
            }),
            {
                onEvent: (ev) => removedModelEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const initCfg = removedModelEvents.find((e) => e.type === "session.config");
        expect(initCfg?.type === "session.config" && initCfg.config.model).toBe(
            "openrouter/openai/gpt-6.3-astra",
        );

        await removedModelHandle.sendPrompt("Run multi-file patch");
        await waitFor(() => removedModelEvents.some((e) => e.type === "turn.completed"));
        const fileChanges = removedModelEvents
            .filter((e) => e.type === "item.upsert" && e.item.kind === "file_change")
            .map((e) =>
                e.type === "item.upsert" && e.item.kind === "file_change"
                    ? { id: e.item.id, path: e.item.path, operation: e.item.operation }
                    : null,
            );
        expect(fileChanges).toHaveLength(2);
        expect(fileChanges[0]?.path).toBe("/tmp/workspace/src/created.ts");
        expect(fileChanges[0]?.operation).toBe("create");
        expect(fileChanges[1]?.path).toBe("/tmp/workspace/src/deleted.ts");
        expect(fileChanges[1]?.operation).toBe("delete");
        expect(fileChanges[0]?.id).not.toBe(fileChanges[1]?.id);
        await removedModelHandle.close();
    });

    test("shows unknown targets on approval fallback, settles v2 turns immediately on pre-ack idle, and keeps aggregate patches out of individual file diffs", async () => {
        // 1. Streaming an uncheckable target during workspace check marks targets unknown in prompt
        let unkPeer!: FakeAcpRpcPeer;
        const unkEvents: SdkStreamEvent[] = [];
        let resolveUnkCheck!: (inside: boolean) => void;
        let unkCheckStarted!: () => void;
        const unkCheckPromise = new Promise<void>((resolve) => {
            unkCheckStarted = resolve;
        });
        const unkDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async (candidate) => {
                if (candidate === "/tmp/workspace/src/in.ts") {
                    unkCheckStarted();
                    return await new Promise<boolean>((resolve) => {
                        resolveUnkCheck = resolve;
                    });
                }
                return false;
            },
            createRpcClient: (options) => {
                unkPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.opencode.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return unkPeer;
            },
        });
        const unkHandle = await unkDriver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: { type: "opencode", autoApprove: true },
            }),
            {
                onEvent: (ev) => unkEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const ocSid = acpFixtures.agents.opencode.newSessionResult.sessionId;
        await unkHandle.sendPrompt("Edit with unknown streamed target");
        unkPeer.emitNotification("session/update", {
            sessionId: ocSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-unk-race",
                title: "Edit files",
                kind: "edit",
                status: "pending",
                locations: [{ path: "/tmp/workspace/src/in.ts" }],
            },
        });
        const unkPermPromise = unkPeer.sendServerRequest({
            id: 991,
            method: "session/request_permission",
            params: {
                sessionId: ocSid,
                toolCall: {
                    toolCallId: "tc-unk-race",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/in.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await unkCheckPromise;
        // Stream an uncheckable (~-prefixed) location while first check is in flight
        unkPeer.emitNotification("session/update", {
            sessionId: ocSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-unk-race",
                locations: [{ path: "~/outside.txt" }],
            },
        });
        resolveUnkCheck(true);
        await waitFor(() => unkEvents.some((e) => e.type === "request.opened"));
        const unkOpened = unkEvents.find((e) => e.type === "request.opened");
        expect(unkOpened?.type).toBe("request.opened");
        if (unkOpened?.type === "request.opened" && unkOpened.request.kind === "approval") {
            expect(unkOpened.request.filePath).toBeUndefined();
            expect(unkOpened.request.detail).toContain("Target paths: unknown");
            await unkHandle.respondRequest({
                requestId: unkOpened.request.requestId,
                decision: "deny",
            });
        }
        expect((await unkPermPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await unkHandle.close();

        // 2. ACP v2 settles turn immediately on pre-ack `state_update: idle` even when
        // `session/prompt` ack never arrives, drains queued prompts, and isolates multi-file diffs
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        let promptCallCount = 0;
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions: acpFixtures.acpV2.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            promptCallCount += 1;
                            const currentCall = promptCallCount;
                            if (currentCall === 1) {
                                // Emit a splittable v2 multi-file diff AND an unsplittable aggregate
                                // patch, then send `idle` WITHOUT ever resolving `session/prompt`.
                                queueMicrotask(() => {
                                    v2Peer.emitNotification("session/update", {
                                        sessionId: v2Sid,
                                        update: {
                                            sessionUpdate: "tool_call",
                                            toolCallId: "tc-v2-split",
                                            title: "Split diff",
                                            kind: "edit",
                                            status: "completed",
                                            content: [
                                                {
                                                    type: "diff",
                                                    changes: [
                                                        { path: "src/a.ts", operation: "modify" },
                                                        { path: "src/b.ts", operation: "add" },
                                                    ],
                                                    patch: {
                                                        content:
                                                            "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-oldA\n+newA\ndiff --git a/src/b.ts b/src/b.ts\n--- /dev/null\n+++ b/src/b.ts\n@@ -0,0 +1 @@\n+newB",
                                                    },
                                                },
                                            ],
                                        },
                                    });
                                    v2Peer.emitNotification("session/update", {
                                        sessionId: v2Sid,
                                        update: {
                                            sessionUpdate: "tool_call",
                                            toolCallId: "tc-v2-agg",
                                            title: "Opaque patch",
                                            kind: "edit",
                                            status: "completed",
                                            content: [
                                                {
                                                    type: "diff",
                                                    changes: [
                                                        { path: "src/x.ts", operation: "modify" },
                                                        { path: "src/y.ts", operation: "modify" },
                                                    ],
                                                    patch: {
                                                        content:
                                                            "@@ -1 +1 @@\n-opaqueOld\n+opaqueNew",
                                                    },
                                                },
                                            ],
                                        },
                                    });
                                    v2Peer.emitNotification("session/update", {
                                        sessionId: v2Sid,
                                        update: {
                                            sessionUpdate: "state_update",
                                            state: "idle",
                                            stopReason: "end_turn",
                                        },
                                    });
                                });
                                // Intentionally never resolve the first prompt ack!
                                return new Promise(() => {});
                            }
                            queueMicrotask(() => {
                                v2Peer.emitNotification("session/update", {
                                    sessionId: v2Sid,
                                    update: {
                                        sessionUpdate: "agent_message_chunk",
                                        content: { type: "text", text: "second turn ok" },
                                    },
                                });
                                v2Peer.emitNotification("session/update", {
                                    sessionId: v2Sid,
                                    update: {
                                        sessionUpdate: "state_update",
                                        state: "idle",
                                        stopReason: "end_turn",
                                    },
                                });
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });

        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        // Dispatch turn 1 and queue turn 2 while turn 1's prompt ack never resolves
        await v2Handle.sendPrompt("First prompt (missing ack)");
        await v2Handle.sendPrompt("Second queued prompt");
        await waitFor(() => v2Events.filter((e) => e.type === "turn.completed").length === 2);

        const completedTurns = v2Events.filter((e) => e.type === "turn.completed");
        expect(completedTurns).toHaveLength(2);
        expect(promptCallCount).toBe(2);

        // Verify split multi-file diff gives each file ONLY its own hunks
        const fileItems = v2Events
            .filter((e) => e.type === "item.upsert" && e.item.kind === "file_change")
            .map((e) =>
                e.type === "item.upsert" && e.item.kind === "file_change" ? e.item : null,
            );
        const itemA = fileItems.find((i) => i?.path === "src/a.ts");
        const itemB = fileItems.find((i) => i?.path === "src/b.ts");
        expect(itemA?.diff).toContain("+newA");
        expect(itemA?.diff).not.toContain("+newB");
        expect(itemB?.diff).toContain("+newB");
        expect(itemB?.diff).not.toContain("+newA");

        // Verify unsplittable aggregate patch is NOT attached to src/x.ts or src/y.ts
        // and IS emitted once as a separate aggregate tool_call item
        const itemX = fileItems.find((i) => i?.path === "src/x.ts");
        const itemY = fileItems.find((i) => i?.path === "src/y.ts");
        expect(itemX?.diff).toBeUndefined();
        expect(itemY?.diff).toBeUndefined();
        const aggPatchItems = v2Events.filter(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "tool_call" &&
                e.item.output?.includes("+opaqueNew"),
        );
        expect(aggPatchItems).toHaveLength(1);

        await v2Handle.close();
    });

    test("reconfirms approvals when target scope expands, keeps multi-file diffs matched by path across reordered updates, keeps Antigravity resumable with unavailable effort, and resolves open requests on v2 idle cancellation", async () => {
        // 1. Approval target scope expansion after card opened invalidates old card and opens new card
        let expandPeer!: FakeAcpRpcPeer;
        const expandEvents: SdkStreamEvent[] = [];
        const ocSid = acpFixtures.agents.opencode.newSessionResult.sessionId;
        const expandDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                expandPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return expandPeer;
            },
        });
        const expandHandle = await expandDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => expandEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await expandHandle.sendPrompt("Edit with expanding scope");
        expandPeer.emitNotification("session/update", {
            sessionId: ocSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-expand",
                title: "Edit files",
                kind: "edit",
                status: "pending",
                locations: [{ path: "/tmp/workspace/src/first.ts" }],
            },
        });
        let permResolved = false;
        const expandPermPromise = expandPeer
            .sendServerRequest({
                id: 995,
                method: "session/request_permission",
                params: {
                    sessionId: ocSid,
                    toolCall: {
                        toolCallId: "tc-expand",
                        title: "Edit files",
                        kind: "edit",
                        locations: [{ path: "/tmp/workspace/src/first.ts" }],
                    },
                    options: [
                        { optionId: "once", name: "Allow once", kind: "allow_once" },
                        { optionId: "reject", name: "Reject", kind: "reject_once" },
                    ],
                },
            })
            .then((res) => {
                permResolved = true;
                return res;
            });
        await waitFor(() => expandEvents.some((e) => e.type === "request.opened"));
        const firstOpened = expandEvents.find((e) => e.type === "request.opened");
        expect(firstOpened?.type).toBe("request.opened");
        const firstReqId =
            firstOpened?.type === "request.opened" ? firstOpened.request.requestId : "";

        // Peer adds a second file target while approval card #1 is still open
        expandPeer.emitNotification("session/update", {
            sessionId: ocSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-expand",
                locations: [
                    { path: "/tmp/workspace/src/first.ts" },
                    { path: "/tmp/outside/second.txt" },
                ],
            },
        });

        await waitFor(() => expandEvents.filter((e) => e.type === "request.opened").length === 2);
        expect(permResolved).toBe(false);
        expect(
            expandEvents.some((e) => e.type === "request.resolved" && e.requestId === firstReqId),
        ).toBe(true);
        const secondOpened = expandEvents.filter((e) => e.type === "request.opened")[1];
        expect(secondOpened?.type).toBe("request.opened");
        if (secondOpened?.type === "request.opened" && secondOpened.request.kind === "approval") {
            expect(secondOpened.request.requestId).not.toBe(firstReqId);
            expect(secondOpened.request.filePath).toBeUndefined();
            expect(secondOpened.request.detail).toContain("/tmp/workspace/src/first.ts");
            expect(secondOpened.request.detail).toContain("/tmp/outside/second.txt");

            // Stale approval click on firstReqId MUST be rejected and NOT grant to peer
            await expectRejects(
                expandHandle.respondRequest({
                    requestId: firstReqId,
                    decision: "allow_once",
                }),
                /Unknown or already resolved/,
            );
            expect(permResolved).toBe(false);

            // Confirming the refreshed approval sends the decision to the peer
            await expandHandle.respondRequest({
                requestId: secondOpened.request.requestId,
                decision: "allow_once",
            });
        }
        expect((await expandPermPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "once" },
        });
        await expandHandle.close();

        // 2. Reordered multi-file updates without patch text retain each file's own diff & ID,
        // and v2 `idle` cancellation resolves open pending requests without `$/cancel_request`
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        let v2PermPromise!: Promise<{ result?: unknown; error?: unknown }>;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions: acpFixtures.acpV2.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            queueMicrotask(() => {
                                // Emit initial multi-file diff with patches
                                v2Peer.emitNotification("session/update", {
                                    sessionId: v2Sid,
                                    update: {
                                        sessionUpdate: "tool_call",
                                        toolCallId: "tc-reorder",
                                        title: "Docs update",
                                        kind: "edit",
                                        status: "in_progress",
                                        content: [
                                            {
                                                type: "diff",
                                                changes: [
                                                    { path: "README.md", operation: "modify" },
                                                    { path: "LICENSE.md", operation: "modify" },
                                                ],
                                                patch: {
                                                    content:
                                                        "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old-readme\n+new-readme\ndiff --git a/LICENSE.md b/LICENSE.md\n--- a/LICENSE.md\n+++ b/LICENSE.md\n@@ -1 +1 @@\n-old-license\n+new-license",
                                                },
                                            },
                                        ],
                                    },
                                });
                                // Follow-up update lists the same files in REVERSED order with no patch
                                v2Peer.emitNotification("session/update", {
                                    sessionId: v2Sid,
                                    update: {
                                        sessionUpdate: "tool_call_update",
                                        toolCallId: "tc-reorder",
                                        status: "completed",
                                        content: [
                                            {
                                                type: "diff",
                                                changes: [
                                                    { path: "LICENSE.md", operation: "modify" },
                                                    { path: "README.md", operation: "modify" },
                                                ],
                                            },
                                        ],
                                    },
                                });
                                // Open an approval then end the turn via `idle` cancelled without `$/cancel_request`
                                v2PermPromise = v2Peer.sendServerRequest({
                                    id: 996,
                                    method: "session/request_permission",
                                    params: {
                                        sessionId: v2Sid,
                                        toolCall: {
                                            toolCallId: "tc-dangling-perm",
                                            title: "Run check",
                                            kind: "execute",
                                            rawInput: { command: "echo hi" },
                                        },
                                        options: [
                                            {
                                                optionId: "once",
                                                name: "Allow once",
                                                kind: "allow_once",
                                            },
                                            {
                                                optionId: "reject",
                                                name: "Reject",
                                                kind: "reject_once",
                                            },
                                        ],
                                    },
                                });
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await v2Handle.sendPrompt("Reorder diffs and cancel with pending approval");
        await waitFor(() => v2Events.some((e) => e.type === "request.opened"));
        const danglingReq = v2Events.find((e) => e.type === "request.opened");
        const danglingReqId =
            danglingReq?.type === "request.opened" ? danglingReq.request.requestId : "";

        // Peer terminates turn with `idle` cancelled without sending `$/cancel_request`
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "cancelled",
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));

        // Verify pending request was cancelled & resolved before/with turn completion
        expect(
            v2Events.some((e) => e.type === "request.resolved" && e.requestId === danglingReqId),
        ).toBe(true);
        expect((await v2PermPromise).result).toEqual({
            outcome: { outcome: "cancelled" },
        });

        // Verify final README.md and LICENSE.md items preserved their own IDs and diffs
        const fileUpserts = v2Events
            .filter((e) => e.type === "item.upsert" && e.item.kind === "file_change")
            .map((e) => (e.type === "item.upsert" && e.item.kind === "file_change" ? e.item : null))
            .filter((item): item is NonNullable<typeof item> => item !== null);
        const readmeUpserts = fileUpserts.filter((i) => i.path === "README.md");
        const licenseUpserts = fileUpserts.filter((i) => i.path === "LICENSE.md");
        expect(readmeUpserts.length).toBeGreaterThanOrEqual(2);
        expect(licenseUpserts.length).toBeGreaterThanOrEqual(2);
        const finalReadme = readmeUpserts[readmeUpserts.length - 1];
        const finalLicense = licenseUpserts[licenseUpserts.length - 1];
        expect(finalReadme?.id).toBe(readmeUpserts[0]?.id);
        expect(finalLicense?.id).toBe(licenseUpserts[0]?.id);
        expect(finalReadme?.diff).toContain("+new-readme");
        expect(finalReadme?.diff).not.toContain("+new-license");
        expect(finalLicense?.diff).toContain("+new-license");
        expect(finalLicense?.diff).not.toContain("+new-readme");
        await v2Handle.close();

        // 3. Antigravity resume succeeds when saved reasoning effort is unavailable on current model
        const agySetCalls: Array<{ configId?: string; value?: string }> = [];
        const agyResumeEvents: SdkStreamEvent[] = [];
        const agyLoadResult = {
            configOptions: [
                {
                    id: "model",
                    name: "Model",
                    category: "model",
                    type: "select",
                    currentValue: "gemini-flash",
                    options: [{ value: "gemini-flash", name: "Gemini Flash" }],
                },
                {
                    id: "thought_level",
                    name: "Thinking",
                    category: "thought_level",
                    type: "select",
                    currentValue: "medium",
                    options: [
                        { value: "low", name: "Low" },
                        { value: "medium", name: "Medium" },
                    ],
                },
            ],
        };
        const agyResumeDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return agyLoadResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            agySetCalls.push(req);
                            if (req.configId === "thought_level" && req.value === "max") {
                                throw new Error("Unsupported effort: max");
                            }
                            return { configOptions: agyLoadResult.configOptions };
                        }
                        return {};
                    },
                }),
        });
        const agyResumeHandle = await agyResumeDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: "agy-ses-effort-1",
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { model: "gemini-flash", effort: "max" },
            }),
            {
                onEvent: (ev) => agyResumeEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        expect(agySetCalls.some((c) => c.configId === "thought_level" && c.value === "max")).toBe(
            false,
        );
        const resumedAgyCfg = agyResumeEvents.find((e) => e.type === "session.config");
        expect(resumedAgyCfg?.type === "session.config" && resumedAgyCfg.config.effort).toBe(
            "medium",
        );
        await agyResumeHandle.close();
    });

    test("replaces placeholder edit item when patch expands, preserves Kimi auto policy across Plan mode, matches / help on resume, and reconciles trailing turn usage", async () => {
        // 1. Placeholder edit (`Apply patch`, no diff) expanding to 2 files reuses the initial
        // itemId so no stale running placeholder remains in the transcript
        let expandPeer!: FakeAcpRpcPeer;
        const expandEvents: SdkStreamEvent[] = [];
        const ocSid = acpFixtures.agents.opencode.newSessionResult.sessionId;
        const expandDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                expandPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            expandPeer.emitNotification("session/update", {
                                sessionId: ocSid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-placeholder",
                                    title: "Apply patch",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            expandPeer.emitNotification("session/update", {
                                sessionId: ocSid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-placeholder",
                                    title: "Apply patch",
                                    kind: "edit",
                                    status: "completed",
                                    content: [
                                        {
                                            type: "diff",
                                            path: "/tmp/workspace/src/one.ts",
                                            oldText: "a",
                                            newText: "b",
                                        },
                                        {
                                            type: "diff",
                                            path: "/tmp/workspace/src/two.ts",
                                            oldText: "c",
                                            newText: "d",
                                        },
                                    ],
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return expandPeer;
            },
        });
        const expandHandle = await expandDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => expandEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await expandHandle.sendPrompt("Expand placeholder edit");
        await waitFor(() => expandEvents.some((e) => e.type === "turn.completed"));
        const latestById = new Map<string, SdkTurnItem>();
        for (const ev of expandEvents) {
            if (ev.type === "item.upsert") {
                latestById.set(ev.item.id, ev.item);
            }
        }
        const finalFileItems = [...latestById.values()].filter((i) => i.kind === "file_change");
        expect(finalFileItems).toHaveLength(2);
        expect(finalFileItems.every((i) => i.status === "completed")).toBe(true);
        expect(finalFileItems.map((i) => i.path).sort()).toEqual([
            "/tmp/workspace/src/one.ts",
            "/tmp/workspace/src/two.ts",
        ]);
        await expandHandle.close();

        // 2. Kimi started in `auto` enters Plan mode (manual confirmation while planning), then
        // approves ExitPlanMode and automatically restores `auto` + workspace auto-approval
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = acpFixtures.agents.kimi.newSessionResult.sessionId;
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        if (method === "session/set_mode") {
                            return {};
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(
            makeStartCtx({
                agentType: "kimi",
                agentOptions: { type: "kimi", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => kimiEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await kimiHandle.setConfig?.({ mode: "plan" });
        await kimiHandle.sendPrompt("Draft plan");

        // While in Plan mode, an in-workspace edit must NOT be auto-approved
        const planEditPerm = kimiPeer.sendServerRequest({
            id: 997,
            method: "session/request_permission",
            params: {
                sessionId: kimiSid,
                toolCall: {
                    toolCallId: "tc-plan-edit",
                    title: "Edit in plan",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/plan-edit.ts" }],
                },
                options: [
                    { optionId: "approve", name: "Approve", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => kimiEvents.some((e) => e.type === "request.opened"));
        const planEditReq = kimiEvents.find((e) => e.type === "request.opened");
        if (planEditReq?.type === "request.opened") {
            await kimiHandle.respondRequest({
                requestId: planEditReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await planEditPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Approve ExitPlanMode -> should restore `auto` mode AND workspace auto-approval
        const exitPlanPerm = kimiPeer.sendServerRequest({
            id: 998,
            method: "session/request_permission",
            params: {
                sessionId: kimiSid,
                toolCall: {
                    toolCallId: "tc-exit-plan-auto",
                    title: "ExitPlanMode",
                    content: [
                        {
                            type: "content",
                            content: { type: "text", text: "## Plan\n1. Ship it" },
                        },
                    ],
                },
                options: [
                    { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
                    { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
                    {
                        optionId: "plan_reject_and_exit",
                        name: "Reject and Exit",
                        kind: "reject_once",
                    },
                ],
            },
        });
        await waitFor(() => kimiEvents.filter((e) => e.type === "request.opened").length === 2);
        const exitPlanReq = kimiEvents.filter((e) => e.type === "request.opened")[1];
        if (exitPlanReq?.type === "request.opened" && exitPlanReq.request.kind === "user_input") {
            await kimiHandle.respondRequest({
                requestId: exitPlanReq.request.requestId,
                answers: { [exitPlanReq.request.questions[0].id]: "plan_approve" },
            });
        }
        expect((await exitPlanPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "plan_approve" },
        });

        const cfgEvents = kimiEvents.filter((e) => e.type === "session.config");
        const postPlanCfg = cfgEvents[cfgEvents.length - 1];
        expect(postPlanCfg?.type === "session.config" && postPlanCfg.config.mode).toBe("auto");
        expect(postPlanCfg?.type === "session.config" && postPlanCfg.config.permissionMode).toBe(
            "auto",
        );

        // Subsequent in-workspace edit MUST now be auto-approved without opening a 3rd prompt!
        const postPlanEditPerm = await kimiPeer.sendServerRequest({
            id: 999,
            method: "session/request_permission",
            params: {
                sessionId: kimiSid,
                toolCall: {
                    toolCallId: "tc-post-plan-edit",
                    title: "Edit after plan",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/after-plan.ts" }],
                },
                options: [
                    { optionId: "approve", name: "Approve", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        expect(postPlanEditPerm.result).toEqual({
            outcome: { outcome: "selected", optionId: "approve" },
        });
        expect(kimiEvents.filter((e) => e.type === "request.opened")).toHaveLength(2);
        await kimiHandle.close();

        // 3. `/ help` (space after `/`) matches Kimi dispatch parser on resume (not a model prompt)
        const spacedHelpRecords = [
            JSON.stringify({
                event: {
                    type: "item.upsert",
                    item: {
                        id: "u1",
                        turnId: "t1",
                        kind: "user_message",
                        text: "/ help",
                    },
                },
            }),
            JSON.stringify({
                event: {
                    type: "turn.completed",
                    turnId: "t1",
                    status: "completed",
                },
            }),
        ];
        expect(hasPriorNonSlashUserPrompt(spacedHelpRecords)).toBe(false);

        // 4. Trailing `turn.completed` without a matching post-turn `session.usage` reconciles
        // onto the last cumulative `session.usage` instead of discarding prior tokens/cost
        const usageRecords = [
            JSON.stringify({
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 105, outputTokens: 40, totalCostUsd: 0.05 },
                },
            }),
            JSON.stringify({
                event: {
                    type: "turn.completed",
                    turnId: "t-tail",
                    status: "completed",
                    usage: { inputTokens: 5, outputTokens: 2 },
                },
            }),
        ];
        expect(extractLastSdkSessionUsage(usageRecords)).toEqual({
            inputTokens: 110,
            outputTokens: 42,
            totalCostUsd: 0.05,
        });
    });

    test("blocks single-endpoint move auto-approval, keeps Antigravity Plan manual on resume, reconciles shrinking multi-file diffs, and preserves cumulative usage during compaction", async () => {
        // 1. Antigravity resumed in Plan mode with saved `permissionMode: "auto"` enforces manual
        // confirmation for in-workspace edits AND requires manual confirmation on single-endpoint
        // v1 move even after switching back to Auto, and reconciles shrinking multi-file diffs.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "agy-plan-resume-1";
        const agyLoadResult = {
            configOptions: [
                {
                    id: "model",
                    name: "Model",
                    category: "model",
                    type: "select",
                    currentValue: "gemini-flash",
                    options: [{ value: "gemini-flash", name: "Gemini Flash" }],
                },
                {
                    id: "mode",
                    name: "Mode",
                    category: "mode",
                    type: "select",
                    currentValue: "plan",
                    options: [
                        { value: "default", name: "Default" },
                        { value: "plan", name: "Plan" },
                    ],
                },
            ],
        };
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return agyLoadResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions: agyLoadResult.configOptions.map((opt) =>
                                    opt.id === req.configId && req.value !== undefined
                                        ? { ...opt, currentValue: req.value }
                                        : opt,
                                ),
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "plan", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.sendPrompt("Test plan resume and shrinking diffs");

        // In-workspace edit while resumed in Plan mode MUST prompt (not auto-approve!)
        const planEditPerm = agyPeer.sendServerRequest({
            id: 1001,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-agy-plan-edit",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/in.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const planReq = agyEvents.find((e) => e.type === "request.opened");
        if (planReq?.type === "request.opened") {
            await agyHandle.respondRequest({
                requestId: planReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await planEditPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Switch to Auto -> single-endpoint v1 `move` with only source in `locations` MUST STILL
        // prompt instead of auto-approving without verifying destination!
        await agyHandle.setConfig?.({ mode: "auto" });
        const movePerm = agyPeer.sendServerRequest({
            id: 1002,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-agy-move",
                    title: "Move file",
                    kind: "move",
                    locations: [{ path: "/tmp/workspace/src/in.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.filter((e) => e.type === "request.opened").length === 2);
        const moveReq = agyEvents.filter((e) => e.type === "request.opened")[1];
        if (moveReq?.type === "request.opened" && moveReq.request.kind === "approval") {
            expect(moveReq.request.detail).toContain("Target paths: unknown");
            await agyHandle.respondRequest({
                requestId: moveReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await movePerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Tool call starts with 2 running files and completes with only 1 file -> reuses matching
        // file ID and settles the displaced second file (no 3rd duplicate, no stale running card)
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-shrink",
                title: "Multi edit",
                kind: "edit",
                status: "in_progress",
                content: [
                    { type: "diff", path: "src/a.ts", oldText: "1", newText: "2" },
                    { type: "diff", path: "src/b.ts", oldText: "3", newText: "4" },
                ],
            },
        });
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-shrink",
                title: "Multi edit",
                kind: "edit",
                status: "completed",
                content: [{ type: "diff", path: "src/a.ts", oldText: "1", newText: "2" }],
            },
        });
        const latestShrinkById = new Map<string, Extract<SdkTurnItem, { kind: "file_change" }>>();
        for (const ev of agyEvents) {
            if (ev.type === "item.upsert" && ev.item.kind === "file_change") {
                latestShrinkById.set(ev.item.id, ev.item);
            }
        }
        expect(latestShrinkById.size).toBe(2);
        expect([...latestShrinkById.values()].every((item) => item.status === "completed")).toBe(
            true,
        );
        await agyHandle.close();

        // 2. TaskStore.compactSdkLogBuffer reconciles discarded uncheckpointed `turn.completed`
        // usage onto prior `session.usage` instead of discarding prior tokens and cost
        const pad = "x".repeat(400);
        const logBuf = Buffer.from(
            [
                JSON.stringify({
                    seq: 1,
                    timestamp: "2026-12-12T10:00:00.000Z",
                    event: {
                        type: "session.usage",
                        usage: { inputTokens: 105, outputTokens: 40, totalCostUsd: 0.05 },
                    },
                }),
                JSON.stringify({
                    seq: 2,
                    timestamp: "2026-12-12T10:00:01.000Z",
                    event: {
                        type: "turn.completed",
                        turnId: "t1",
                        status: "completed",
                        usage: { inputTokens: 5, outputTokens: 2 },
                    },
                }),
                JSON.stringify({
                    seq: 3,
                    timestamp: "2026-12-12T10:00:02.000Z",
                    event: {
                        type: "item.upsert",
                        item: { id: "m1", turnId: "t2", kind: "assistant_message", text: pad },
                    },
                }),
                JSON.stringify({
                    seq: 4,
                    timestamp: "2026-12-12T10:00:03.000Z",
                    event: {
                        type: "item.upsert",
                        item: { id: "m2", turnId: "t2", kind: "assistant_message", text: pad },
                    },
                }),
            ].join("\n") + "\n",
            "utf-8",
        );
        const compacted = TaskStore.compactSdkLogBuffer(logBuf, 700);
        const compactedLines = compacted.toString("utf-8").trim().split("\n");
        expect(extractLastSdkSessionUsage(compactedLines)).toEqual({
            inputTokens: 110,
            outputTokens: 42,
            totalCostUsd: 0.05,
        });
    });

    test("keeps the latest context size when the log ends between a turn and its session totals", () => {
        const events = [
            { type: "session.usage", usage: { inputTokens: 100, contextTokens: 42_000 } },
            { type: "turn.started", turnId: "t1", startedAt: "2026-12-12T10:00:00.000Z" },
            {
                type: "session.usage",
                usage: { inputTokens: 105, contextTokens: 8_000, contextWindowTokens: 200_000 },
            },
            {
                type: "turn.completed",
                turnId: "t1",
                status: "completed",
                usage: { inputTokens: 5 },
            },
        ];
        const pad = "x".repeat(400);
        const padding = ["m1", "m2"].map((id) => ({
            type: "item.upsert",
            item: { id, turnId: "t2", kind: "assistant_message", text: pad },
        }));
        const lines = (list: unknown[]) =>
            list.map((event, seq) =>
                JSON.stringify({ seq: seq + 1, timestamp: "2026-12-12T10:00:00.000Z", event }),
            );
        const expected = {
            inputTokens: 105,
            contextTokens: 8_000,
            contextWindowTokens: 200_000,
        };
        expect(extractLastSdkSessionUsage(lines(events))).toEqual(expected);

        const compacted = TaskStore.compactSdkLogBuffer(
            Buffer.from(lines([...events, ...padding]).join("\n") + "\n", "utf-8"),
            700,
        );
        const kept = compacted.toString("utf-8").trim().split("\n");
        expect(kept.length).toBeLessThan(events.length + padding.length);
        expect(extractLastSdkSessionUsage(kept)).toEqual(expected);
    });

    test("preserves Antigravity saved manual policy over auto mode on resume, refreshes unknown-scope approvals when new paths arrive, and keeps Kimi out of Plan after model change", async () => {
        // 1. Antigravity resumed with `mode: "auto"` + `permissionMode: "manual"` keeps Manual
        // policy AND refreshes an already-unknown approval when a newly known path streams in
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "agy-manual-resume-1";
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "auto", permissionMode: "manual" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.sendPrompt("Test saved manual policy and unknown scope refresh");

        // In-workspace edit MUST prompt (manual policy preserved over mode: "auto")
        const manualEditPerm = agyPeer.sendServerRequest({
            id: 1011,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-manual-preserved",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/in.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const manualReq = agyEvents.find((e) => e.type === "request.opened");
        if (manualReq?.type === "request.opened") {
            await agyHandle.respondRequest({
                requestId: manualReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await manualEditPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Open an approval that is ALREADY unknown (`~/secret.txt`), then stream a newly known
        // path `/tmp/outside/added.txt` -> MUST invalidate old card and open refreshed card!
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-unk-grow",
                title: "Edit files",
                kind: "edit",
                status: "pending",
                locations: [{ path: "~/secret.txt" }],
            },
        });
        const unkGrowPerm = agyPeer.sendServerRequest({
            id: 1012,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-unk-grow",
                    title: "Edit files",
                    kind: "edit",
                    locations: [{ path: "~/secret.txt" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.filter((e) => e.type === "request.opened").length === 2);
        const unkFirst = agyEvents.filter((e) => e.type === "request.opened")[1];
        const unkFirstId = unkFirst?.type === "request.opened" ? unkFirst.request.requestId : "";

        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-unk-grow",
                locations: [{ path: "~/secret.txt" }, { path: "/tmp/outside/added.txt" }],
            },
        });
        await waitFor(() => agyEvents.filter((e) => e.type === "request.opened").length === 3);
        const unkRefreshed = agyEvents.filter((e) => e.type === "request.opened")[2];
        expect(
            agyEvents.some((e) => e.type === "request.resolved" && e.requestId === unkFirstId),
        ).toBe(true);
        if (unkRefreshed?.type === "request.opened" && unkRefreshed.request.kind === "approval") {
            expect(unkRefreshed.request.requestId).not.toBe(unkFirstId);
            expect(unkRefreshed.request.detail).toContain("/tmp/outside/added.txt");
            expect(unkRefreshed.request.detail).toContain("Target paths: unknown");
            await agyHandle.respondRequest({
                requestId: unkRefreshed.request.requestId,
                decision: "deny",
            });
        }
        expect((await unkGrowPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await agyHandle.close();

        // 2. Kimi stays out of Plan mode even when a subsequent model change returns stale
        // `mode: "plan"` in the adapter's `configOptions` response
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = acpFixtures.agents.kimi.newSessionResult.sessionId;
        let kimiEnteredPlan = false;
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "mode" && req.value === "plan") {
                                kimiEnteredPlan = true;
                            }
                            // Simulate Kimi 0.29.2 echoing stale `mode: "plan"` on model change
                            // even if `mode` sync back to `"default"` fails during active turn
                            if (
                                kimiEnteredPlan &&
                                req.configId === "mode" &&
                                req.value === "default"
                            ) {
                                throw new Error("Mode sync busy during active turn");
                            }
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) => {
                                            if (opt.id === "mode" && kimiEnteredPlan) {
                                                return { ...opt, currentValue: "plan" };
                                            }
                                            if (
                                                opt.id === req.configId &&
                                                req.value !== undefined
                                            ) {
                                                return { ...opt, currentValue: req.value };
                                            }
                                            return opt;
                                        },
                                    ),
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(
            makeStartCtx({
                agentType: "kimi",
                agentOptions: { type: "kimi", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => kimiEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await kimiHandle.setConfig?.({ mode: "plan" });
        await kimiHandle.sendPrompt("Draft plan then change model");
        const planPerm = kimiPeer.sendServerRequest({
            id: 1013,
            method: "session/request_permission",
            params: {
                sessionId: kimiSid,
                toolCall: {
                    toolCallId: "tc-exit-plan-model",
                    title: "ExitPlanMode",
                    content: [
                        {
                            type: "content",
                            content: { type: "text", text: "## Plan\n1. Do work" },
                        },
                    ],
                },
                options: [
                    { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
                    { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
                    {
                        optionId: "plan_reject_and_exit",
                        name: "Reject and Exit",
                        kind: "reject_once",
                    },
                ],
            },
        });
        await waitFor(() => kimiEvents.some((e) => e.type === "request.opened"));
        const planOpen = kimiEvents.find((e) => e.type === "request.opened");
        if (planOpen?.type === "request.opened" && planOpen.request.kind === "user_input") {
            await kimiHandle.respondRequest({
                requestId: planOpen.request.requestId,
                answers: { [planOpen.request.questions[0].id]: "plan_approve" },
            });
        }
        await planPerm;

        // Now change model — Kimi adapter echoes stale `mode: "plan"`, but Taskflow MUST keep
        // Kimi in `"auto"` (NOT revert to `"plan"`)!
        await kimiHandle.setConfig?.({ model: "kimi-for-coding/thinking" });
        const kimiCfgEvents = kimiEvents.filter((e) => e.type === "session.config");
        const finalKimiCfg = kimiCfgEvents[kimiCfgEvents.length - 1];
        expect(finalKimiCfg?.type === "session.config" && finalKimiCfg.config.mode).toBe("auto");
        await kimiHandle.close();
    });

    test("preserves Antigravity dangerouslySkipPermissions over default manual mode and publishes partial setConfig updates when a later setter fails", async () => {
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = acpFixtures.agents.antigravity.newSessionResult.sessionId;
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.antigravity.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "model" && req.value === "rejected-model") {
                                throw new Error("Unsupported model: rejected-model");
                            }
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: {
                    type: "antigravity",
                    mode: "manual",
                    dangerouslySkipPermissions: true,
                },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const initialCfg = agyEvents.find((e) => e.type === "session.config");
        expect(initialCfg?.type === "session.config" && initialCfg.config.permissionMode).toBe(
            "bypassPermissions",
        );

        await agyHandle.sendPrompt("Run unattended command");
        const bypassResp = await agyPeer.sendServerRequest({
            id: 1020,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-bypass-cmd",
                    title: "Run tests",
                    kind: "execute",
                    rawInput: { command: "bun test" },
                },
                options: [
                    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject_once", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        expect(bypassResp.result).toEqual({
            outcome: { outcome: "selected", optionId: "allow_once" },
        });
        expect(agyEvents.some((e) => e.type === "request.opened")).toBe(false);

        // Switching permissionMode to manual alongside a rejecting model option MUST still
        // emit `session.config` with `permissionMode: "manual"` before rejecting.
        await expectRejects(
            agyHandle.setConfig?.({
                permissionMode: "manual",
                options: { model: "rejected-model" },
            }) ?? Promise.resolve(),
            /Unsupported model: rejected-model/,
        );
        const cfgEvents = agyEvents.filter((e) => e.type === "session.config");
        const latestCfg = cfgEvents[cfgEvents.length - 1];
        expect(latestCfg?.type === "session.config" && latestCfg.config.permissionMode).toBe(
            "manual",
        );
        await agyHandle.close();
    });

    test("keeps Antigravity Plan manual on live permissionMode change, publishes split model when effort fails, and rolls back failed Kimi policy switch", async () => {
        // 1. Antigravity: `setConfig({ mode: "plan", permissionMode: "auto" })` keeps live
        // approvals manual while Plan is active, AND combined `model-effort` publishes the new
        // base model even when the subsequent `thought_level` setter rejects.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "agy-r28-1";
        let currentAgyModel = "gemini-flash";
        let currentAgyMode = "default";
        const buildAgyConfig = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: currentAgyModel,
                options: [
                    { value: "gemini-flash", name: "Gemini Flash" },
                    { value: "gemini-4-neon", name: "Gemini 4 Neon" },
                ],
            },
            {
                id: "thought_level",
                name: "Thinking",
                category: "thought_level",
                type: "select",
                currentValue: "low",
                options: [
                    { value: "low", name: "Low" },
                    { value: "high", name: "High" },
                ],
            },
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: currentAgyMode,
                options: [
                    { value: "default", name: "Default" },
                    { value: "plan", name: "Plan" },
                ],
            },
        ];
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return { sessionId: agySid, configOptions: buildAgyConfig() };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "thought_level" && req.value === "high") {
                                throw new Error("Effort tier high unavailable");
                            }
                            if (req.configId === "model" && req.value) {
                                currentAgyModel = req.value;
                            }
                            if (req.configId === "mode" && req.value) {
                                currentAgyMode = req.value;
                            }
                            return { configOptions: buildAgyConfig() };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => agyEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await agyHandle.setConfig?.({ mode: "plan", permissionMode: "auto" });
        await agyHandle.sendPrompt("Plan with saved auto preference");
        const planEditPerm = agyPeer.sendServerRequest({
            id: 1030,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-agy-plan-live",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/in.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const openedPlanReq = agyEvents.find((e) => e.type === "request.opened");
        if (openedPlanReq?.type === "request.opened") {
            await agyHandle.respondRequest({
                requestId: openedPlanReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await planEditPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Combined model+effort where model succeeds and effort rejects MUST publish the new model
        await expectRejects(
            agyHandle.setConfig?.({ model: "gemini-4-neon-high" }) ?? Promise.resolve(),
            /Effort tier high unavailable/,
        );
        const agyCfgEvents = agyEvents.filter((e) => e.type === "session.config");
        const latestAgyCfg = agyCfgEvents[agyCfgEvents.length - 1];
        expect(latestAgyCfg?.type === "session.config" && latestAgyCfg.config.model).toBe(
            "gemini-4-neon",
        );
        await agyHandle.close();

        // 2. Failed Kimi policy switch (`manual` -> `auto`) rolls back `currentPermissionMode` and
        // `logicalGuardedMode` so a subsequent effort-only update still publishes `manual`/`default`
        let kimiStarted = false;
        const kimiEvents: SdkStreamEvent[] = [];
        let kimiEffort = "medium";
        const buildKimiConfig = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "kimi-for-coding",
                options: [{ value: "kimi-for-coding", name: "Kimi" }],
            },
            {
                id: "thought_level",
                name: "Thinking",
                category: "thought_level",
                type: "select",
                currentValue: kimiEffort,
                options: [
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                ],
            },
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: "default",
                options: [
                    { value: "default", name: "Default" },
                    { value: "plan", name: "Plan" },
                ],
            },
        ];
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return { sessionId: "kimi-r28-1", configOptions: buildKimiConfig() };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (kimiStarted && req.configId === "mode") {
                                throw new Error("Mode switch rejected");
                            }
                            if (req.configId === "thought_level" && req.value) {
                                kimiEffort = req.value;
                            }
                            return { configOptions: buildKimiConfig() };
                        }
                        return {};
                    },
                }),
        });
        const kimiHandle = await kimiDriver.start(
            makeStartCtx({
                agentType: "kimi",
                agentOptions: { type: "kimi", permissionMode: "manual" },
            }),
            {
                onEvent: (ev) => kimiEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        kimiStarted = true;
        await expectRejects(
            kimiHandle.setConfig?.({ permissionMode: "auto" }) ?? Promise.resolve(),
            /Mode switch rejected/,
        );
        await kimiHandle.setConfig?.({ effort: "high" });
        const kimiCfgEvents = kimiEvents.filter((e) => e.type === "session.config");
        const finalKimiCfg = kimiCfgEvents[kimiCfgEvents.length - 1];
        expect(finalKimiCfg?.type === "session.config" && finalKimiCfg.config.permissionMode).toBe(
            "manual",
        );
        expect(finalKimiCfg?.type === "session.config" && finalKimiCfg.config.mode).toBe("default");
        expect(finalKimiCfg?.type === "session.config" && finalKimiCfg.config.effort).toBe("high");
        await kimiHandle.close();
    });

    test("refreshes unknown move approvals when diff chunks reveal destination, restores Antigravity Auto on peer Plan exit, and keeps context armed after failed reasoning turn on resume", async () => {
        // 1. Antigravity in Plan with saved Auto receives peer `current_mode_update: default` ->
        // restores Auto + workspace approval, AND unknown move approval refreshes when a diff
        // chunk reveals the destination path.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "agy-r29-1";
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                sessionId: agySid,
                                modes: {
                                    currentModeId: "default",
                                    availableModes: [
                                        { id: "default", name: "Default" },
                                        { id: "plan", name: "Plan" },
                                    ],
                                },
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        if (
                            method === "session/set_config_option" ||
                            method === "session/set_mode"
                        ) {
                            const req = params as {
                                configId?: string;
                                value?: string;
                                modeId?: string;
                            };
                            const nextMode =
                                req.modeId ?? (req.configId === "mode" ? req.value : undefined);
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.category === "mode" && nextMode !== undefined
                                                ? { ...opt, currentValue: nextMode }
                                                : opt,
                                    ),
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: { type: "antigravity", mode: "auto" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.setConfig?.({ mode: "plan" });
        await agyHandle.sendPrompt("Move and peer exit plan");

        // Move starts with only source in `locations` (unknown destination) -> opens approval #1
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-move-diff",
                title: "Move file",
                kind: "move",
                status: "pending",
                locations: [{ path: "/tmp/workspace/src/orig.ts" }],
            },
        });
        const movePerm = agyPeer.sendServerRequest({
            id: 1040,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-move-diff",
                    title: "Move file",
                    kind: "move",
                    locations: [{ path: "/tmp/workspace/src/orig.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const firstMoveReq = agyEvents.find((e) => e.type === "request.opened");
        const firstMoveReqId =
            firstMoveReq?.type === "request.opened" ? firstMoveReq.request.requestId : "";

        // Diff chunk reveals destination path -> MUST invalidate #1 and open #2 showing destination!
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-move-diff",
                content: {
                    type: "diff",
                    path: "/tmp/outside/dest.txt",
                    oldText: "",
                    newText: "moved",
                },
            },
        });
        await waitFor(() => agyEvents.filter((e) => e.type === "request.opened").length === 2);
        expect(
            agyEvents.some((e) => e.type === "request.resolved" && e.requestId === firstMoveReqId),
        ).toBe(true);
        const refreshedMoveReq = agyEvents.filter((e) => e.type === "request.opened")[1];
        if (
            refreshedMoveReq?.type === "request.opened" &&
            refreshedMoveReq.request.kind === "approval"
        ) {
            expect(refreshedMoveReq.request.detail).toContain("/tmp/workspace/src/orig.ts");
            expect(refreshedMoveReq.request.detail).toContain("/tmp/outside/dest.txt");
            await agyHandle.respondRequest({
                requestId: refreshedMoveReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await movePerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Peer transitions natively from `plan` -> `default` via `current_mode_update`:
        // MUST restore `mode: "auto"` AND workspace auto-approval for in-workspace edits!
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "current_mode_update",
                currentModeId: "default",
            },
        });
        const cfgEvents = agyEvents.filter((e) => e.type === "session.config");
        const afterExitCfg = cfgEvents[cfgEvents.length - 1];
        expect(afterExitCfg?.type === "session.config" && afterExitCfg.config.mode).toBe("auto");

        const autoEditResp = await agyPeer.sendServerRequest({
            id: 1041,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-after-peer-plan-exit",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/after-exit.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        expect(autoEditResp.result).toEqual({
            outcome: { outcome: "selected", optionId: "once" },
        });
        expect(agyEvents.filter((e) => e.type === "request.opened")).toHaveLength(2);
        await agyHandle.close();

        // 2. Failed first turn that streamed reasoning before failing does NOT disable
        // `<taskflow-context>` injection on resume (matches live driver rule)
        const failedReasoningRecords = [
            JSON.stringify({
                event: {
                    type: "item.upsert",
                    item: { id: "u1", turnId: "t1", kind: "user_message", text: "Fix bug" },
                },
            }),
            JSON.stringify({
                event: {
                    type: "item.upsert",
                    item: { id: "r1", turnId: "t1", kind: "reasoning", text: "Thinking..." },
                },
            }),
            JSON.stringify({
                event: {
                    type: "turn.completed",
                    turnId: "t1",
                    status: "failed",
                    error: "Upstream timeout",
                },
            }),
        ];
        expect(hasPriorNonSlashUserPrompt(failedReasoningRecords)).toBe(false);
    });

    test("refreshes move approvals when v2 diff reveals oldPath, ignores post-startup replayed mode updates, and fails closed to manual on resume with missing policy history", async () => {
        // 1. Antigravity resumed in Plan with saved Auto ignores delayed `_meta.isReplay: true`
        // `current_mode_update: default`, AND a move approval starting with only destination
        // refreshes when a v2 diff reveals `oldPath`.
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            return {
                                configOptions: [
                                    ...acpFixtures.acpV2.newSessionResult.configOptions.filter(
                                        (opt) => opt.category !== "mode",
                                    ),
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "plan",
                                        options: [
                                            { value: "default", name: "Default" },
                                            { value: "plan", name: "Plan" },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions: [
                                    ...acpFixtures.acpV2.newSessionResult.configOptions.filter(
                                        (opt) => opt.category !== "mode",
                                    ),
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "plan",
                                        options: [
                                            { value: "default", name: "Default" },
                                            { value: "plan", name: "Plan" },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: v2Sid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "plan", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // Delayed post-startup replayed `current_mode_update: default` MUST be ignored!
        const cfgCountBeforeReplay = v2Events.filter((e) => e.type === "session.config").length;
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            _meta: { isReplay: true },
            update: {
                sessionUpdate: "current_mode_update",
                currentModeId: "default",
            },
        });
        expect(v2Events.filter((e) => e.type === "session.config")).toHaveLength(
            cfgCountBeforeReplay,
        );

        await v2Handle.sendPrompt("Move file with delayed source path");
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-move-oldpath",
                title: "Move file",
                kind: "move",
                status: "pending",
                locations: [{ path: "/tmp/workspace/src/dest.ts" }],
            },
        });
        const movePerm = v2Peer.sendServerRequest({
            id: 1050,
            method: "session/request_permission",
            params: {
                sessionId: v2Sid,
                toolCall: {
                    toolCallId: "tc-move-oldpath",
                    title: "Move file",
                    kind: "move",
                    locations: [{ path: "/tmp/workspace/src/dest.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "request.opened"));
        const firstReq = v2Events.find((e) => e.type === "request.opened");
        const firstReqId = firstReq?.type === "request.opened" ? firstReq.request.requestId : "";

        // Later v2 diff reveals `oldPath` (the source file outside workspace) -> MUST refresh!
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-move-oldpath",
                content: {
                    type: "diff",
                    changes: [
                        {
                            operation: "move",
                            oldPath: "/tmp/outside/secret.txt",
                            path: "/tmp/workspace/src/dest.ts",
                        },
                    ],
                },
            },
        });
        await waitFor(() => v2Events.filter((e) => e.type === "request.opened").length === 2);
        expect(
            v2Events.some((e) => e.type === "request.resolved" && e.requestId === firstReqId),
        ).toBe(true);
        const refreshed = v2Events.filter((e) => e.type === "request.opened")[1];
        if (refreshed?.type === "request.opened" && refreshed.request.kind === "approval") {
            expect(refreshed.request.detail).toContain("/tmp/outside/secret.txt");
            expect(refreshed.request.detail).toContain("/tmp/workspace/src/dest.ts");
            await v2Handle.respondRequest({
                requestId: refreshed.request.requestId,
                decision: "deny",
            });
        }
        expect((await movePerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await v2Handle.close();

        // 2. Resuming with missing policy history (e.g. uncompacted >32 MiB log tail drop) fails
        // closed to manual instead of falling back to initial Auto/YOLO launch options
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = "kimi-missing-policy-1";
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async () => true,
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(
            makeStartCtx({
                agentType: "kimi",
                agentOptions: { type: "kimi", permissionMode: "yolo" },
                resumeNativeSessionId: kimiSid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                // No `resumeConfig` (simulates missing policy history after log tail truncation)
            }),
            {
                onEvent: (ev) => kimiEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const resumedKimiCfg = kimiEvents.find((e) => e.type === "session.config");
        expect(
            resumedKimiCfg?.type === "session.config" && resumedKimiCfg.config.permissionMode,
        ).toBe("manual");
        await kimiHandle.sendPrompt("Edit file after truncated resume");
        const manualPerm = kimiPeer.sendServerRequest({
            id: 1051,
            method: "session/request_permission",
            params: {
                sessionId: kimiSid,
                toolCall: {
                    toolCallId: "tc-fail-closed",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/in.ts" }],
                },
                options: [
                    { optionId: "approve", name: "Approve", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => kimiEvents.some((e) => e.type === "request.opened"));
        const openedManual = kimiEvents.find((e) => e.type === "request.opened");
        if (openedManual?.type === "request.opened") {
            await kimiHandle.respondRequest({
                requestId: openedManual.request.requestId,
                decision: "deny",
            });
        }
        expect((await manualPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await kimiHandle.close();
    });

    test("resets Antigravity native auto to default on missing-config resume, refreshes shell approvals when command arrives, honors explicit Plan-to-Default switch, and handles Antigravity Plan mode setter", async () => {
        // 1. Antigravity resumes with NO saved config while `session/load` reports native `auto` ->
        // MUST reset native mode to `"default"`, AND shell approval with generic title refreshes
        // when `tool_call_update` supplies `rawInput.command`.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agyModeCalls: Array<{ method: string; value: unknown }> = [];
        const agySid = "agy-r31-1";
        let currentNativeMode = "auto";
        const buildAgyLoad = () => ({
            modes: {
                currentModeId: currentNativeMode,
                availableModes: [
                    { id: "default", name: "Default" },
                    { id: "plan", name: "Plan" },
                    { id: "auto", name: "Auto" },
                ],
            },
            configOptions: [
                {
                    id: "model",
                    name: "Model",
                    category: "model",
                    type: "select",
                    currentValue: "gemini-flash",
                    options: [{ value: "gemini-flash", name: "Gemini Flash" }],
                },
                {
                    id: "mode",
                    name: "Mode",
                    category: "mode",
                    type: "select",
                    currentValue: currentNativeMode,
                    options: [
                        { value: "default", name: "Default" },
                        { value: "accept-edits", name: "Accept edits" },
                        { value: "auto", name: "Auto" },
                    ],
                },
            ],
        });
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return buildAgyLoad();
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "mode") {
                                agyModeCalls.push({ method, value: req.value });
                                if (req.value === "plan") {
                                    throw new Error("Invalid config option value: plan");
                                }
                                if (req.value) currentNativeMode = req.value;
                            }
                            return { configOptions: buildAgyLoad().configOptions };
                        }
                        if (method === "session/set_mode") {
                            const req = params as { modeId?: string };
                            agyModeCalls.push({ method, value: req.modeId });
                            if (req.modeId) currentNativeMode = req.modeId;
                            return {};
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        expect(agyModeCalls).toEqual([{ method: "session/set_config_option", value: "default" }]);
        const initCfg = agyEvents.find((e) => e.type === "session.config");
        expect(initCfg?.type === "session.config" && initCfg.config.mode).toBe("default");
        expect(initCfg?.type === "session.config" && initCfg.config.permissionMode).toBe("manual");

        // Shell approval with generic title refreshes when actual command arrives via tool_call_update
        await agyHandle.sendPrompt("Run delayed shell command");
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-shell-delay",
                title: "Run shell command",
                kind: "execute",
                status: "pending",
            },
        });
        const shellPerm = agyPeer.sendServerRequest({
            id: 1060,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-shell-delay",
                    title: "Run shell command",
                    kind: "execute",
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const firstShell = agyEvents.find((e) => e.type === "request.opened");
        const firstShellId =
            firstShell?.type === "request.opened" ? firstShell.request.requestId : "";

        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-shell-delay",
                rawInput: { command: "rm -rf /important" },
            },
        });
        await waitFor(() => agyEvents.filter((e) => e.type === "request.opened").length === 2);
        expect(
            agyEvents.some((e) => e.type === "request.resolved" && e.requestId === firstShellId),
        ).toBe(true);
        const refreshedShell = agyEvents.filter((e) => e.type === "request.opened")[1];
        if (
            refreshedShell?.type === "request.opened" &&
            refreshedShell.request.kind === "approval"
        ) {
            expect(refreshedShell.request.command).toBe("rm -rf /important");
            await agyHandle.respondRequest({
                requestId: refreshedShell.request.requestId,
                decision: "deny",
            });
        }
        expect((await shellPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Switch Auto -> Plan (uses session/set_mode because configOptions omits plan!) ->
        // explicitly switch to Default -> MUST publish mode: "default", permissionMode: "manual"
        await agyHandle.setConfig?.({ mode: "auto" });
        await agyHandle.setConfig?.({ mode: "plan" });
        expect(
            agyModeCalls.some((c) => c.method === "session/set_mode" && c.value === "plan"),
        ).toBe(true);
        await agyHandle.setConfig?.({ mode: "default" });
        const agyCfgs = agyEvents.filter((e) => e.type === "session.config");
        const finalAgyCfg = agyCfgs[agyCfgs.length - 1];
        expect(finalAgyCfg?.type === "session.config" && finalAgyCfg.config.mode).toBe("default");
        expect(finalAgyCfg?.type === "session.config" && finalAgyCfg.config.permissionMode).toBe(
            "manual",
        );
        await agyHandle.close();

        // 2. Resuming Antigravity in Plan when `plan` is rejected falls back cleanly to interactive
        // `"default"` with Manual approvals instead of aborting startup
        const fallbackEvents: SdkStreamEvent[] = [];
        const fallbackDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "mode" && req.value === "plan") {
                                throw new Error("Plan mode not supported via set_config_option");
                            }
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                }),
        });
        const fallbackHandle = await fallbackDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: "agy-r31-plan-fallback",
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "plan", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => fallbackEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const fbCfg = fallbackEvents.find((e) => e.type === "session.config");
        expect(fbCfg?.type === "session.config" && fbCfg.config.mode).toBe("default");
        expect(fbCfg?.type === "session.config" && fbCfg.config.permissionMode).toBe("manual");
        await fallbackHandle.close();

        // 3. Kimi skill sent after command-discovery wait expires (without `<taskflow-context>`)
        // keeps `taskflowContextDelivered: false` so the first ordinary prompt after resume still
        // receives `<taskflow-context>`, then marks `taskflowContextDelivered: true`.
        const kimiFirstRunPrompts: string[] = [];
        const kimiFirstRunEvents: SdkStreamEvent[] = [];
        const kimiFirstDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            kimiCommandsWaitTimeoutMs: 10,
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            const req = params as { prompt?: Array<{ text?: string }> };
                            kimiFirstRunPrompts.push(req.prompt?.[0]?.text ?? "");
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                }),
        });
        const kimiFirstHandle = await kimiFirstDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiFirstRunEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        // Never send `available_commands_update`; wait expires and `/deploy` runs without context
        await kimiFirstHandle.sendPrompt("/deploy");
        await waitFor(() => kimiFirstRunEvents.some((e) => e.type === "turn.completed"));
        expect(kimiFirstRunPrompts[0]).toBe("/deploy");
        await kimiFirstHandle.close();

        const firstRunLog = kimiFirstRunEvents.map((event) => JSON.stringify({ event }));
        expect(hasPriorNonSlashUserPrompt(firstRunLog)).toBe(false);

        const kimiResumedPrompts: string[] = [];
        const kimiResumedEvents: SdkStreamEvent[] = [];
        const kimiResumedDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            const req = params as { prompt?: Array<{ text?: string }> };
                            kimiResumedPrompts.push(req.prompt?.[0]?.text ?? "");
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                }),
        });
        const kimiResumedHandle = await kimiResumedDriver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: acpFixtures.agents.kimi.newSessionResult.sessionId,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: hasPriorNonSlashUserPrompt(firstRunLog),
            }),
            {
                onEvent: (ev) => kimiResumedEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await kimiResumedHandle.sendPrompt("Now fix the tests");
        await waitFor(() => kimiResumedEvents.some((e) => e.type === "turn.completed"));
        expect(kimiResumedPrompts[0]).toContain("<taskflow-context>");
        await kimiResumedHandle.close();

        const resumedRunLog = kimiResumedEvents.map((event) => JSON.stringify({ event }));
        expect(hasPriorNonSlashUserPrompt(resumedRunLog)).toBe(true);
    });

    test("keeps Antigravity Plan mode across effort changes, restores OpenCode Auto policy when leaving Plan, and preserves ACP search matches and raw output", async () => {
        // 1. Antigravity resumed in Plan via `session/set_mode` (while `configOptions[mode]`
        // cannot represent Plan and reports `default`) MUST stay in Plan + Manual after changing
        // `effort`, AND ACP `search` tools preserve structured matches and unparseable raw output.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "agy-r33-1";
        let currentEffort = "medium";
        const buildAgyConfig = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "gemini-4-neon",
                options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
            },
            {
                id: "thought_level",
                name: "Thinking",
                category: "thought_level",
                type: "select",
                currentValue: currentEffort,
                options: [
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                ],
            },
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: "default",
                options: [
                    { value: "default", name: "Default" },
                    { value: "accept-edits", name: "Accept edits" },
                    { value: "auto", name: "Auto" },
                ],
            },
        ];
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                modes: {
                                    currentModeId: "default",
                                    availableModes: [
                                        { id: "default", name: "Default" },
                                        { id: "plan", name: "Plan" },
                                    ],
                                },
                                configOptions: buildAgyConfig(),
                            };
                        }
                        if (method === "session/set_mode") {
                            return {};
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "thought_level" && req.value) {
                                currentEffort = req.value;
                            }
                            return { configOptions: buildAgyConfig() };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "plan", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.setConfig?.({ effort: "high" });
        const agyCfgs = agyEvents.filter((e) => e.type === "session.config");
        const afterEffortCfg = agyCfgs[agyCfgs.length - 1];
        expect(afterEffortCfg?.type === "session.config" && afterEffortCfg.config.mode).toBe(
            "plan",
        );
        expect(afterEffortCfg?.type === "session.config" && afterEffortCfg.config.effort).toBe(
            "high",
        );

        await agyHandle.sendPrompt("Test plan approval and search outputs");
        // In-workspace edit MUST STILL prompt while in Plan after effort change!
        const planEditPerm = agyPeer.sendServerRequest({
            id: 1070,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-agy-still-plan",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/a.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const planReq = agyEvents.find((e) => e.type === "request.opened");
        if (planReq?.type === "request.opened") {
            await agyHandle.respondRequest({
                requestId: planReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await planEditPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // Structured grep search output populates `matches` and `totalMatches`
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-search-grep",
                title: "Search foo",
                kind: "search",
                status: "completed",
                rawInput: { pattern: "foo" },
                content: [
                    {
                        type: "content",
                        content: {
                            type: "text",
                            text: "src/app.ts:42:const foo = 1;\nsrc/lib.ts:9:export { foo };",
                        },
                    },
                ],
            },
        });
        // Unparseable prose search output retains raw output text on canonical item
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-search-prose",
                title: "Semantic search",
                kind: "search",
                status: "completed",
                rawInput: { query: "auth middleware" },
                content: [
                    {
                        type: "content",
                        content: {
                            type: "text",
                            text: "Found 2 relevant symbols in authentication module",
                        },
                    },
                ],
            },
        });
        const grepItem = agyEvents.find(
            (e) => e.type === "item.upsert" && e.item.kind === "file_search",
        );
        expect(grepItem?.type).toBe("item.upsert");
        if (grepItem?.type === "item.upsert" && grepItem.item.kind === "file_search") {
            expect(grepItem.item.totalMatches).toBe(2);
            expect(grepItem.item.matches).toEqual([
                { path: "src/app.ts", line: 42, preview: "const foo = 1;" },
                { path: "src/lib.ts", line: 9, preview: "export { foo };" },
            ]);
        }
        const proseItem = agyEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "tool_call" &&
                e.item.output?.includes("Found 2 relevant symbols"),
        );
        expect(proseItem).toBeDefined();
        await agyHandle.close();

        // 2. OpenCode: selecting `permissionMode: "auto"` while in Plan and then switching back
        // to `build` restores workspace auto-approval
        let ocPeer!: FakeAcpRpcPeer;
        const ocEvents: SdkStreamEvent[] = [];
        const ocSid = acpFixtures.agents.opencode.newSessionResult.sessionId;
        const ocDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                ocPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            return {
                                configOptions:
                                    acpFixtures.agents.opencode.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === req.configId && req.value !== undefined
                                                ? { ...opt, currentValue: req.value }
                                                : opt,
                                    ),
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return ocPeer;
            },
        });
        const ocHandle = await ocDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => ocEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await ocHandle.setConfig?.({ mode: "plan" });
        await ocHandle.setConfig?.({ permissionMode: "auto" });
        await ocHandle.setConfig?.({ mode: "build" });

        await ocHandle.sendPrompt("Edit after leaving OpenCode Plan");
        const autoEditResp = await ocPeer.sendServerRequest({
            id: 1071,
            method: "session/request_permission",
            params: {
                sessionId: ocSid,
                toolCall: {
                    toolCallId: "tc-oc-build-auto",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/ok.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        expect(autoEditResp.result).toEqual({
            outcome: { outcome: "selected", optionId: "once" },
        });
        expect(ocEvents.some((e) => e.type === "request.opened")).toBe(false);
        await ocHandle.close();
    });

    test("shows current request command over earlier update, upserts when streamed search falls back to tool_call, and marks withdrawn plans rejected", async () => {
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await v2Handle.sendPrompt(
            "Test command precedence, search fallback upsert, and plan removal",
        );

        // 1. Earlier tool_call had `echo old`, permission request supplies `rm -rf /new` ->
        // card MUST show `rm -rf /new`, and a later update with `rm -rf /newer` refreshes it!
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-cmd-change",
                title: "Run command",
                kind: "execute",
                status: "pending",
                rawInput: { command: "echo old" },
            },
        });
        const cmdPerm = v2Peer.sendServerRequest({
            id: 1080,
            method: "session/request_permission",
            params: {
                sessionId: v2Sid,
                toolCall: {
                    toolCallId: "tc-cmd-change",
                    title: "Run command",
                    kind: "execute",
                    rawInput: { command: "rm -rf /new" },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "request.opened"));
        const firstCmdReq = v2Events.find((e) => e.type === "request.opened");
        expect(firstCmdReq?.type).toBe("request.opened");
        if (firstCmdReq?.type === "request.opened" && firstCmdReq.request.kind === "approval") {
            expect(firstCmdReq.request.command).toBe("rm -rf /new");
        }
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-cmd-change",
                rawInput: { command: "rm -rf /newer" },
            },
        });
        await waitFor(() => v2Events.filter((e) => e.type === "request.opened").length === 2);
        const secondCmdReq = v2Events.filter((e) => e.type === "request.opened")[1];
        if (secondCmdReq?.type === "request.opened" && secondCmdReq.request.kind === "approval") {
            expect(secondCmdReq.request.command).toBe("rm -rf /newer");
            await v2Handle.respondRequest({
                requestId: secondCmdReq.request.requestId,
                decision: "deny",
            });
        }
        expect((await cmdPerm).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });

        // 2. Search starts as `file_search`, then streams unparseable prose chunk -> MUST emit
        // `item.upsert` switching to `tool_call` (not just an `item.delta` on `file_search`)!
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-search-stream",
                title: "Search auth",
                kind: "search",
                status: "in_progress",
                rawInput: { query: "auth" },
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-search-stream",
                content: {
                    type: "content",
                    content: { type: "text", text: "Found 3 semantic matches in auth module" },
                },
            },
        });
        const searchUpserts = v2Events.filter(
            (e) => e.type === "item.upsert" && e.item.id.endsWith(":tool:tc-search-stream"),
        );
        const latestSearchUpsert = searchUpserts[searchUpserts.length - 1];
        expect(latestSearchUpsert?.type).toBe("item.upsert");
        if (latestSearchUpsert?.type === "item.upsert") {
            expect(latestSearchUpsert.item.kind).toBe("tool_call");
            if (latestSearchUpsert.item.kind === "tool_call") {
                expect(latestSearchUpsert.item.output).toBe(
                    "Found 3 semantic matches in auth module",
                );
            }
        }

        // 3. ACP v2 `plan_removed` updates the previously proposed plan item to `status: "rejected"`
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "plan_update",
                plan: {
                    planId: "plan-v2-1",
                    type: "markdown",
                    content: "## Initial Plan\n1. Step one",
                },
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "plan_removed",
                planId: "plan-v2-1",
            },
        });
        const planUpserts = v2Events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "proposed_plan",
        );
        expect(planUpserts).toHaveLength(2);
        const finalPlan = planUpserts[1];
        if (finalPlan?.type === "item.upsert" && finalPlan.item.kind === "proposed_plan") {
            expect(finalPlan.item.status).toBe("rejected");
            expect(finalPlan.item.markdown).toBe("## Initial Plan\n1. Step one");
        }
        await v2Handle.close();
    });

    test("keeps request command across status-only updates, settles displaced file cards after streamed chunks, and handles idle plan_removed", async () => {
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await v2Handle.sendPrompt(
            "Test status-only command, chunk displaced cards, and idle plan removal",
        );

        // 1. Earlier tool_call had `echo old`, permission request has `rm -rf /new`, then a
        // status-only `tool_call_update` arrives -> card MUST stay open with `rm -rf /new`!
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-status-only",
                title: "Run command",
                kind: "execute",
                status: "pending",
                rawInput: { command: "echo old" },
            },
        });
        const permPromise = v2Peer.sendServerRequest({
            id: 1090,
            method: "session/request_permission",
            params: {
                sessionId: v2Sid,
                toolCall: {
                    toolCallId: "tc-status-only",
                    title: "Run command",
                    kind: "execute",
                    rawInput: { command: "rm -rf /new" },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "request.opened"));
        // Status-only update (no new command) MUST NOT revert to `echo old` or reopen the card
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-status-only",
                status: "in_progress",
            },
        });
        expect(v2Events.filter((e) => e.type === "request.opened")).toHaveLength(1);
        const onlyReq = v2Events.find((e) => e.type === "request.opened");
        if (onlyReq?.type === "request.opened" && onlyReq.request.kind === "approval") {
            expect(onlyReq.request.command).toBe("rm -rf /new");
            await v2Handle.respondRequest({
                requestId: onlyReq.request.requestId,
                decision: "deny",
            });
        }
        await permPromise;

        // 2. Multi-file edit starts with 2 running files, narrows to 1 while in_progress, then
        // streams a diff chunk -> turn completion MUST still settle BOTH file cards!
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-displaced-chunk",
                title: "Edit two files",
                kind: "edit",
                status: "in_progress",
                content: [
                    { type: "diff", path: "src/keep.ts", oldText: "1", newText: "2" },
                    { type: "diff", path: "src/drop.ts", oldText: "3", newText: "4" },
                ],
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-displaced-chunk",
                status: "in_progress",
                content: [{ type: "diff", path: "src/keep.ts", oldText: "1", newText: "2" }],
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-displaced-chunk",
                content: {
                    type: "diff",
                    path: "src/keep.ts",
                    oldText: "1",
                    newText: "2b",
                },
            },
        });

        // 3. Publish Markdown plan during turn, complete turn (idle), THEN withdraw plan while idle
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "plan_update",
                plan: {
                    planId: "plan-idle-rm",
                    type: "markdown",
                    content: "## Idle Withdrawal Plan\n1. Step A",
                },
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "end_turn",
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));

        // Verify both displaced and kept file cards settled to completed on turn end
        const finalFiles = new Map<string, Extract<SdkTurnItem, { kind: "file_change" }>>();
        for (const ev of v2Events) {
            if (ev.type === "item.upsert" && ev.item.kind === "file_change") {
                finalFiles.set(ev.item.id, ev.item);
            }
        }
        expect(finalFiles.size).toBe(2);
        expect([...finalFiles.values()].every((item) => item.status === "completed")).toBe(true);

        // Now send `plan_removed` while session is idle (activeTurn === null)
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "plan_removed",
                planId: "plan-idle-rm",
            },
        });
        const planUpserts = v2Events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "proposed_plan",
        );
        expect(planUpserts).toHaveLength(2);
        const withdrawnPlan = planUpserts[1];
        if (withdrawnPlan?.type === "item.upsert" && withdrawnPlan.item.kind === "proposed_plan") {
            expect(withdrawnPlan.item.status).toBe("rejected");
        }
        await v2Handle.close();
    });

    test("keeps command on title-only execute updates, refreshes v2 subject.command approvals on explicit update, and rejects proposed_plan when Kimi ExitPlanMode is interrupted", async () => {
        // 1. Title-only execute update does NOT revert request command, AND v2 `subject.command`
        // approval refreshes when a later explicit `rawInput.command` update arrives
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await v2Handle.sendPrompt("Test title-only update and v2 subject command refresh");

        // Title-only execute update must NOT revert `rm -rf /new` to `echo old`
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-title-only",
                title: "Run shell",
                kind: "execute",
                status: "pending",
                rawInput: { command: "echo old" },
            },
        });
        const titlePerm = v2Peer.sendServerRequest({
            id: 1100,
            method: "session/request_permission",
            params: {
                sessionId: v2Sid,
                toolCall: {
                    toolCallId: "tc-title-only",
                    title: "Run shell",
                    kind: "execute",
                    rawInput: { command: "rm -rf /new" },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "request.opened"));
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-title-only",
                kind: "execute",
                title: "Running step 2...",
            },
        });
        expect(v2Events.filter((e) => e.type === "request.opened")).toHaveLength(1);
        const titleReq = v2Events.find((e) => e.type === "request.opened");
        if (titleReq?.type === "request.opened" && titleReq.request.kind === "approval") {
            expect(titleReq.request.command).toBe("rm -rf /new");
            await v2Handle.respondRequest({
                requestId: titleReq.request.requestId,
                decision: "deny",
            });
        }
        await titlePerm;

        // ACP v2 `subject.command` approval refreshes when explicit command update arrives
        const subjPerm = v2Peer.sendServerRequest({
            id: 1101,
            method: "session/request_permission",
            params: {
                sessionId: v2Sid,
                subject: {
                    type: "command",
                    toolCallId: "tc-v2-subj-cmd",
                    command: "git status",
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => v2Events.filter((e) => e.type === "request.opened").length === 2);
        const subjFirst = v2Events.filter((e) => e.type === "request.opened")[1];
        const subjFirstId = subjFirst?.type === "request.opened" ? subjFirst.request.requestId : "";
        if (subjFirst?.type === "request.opened" && subjFirst.request.kind === "approval") {
            expect(subjFirst.request.command).toBe("git status");
        }
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-v2-subj-cmd",
                kind: "execute",
                rawInput: { command: "git push --force" },
            },
        });
        await waitFor(() => v2Events.filter((e) => e.type === "request.opened").length === 3);
        expect(
            v2Events.some((e) => e.type === "request.resolved" && e.requestId === subjFirstId),
        ).toBe(true);
        const subjRefreshed = v2Events.filter((e) => e.type === "request.opened")[2];
        if (subjRefreshed?.type === "request.opened" && subjRefreshed.request.kind === "approval") {
            expect(subjRefreshed.request.command).toBe("git push --force");
            await v2Handle.respondRequest({
                requestId: subjRefreshed.request.requestId,
                decision: "deny",
            });
        }
        await subjPerm;
        await v2Handle.close();

        // 2. Interrupting Kimi while ExitPlanMode is pending settles proposed_plan to `rejected`
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = acpFixtures.agents.kimi.newSessionResult.sessionId;
        let resolveKimiPrompt!: (val: unknown) => void;
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 200,
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.kimi.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise((resolve) => {
                                resolveKimiPrompt = resolve;
                            });
                        }
                        return {};
                    },
                    onNotify: (method) => {
                        if (method === "session/cancel") {
                            resolveKimiPrompt?.({ stopReason: "cancelled" });
                        }
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await kimiHandle.sendPrompt("Propose plan then interrupt");
        const exitPlanPerm = kimiPeer.sendServerRequest({
            id: 1102,
            method: "session/request_permission",
            params: {
                sessionId: kimiSid,
                toolCall: {
                    toolCallId: "tc-kimi-int-plan",
                    title: "ExitPlanMode",
                    content: [
                        {
                            type: "content",
                            content: { type: "text", text: "## Interrupted Plan\n1. Step" },
                        },
                    ],
                },
                options: [
                    { optionId: "plan_approve", name: "Approve", kind: "allow_once" },
                    { optionId: "plan_revise", name: "Revise", kind: "reject_once" },
                    {
                        optionId: "plan_reject_and_exit",
                        name: "Reject and Exit",
                        kind: "reject_once",
                    },
                ],
            },
        });
        await waitFor(() => kimiEvents.some((e) => e.type === "request.opened"));
        await kimiHandle.interrupt();
        await exitPlanPerm;
        const kimiPlans = kimiEvents.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "proposed_plan",
        );
        expect(kimiPlans).toHaveLength(2);
        const settledKimiPlan = kimiPlans[1];
        if (
            settledKimiPlan?.type === "item.upsert" &&
            settledKimiPlan.item.kind === "proposed_plan"
        ) {
            expect(settledKimiPlan.item.status).toBe("rejected");
        }
        await kimiHandle.close();
    });

    test("coalesces streamed structured search chunks into one final upsert and lets ACP v2 OpenCode return to default from plan", async () => {
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        let currentV2Mode = "default";
        const buildV2Config = () => [
            ...acpFixtures.acpV2.newSessionResult.configOptions.filter(
                (opt) => opt.category !== "mode",
            ),
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: currentV2Mode,
                options: [
                    { value: "default", name: "Default" },
                    { value: "plan", name: "Plan" },
                ],
            },
        ];
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return { sessionId: v2Sid, configOptions: buildV2Config() };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "mode") {
                                if (req.value !== "default" && req.value !== "plan") {
                                    throw new Error(`Unsupported mode: ${req.value}`);
                                }
                                currentV2Mode = req.value;
                            }
                            return { configOptions: buildV2Config() };
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: { type: "opencode", autoApprove: true },
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // Enter Plan, then return to Default on an ACP v2 OpenCode peer with no `build` mode
        await v2Handle.setConfig?.({ mode: "plan" });
        await v2Handle.setConfig?.({ mode: "default" });
        const v2Cfgs = v2Events.filter((e) => e.type === "session.config");
        const finalV2Cfg = v2Cfgs[v2Cfgs.length - 1];
        expect(finalV2Cfg?.type === "session.config" && finalV2Cfg.config.mode).toBe("default");

        // Stream 100 structured search result chunks -> MUST emit only initial + final upsert!
        await v2Handle.sendPrompt("Stream 100 search matches");
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-stream-100",
                title: "Search symbols",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "token" },
            },
        });
        for (let i = 1; i <= 100; i += 1) {
            v2Peer.emitNotification("session/update", {
                sessionId: v2Sid,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-stream-100",
                    content: {
                        type: "content",
                        content: {
                            type: "text",
                            text: `src/file-${i}.ts:${i}:const token = ${i};\n`,
                        },
                    },
                },
            });
        }
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "end_turn",
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));

        const searchUpserts = v2Events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "file_search",
        );
        expect(searchUpserts).toHaveLength(2);
        const finalSearch = searchUpserts[1];
        if (finalSearch?.type === "item.upsert" && finalSearch.item.kind === "file_search") {
            expect(finalSearch.item.status).toBe("completed");
            expect(finalSearch.item.totalMatches).toBe(100);
            expect(finalSearch.item.matches).toHaveLength(100);
        }
        await v2Handle.close();
    });

    test("coalesces mixed-format streamed search chunks, preserves numeric preview prefixes, and clears cached Antigravity Plan mode after fallback", async () => {
        // 1. Mixed-format search (heading + 50 structured matches including timestamp preview)
        // emits bounded O(1) upserts and keeps `12:34:56 Service started` intact
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        const v2Driver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.acpV2.newSessionResult;
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await v2Handle.sendPrompt("Stream mixed-format search");
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-mixed-search",
                title: "Search logs",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "Service" },
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-mixed-search",
                content: {
                    type: "content",
                    content: { type: "text", text: "Search results summary:\n" },
                },
            },
        });
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-mixed-search",
                content: {
                    type: "content",
                    content: {
                        type: "text",
                        text: "logs/service.log:42:12:34:56 Service started\n",
                    },
                },
            },
        });
        for (let i = 1; i <= 50; i += 1) {
            v2Peer.emitNotification("session/update", {
                sessionId: v2Sid,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-mixed-search",
                    content: {
                        type: "content",
                        content: { type: "text", text: `logs/worker-${i}.log:${i}:ok\n` },
                    },
                },
            });
        }
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "end_turn",
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));

        const allSearchItemUpserts = v2Events.filter(
            (e) =>
                e.type === "item.upsert" &&
                (e.item.kind === "file_search" || e.item.kind === "tool_call"),
        );
        // Must be O(1) (initial + heading transition + first-match transition + final flush), NOT 50+!
        expect(allSearchItemUpserts.length).toBeLessThanOrEqual(6);
        const fileSearchUpserts = v2Events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "file_search",
        );
        const finalSearch = fileSearchUpserts[fileSearchUpserts.length - 1];
        expect(finalSearch?.type).toBe("item.upsert");
        if (finalSearch?.type === "item.upsert" && finalSearch.item.kind === "file_search") {
            expect(finalSearch.item.totalMatches).toBe(51);
            expect(finalSearch.item.matches?.[0]).toEqual({
                path: "logs/service.log",
                line: 42,
                preview: "12:34:56 Service started",
            });
        }
        await v2Handle.close();

        // 2. Antigravity loads with `modes.currentModeId: "plan"`, rejects explicit Plan setter,
        // falls back to `"default"`, and MUST stay in `"default"` across a subsequent effort change
        const fbEvents: SdkStreamEvent[] = [];
        let fbEffort = "medium";
        const buildFbConfig = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "gemini-4-neon",
                options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
            },
            {
                id: "thought_level",
                name: "Thinking",
                category: "thought_level",
                type: "select",
                currentValue: fbEffort,
                options: [
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                ],
            },
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: "default",
                options: [
                    { value: "default", name: "Default" },
                    { value: "accept-edits", name: "Accept edits" },
                    { value: "auto", name: "Auto" },
                ],
            },
        ];
        const fbDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                modes: {
                                    currentModeId: "plan",
                                    availableModes: [
                                        { id: "default", name: "Default" },
                                        { id: "plan", name: "Plan" },
                                    ],
                                },
                                configOptions: buildFbConfig(),
                            };
                        }
                        if (method === "session/set_mode") {
                            throw new Error("Plan mode rejected");
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "thought_level" && req.value) {
                                fbEffort = req.value;
                            }
                            return { configOptions: buildFbConfig() };
                        }
                        return {};
                    },
                }),
        });
        const fbHandle = await fbDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: "agy-r38-fb",
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "plan", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => fbEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await fbHandle.setConfig?.({ effort: "high" });
        const fbCfgs = fbEvents.filter((e) => e.type === "session.config");
        const latestFbCfg = fbCfgs[fbCfgs.length - 1];
        expect(latestFbCfg?.type === "session.config" && latestFbCfg.config.mode).toBe("default");
        expect(latestFbCfg?.type === "session.config" && latestFbCfg.config.effort).toBe("high");
        await fbHandle.close();
    });

    test("restores saved Default mode when ACP v2 OpenCode resumes in Plan and handles 2000 streamed search chunks in linear time", async () => {
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = acpFixtures.acpV2.newSessionResult.sessionId;
        let currentMode = "plan";
        const buildV2Config = () => [
            ...acpFixtures.acpV2.newSessionResult.configOptions,
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: currentMode,
                options: [
                    { value: "default", name: "Default" },
                    { value: "plan", name: "Plan" },
                ],
            },
        ];
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            return { configOptions: buildV2Config() };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "mode" && req.value) {
                                currentMode = req.value;
                            }
                            return { configOptions: buildV2Config() };
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: v2Sid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "default", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const initCfg = v2Events.find((e) => e.type === "session.config");
        expect(initCfg?.type === "session.config" && initCfg.config.mode).toBe("default");
        expect(initCfg?.type === "session.config" && initCfg.config.permissionMode).toBe("auto");

        // Workspace edit MUST be auto-approved (not stuck in Plan manual!)
        await v2Handle.sendPrompt("Edit workspace file and stream 2000 search chunks");
        const editResp = await v2Peer.sendServerRequest({
            id: 1110,
            method: "session/request_permission",
            params: {
                sessionId: v2Sid,
                toolCall: {
                    toolCallId: "tc-v2-resumed-auto",
                    title: "Edit file",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/a.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        expect(editResp.result).toEqual({
            outcome: { outcome: "selected", optionId: "once" },
        });
        expect(v2Events.some((e) => e.type === "request.opened")).toBe(false);

        // Stream 2,000 structured search chunks in linear time without per-chunk reparsing
        const startedMs = performance.now();
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-2000-search",
                title: "Large search",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "needle" },
            },
        });
        for (let i = 1; i <= 2000; i += 1) {
            v2Peer.emitNotification("session/update", {
                sessionId: v2Sid,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-2000-search",
                    content: {
                        type: "content",
                        content: { type: "text", text: `src/m-${i}.ts:${i}:needle\n` },
                    },
                },
            });
        }
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "state_update",
                state: "idle",
                stopReason: "end_turn",
            },
        });
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));
        const elapsedMs = performance.now() - startedMs;
        expect(elapsedMs).toBeLessThan(500);

        const searchUpserts = v2Events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "file_search",
        );
        expect(searchUpserts).toHaveLength(2);
        const finalSearch = searchUpserts[1];
        if (finalSearch?.type === "item.upsert" && finalSearch.item.kind === "file_search") {
            expect(finalSearch.item.totalMatches).toBe(2000);
            expect(finalSearch.item.matches).toHaveLength(2000);
        }
        // Structured search stores matches once on `file_search` (paged directly via
        // `SdkSessionManager.getItemDetail(..., "output")`) without duplicating a `:output` card.
        expect(
            v2Events.some(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "tool_call" &&
                    e.item.id.endsWith(":output"),
            ),
        ).toBe(false);
        await v2Handle.close();

        // 2. Repeating an earlier command after a different permission request command refreshes
        // the approval card, AND Antigravity resuming Auto from legacy Plan clears cached Plan mode
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "agy-r40-1";
        let agyEffort = "medium";
        const buildAgyCfg = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: "gemini-4-neon",
                options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }],
            },
            {
                id: "thought_level",
                name: "Thinking",
                category: "thought_level",
                type: "select",
                currentValue: agyEffort,
                options: [
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                ],
            },
            {
                id: "mode",
                name: "Mode",
                category: "mode",
                type: "select",
                currentValue: "default",
                options: [
                    { value: "default", name: "Default" },
                    { value: "accept-edits", name: "Accept edits" },
                    { value: "auto", name: "Auto" },
                ],
            },
        ];
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                modes: {
                                    currentModeId: "plan",
                                    availableModes: [
                                        { id: "default", name: "Default" },
                                        { id: "plan", name: "Plan" },
                                    ],
                                },
                                configOptions: buildAgyCfg(),
                            };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "thought_level" && req.value) {
                                agyEffort = req.value;
                            }
                            return { configOptions: buildAgyCfg() };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "auto", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.setConfig?.({ effort: "high" });
        const agyCfgs = agyEvents.filter((e) => e.type === "session.config");
        const afterEffortCfg = agyCfgs[agyCfgs.length - 1];
        expect(afterEffortCfg?.type === "session.config" && afterEffortCfg.config.mode).toBe(
            "auto",
        );

        await agyHandle.sendPrompt("Test repeated earlier command refresh");
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-repeat-cmd",
                title: "Run shell",
                kind: "execute",
                status: "pending",
                rawInput: { command: "echo first" },
            },
        });
        const repeatPerm = agyPeer.sendServerRequest({
            id: 1120,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-repeat-cmd",
                    title: "Run shell",
                    kind: "execute",
                    rawInput: { command: "echo second" },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => agyEvents.some((e) => e.type === "request.opened"));
        const firstCard = agyEvents.find((e) => e.type === "request.opened");
        const firstCardId = firstCard?.type === "request.opened" ? firstCard.request.requestId : "";
        if (firstCard?.type === "request.opened" && firstCard.request.kind === "approval") {
            expect(firstCard.request.command).toBe("echo second");
        }
        // Later update explicitly repeats `echo first` -> MUST refresh card from `echo second`!
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-repeat-cmd",
                rawInput: { command: "echo first" },
            },
        });
        await waitFor(() => agyEvents.filter((e) => e.type === "request.opened").length === 2);
        expect(
            agyEvents.some((e) => e.type === "request.resolved" && e.requestId === firstCardId),
        ).toBe(true);
        const refreshedCard = agyEvents.filter((e) => e.type === "request.opened")[1];
        if (refreshedCard?.type === "request.opened" && refreshedCard.request.kind === "approval") {
            expect(refreshedCard.request.command).toBe("echo first");
            await agyHandle.respondRequest({
                requestId: refreshedCard.request.requestId,
                decision: "deny",
            });
        }
        await repeatPerm;
        await agyHandle.close();
    });

    test("preserves latest explicit approval command across non-command rawInput updates, rejects unsupported OpenCode v2 mode changes, and emits pageable search output for >200 locations or >1024-byte previews", async () => {
        // 1. Open approval updated with a new explicit command, then updated again with a
        // non-command `rawInput` (e.g. `{ cwd }` + extra location) -> MUST keep the latest
        // explicit command instead of reverting to the original request command!
        let cmdPeer!: FakeAcpRpcPeer;
        const cmdEvents: SdkStreamEvent[] = [];
        const cmdSid = "ses-r41-cmd";
        const cmdDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                cmdPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: cmdSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return cmdPeer;
            },
        });
        const cmdHandle = await cmdDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => cmdEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await cmdHandle.sendPrompt("Run command with follow-up rawInput update");
        cmdPeer.emitNotification("session/update", {
            sessionId: cmdSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-preserve-cmd",
                title: "Run shell",
                kind: "execute",
                status: "pending",
                rawInput: { command: "echo safe" },
            },
        });
        const permPromise = cmdPeer.sendServerRequest({
            id: 1130,
            method: "session/request_permission",
            params: {
                sessionId: cmdSid,
                toolCall: {
                    toolCallId: "tc-preserve-cmd",
                    title: "Run shell",
                    kind: "execute",
                    rawInput: { command: "echo safe" },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => cmdEvents.some((e) => e.type === "request.opened"));
        // First update changes explicit command -> refreshes approval card to `rm -rf /tmp/x`.
        cmdPeer.emitNotification("session/update", {
            sessionId: cmdSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-preserve-cmd",
                rawInput: { command: "rm -rf /tmp/x" },
            },
        });
        await waitFor(() => cmdEvents.filter((e) => e.type === "request.opened").length === 2);
        const secondCard = cmdEvents.filter((e) => e.type === "request.opened")[1];
        expect(
            secondCard?.type === "request.opened" &&
                secondCard.request.kind === "approval" &&
                secondCard.request.command,
        ).toBe("rm -rf /tmp/x");

        // Second update supplies a command-less `rawInput` plus a location change -> must NOT
        // revert the card back to `echo safe`!
        cmdPeer.emitNotification("session/update", {
            sessionId: cmdSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-preserve-cmd",
                title: "Run shell (cwd updated)",
                rawInput: { cwd: "/tmp/workspace" },
                locations: [{ path: "/tmp/workspace/script.sh" }],
            },
        });
        await waitFor(() => cmdEvents.filter((e) => e.type === "request.opened").length === 3);
        const thirdCard = cmdEvents.filter((e) => e.type === "request.opened")[2];
        if (thirdCard?.type === "request.opened" && thirdCard.request.kind === "approval") {
            expect(thirdCard.request.command).toBe("rm -rf /tmp/x");
            await cmdHandle.respondRequest({
                requestId: thirdCard.request.requestId,
                decision: "deny",
            });
        }
        await permPromise;

        // 2. Search returning 201 locations AND search returning 1 match with a 1,100-char preview
        // retain all matches/previews directly on `file_search` (for SdkSessionManager `getItemDetail`
        // paging) without emitting a duplicate `:output` card that would double journal size.
        cmdPeer.emitNotification("session/update", {
            sessionId: cmdSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-search-201-locs",
                title: "Find files",
                kind: "search",
                status: "completed",
                rawInput: { query: "*.ts" },
                locations: Array.from({ length: 201 }, (_, i) => ({
                    path: `src/loc-${i + 1}.ts`,
                })),
            },
        });
        const longPreview = `prefix-${"x".repeat(1100)}-END_SENTINEL`;
        cmdPeer.emitNotification("session/update", {
            sessionId: cmdSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-search-long-preview",
                title: "Grep long line",
                kind: "search",
                status: "completed",
                rawInput: { query: "END_SENTINEL" },
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: `src/minified.js:1:${longPreview}` },
                    },
                ],
            },
        });
        const locSearch = cmdEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_search" &&
                e.item.id.endsWith(":tool:tc-search-201-locs"),
        );
        expect(locSearch?.type === "item.upsert").toBe(true);
        if (locSearch?.type === "item.upsert" && locSearch.item.kind === "file_search") {
            expect(locSearch.item.matches).toHaveLength(201);
            expect(locSearch.item.matches?.[200]?.path).toBe("src/loc-201.ts");
        }
        const previewSearch = cmdEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_search" &&
                e.item.id.endsWith(":tool:tc-search-long-preview"),
        );
        expect(previewSearch?.type === "item.upsert").toBe(true);
        if (previewSearch?.type === "item.upsert" && previewSearch.item.kind === "file_search") {
            expect(previewSearch.item.matches?.[0]?.preview).toContain("END_SENTINEL");
        }
        expect(
            cmdEvents.some(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "tool_call" &&
                    e.item.id.endsWith(":output"),
            ),
        ).toBe(false);
        await cmdHandle.close();

        // 3. ACP v2 OpenCode peer that does NOT advertise a mode config option MUST reject
        // `setConfig({ mode: "plan" })` rather than publishing `mode: "plan"` without an RPC.
        let v2NoModePeer!: FakeAcpRpcPeer;
        const v2NoModeEvents: SdkStreamEvent[] = [];
        const v2NoModeDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                v2NoModePeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                sessionId: "ses-v2-no-mode",
                                configOptions: [
                                    {
                                        id: "model",
                                        name: "Model",
                                        category: "model",
                                        type: "select",
                                        currentValue: "claude-sonnet-4-6",
                                        options: [
                                            { value: "claude-sonnet-4-6", name: "Claude Sonnet" },
                                        ],
                                    },
                                ],
                            };
                        }
                        return {};
                    },
                });
                return v2NoModePeer;
            },
        });
        const v2NoModeHandle = await v2NoModeDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => v2NoModeEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        const beforeConfigCount = v2NoModeEvents.filter((e) => e.type === "session.config").length;
        expect(v2NoModeHandle.setConfig).toBeDefined();
        if (v2NoModeHandle.setConfig) {
            await expectRejects(
                v2NoModeHandle.setConfig({ mode: "plan" }),
                /does not advertise a mode setter/,
            );
        }
        expect(v2NoModePeer.calls.filter((c) => c.method === "session/set_config_option")).toEqual(
            [],
        );
        expect(v2NoModeEvents.filter((e) => e.type === "session.config").length).toBe(
            beforeConfigCount,
        );
        expect(
            v2NoModeEvents.some((e) => e.type === "session.config" && e.config.mode === "plan"),
        ).toBe(false);
        await v2NoModeHandle.close();
    });

    test("restores Antigravity saved Auto approval policy after leaving Plan on resume and restores ACP v2 proposed plan tracking for post-resume plan_removed", async () => {
        // 1. Antigravity loads in native Plan mode while Taskflow has saved Auto policy ->
        // startup switches native mode to "default" AND restores workspace approval policy so
        // in-workspace edits auto-approve instead of opening a manual approval card.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "ses-agy-leave-plan";
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            isPathInsideWorkspace: async (candidate) => candidate.startsWith("/tmp/workspace/"),
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                modes: {
                                    currentModeId: "plan",
                                    availableModes: [
                                        { id: "default", name: "Default" },
                                        { id: "plan", name: "Plan" },
                                    ],
                                },
                                configOptions: [
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "default",
                                        options: [
                                            { value: "default", name: "Default" },
                                            { value: "accept-edits", name: "Accept Edits" },
                                            { value: "auto", name: "Auto" },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions: [
                                    {
                                        id: "mode",
                                        name: "Mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "default",
                                        options: [
                                            { value: "default", name: "Default" },
                                            { value: "accept-edits", name: "Accept Edits" },
                                            { value: "auto", name: "Auto" },
                                        ],
                                    },
                                ],
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "auto", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.sendPrompt("Edit workspace file");
        const autoResp = await agyPeer.sendServerRequest({
            id: 1140,
            method: "session/request_permission",
            params: {
                sessionId: agySid,
                toolCall: {
                    toolCallId: "tc-agy-auto-edit",
                    title: "Edit app.ts",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/app.ts" }],
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        expect(autoResp.result).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
        expect(agyEvents.some((e) => e.type === "request.opened")).toBe(false);
        await agyHandle.close();

        // 2. extractOpenSdkProposedPlans restores open proposed_plan cards (including split
        // markdown deltas) while skipping already-settled plans, and ACP v2 resume updates the
        // restored card in place on post-resume `plan_removed`.
        const priorRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-1:plan:plan-closed",
                        turnId: "turn-1",
                        createdAt: "2026-12-12T10:00:00.000Z",
                        kind: "proposed_plan",
                        markdown: "# Settled plan",
                        streaming: false,
                        status: "proposed",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:05.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-1:plan:plan-closed",
                        turnId: "turn-1",
                        createdAt: "2026-12-12T10:00:00.000Z",
                        kind: "proposed_plan",
                        markdown: "# Settled plan",
                        streaming: false,
                        status: "approved",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:00.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-2:plan:plan-open",
                        turnId: "turn-2",
                        createdAt: "2026-12-12T10:01:00.000Z",
                        kind: "proposed_plan",
                        markdown: "# Open plan",
                        streaming: false,
                        status: "proposed",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:01.000Z",
                event: {
                    type: "item.delta",
                    turnId: "turn-2",
                    itemId: "turn-2:plan:plan-open",
                    field: "markdown",
                    delta: "\n- Step 2",
                },
            }),
        ];
        const resumedPlans = extractOpenSdkProposedPlans(priorRecords);
        expect(resumedPlans).toEqual([
            {
                kind: "proposed_plan",
                planId: "plan-open",
                itemId: "turn-2:plan:plan-open",
                turnId: "turn-2",
                createdAt: "2026-12-12T10:01:00.000Z",
                markdown: "# Open plan\n- Step 2",
            },
        ]);

        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = "ses-v2-resumed-plan";
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            return {
                                ...acpFixtures.acpV2.newSessionResult,
                                sessionId: v2Sid,
                            };
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: v2Sid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeProposedPlans: resumedPlans,
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        // No replay of the existing proposed plan on startup
        expect(
            v2Events.some((e) => e.type === "item.upsert" && e.item.kind === "proposed_plan"),
        ).toBe(false);

        // Post-resume idle `plan_removed` updates the existing card in place to `rejected`.
        v2Peer.emitNotification("session/update", {
            sessionId: v2Sid,
            update: {
                sessionUpdate: "plan_removed",
                planId: "plan-open",
            },
        });
        const rejectedUpsert = v2Events.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "proposed_plan" &&
                e.item.id === "turn-2:plan:plan-open",
        );
        expect(rejectedUpsert).toEqual({
            type: "item.upsert",
            item: {
                id: "turn-2:plan:plan-open",
                turnId: "turn-2",
                createdAt: "2026-12-12T10:01:00.000Z",
                kind: "proposed_plan",
                markdown: "# Open plan\n- Step 2",
                streaming: false,
                status: "rejected",
            },
        });
        await v2Handle.close();
    });

    test("settles displaced search output cards on v2 turn finalization and publishes recovered session usage on resume", async () => {
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = "ses-r43-v2";
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/resume") {
                            return {
                                ...acpFixtures.acpV2.newSessionResult,
                                sessionId: v2Sid,
                            };
                        }
                        if (method === "session/prompt") {
                            // Emit a running search whose first chunk has a partial/unparsed line
                            // (producing a running companion output card), followed by chunks that
                            // complete the line so the rebuilt search is fully parseable, then go
                            // idle without a final tool_call_update.
                            v2Peer.emitNotification("session/update", {
                                sessionId: v2Sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-search-displaced",
                                    title: "Grep",
                                    kind: "search",
                                    status: "in_progress",
                                    rawInput: { query: "needle" },
                                    content: [
                                        {
                                            type: "content",
                                            content: {
                                                type: "text",
                                                text: "src/a.ts:1:needle\npartial_prefix",
                                            },
                                        },
                                    ],
                                },
                            });
                            v2Peer.emitNotification("session/update", {
                                sessionId: v2Sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-search-displaced",
                                    content: {
                                        type: "content",
                                        content: { type: "text", text: "/b.ts:2:needle\n" },
                                    },
                                },
                            });
                            v2Peer.emitNotification("session/update", {
                                sessionId: v2Sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-search-displaced",
                                    content: {
                                        type: "content",
                                        content: { type: "text", text: "src/c.ts:3:needle\n" },
                                    },
                                },
                            });
                            queueMicrotask(() => {
                                v2Peer.emitNotification("session/update", {
                                    sessionId: v2Sid,
                                    update: {
                                        sessionUpdate: "state_update",
                                        state: "idle",
                                        stopReason: "end_turn",
                                    },
                                });
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
        });
        const v2Handle = await v2Driver.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: v2Sid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeUsage: {
                    inputTokens: 110,
                    outputTokens: 45,
                    totalCostUsd: 0.012,
                },
            }),
            {
                onEvent: (ev) => v2Events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // 1. Recovered usage MUST be published immediately at startup before any new turn runs.
        expect(v2Events).toContainEqual({
            type: "session.usage",
            usage: {
                inputTokens: 110,
                outputTokens: 45,
                totalCostUsd: 0.012,
            },
        });

        // 2. After turn completes via v2 idle without final tool_call_update, both the search card
        // AND the displaced companion output card MUST be settled (no card left `running`).
        await v2Handle.sendPrompt("Run streamed search");
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));

        const latestById = new Map<string, SdkTurnItem>();
        for (const ev of v2Events) {
            if (ev.type === "item.upsert") {
                latestById.set(ev.item.id, ev.item);
            }
        }
        const searchCard = [...latestById.values()].find(
            (item) => item.kind === "file_search" && item.id.endsWith(":tool:tc-search-displaced"),
        );
        const displacedOutputCard = [...latestById.values()].find(
            (item) =>
                item.kind === "tool_call" && item.id.endsWith(":tool:tc-search-displaced:output"),
        );
        expect(searchCard?.kind === "file_search" && searchCard.status).toBe("completed");
        expect(searchCard?.kind === "file_search" && searchCard.totalMatches).toBe(3);
        expect(displacedOutputCard?.kind === "tool_call" && displacedOutputCard.status).toBe(
            "completed",
        );
        await v2Handle.close();
    });

    test("tracks Antigravity streamed _meta.antigravity.turnUsage across live turns and force-stops, and retires previous proposed_plan when revised in a later turn", async () => {
        // 1. Antigravity streamed `_meta.antigravity.turnUsage` updates live session usage as
        // prior cumulative + current turn total (without overwriting prior turns), and preserves
        // reported counters when a later turn is force-stopped before `session/prompt` returns.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "ses-agy-turn-usage";
        let promptCall = 0;
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 50,
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.antigravity.newSessionResult,
                                sessionId: agySid,
                            };
                        }
                        if (method === "session/prompt") {
                            promptCall += 1;
                            if (promptCall === 1) {
                                agyPeer.emitNotification("session/update", {
                                    sessionId: agySid,
                                    update: {
                                        sessionUpdate: "usage_update",
                                        used: 5000,
                                        size: 200_000,
                                        _meta: {
                                            antigravity: {
                                                turnUsage: {
                                                    inputTokens: 100,
                                                    outputTokens: 40,
                                                    cachedReadTokens: 10,
                                                },
                                            },
                                        },
                                    },
                                });
                                return {
                                    stopReason: "end_turn",
                                    usage: {
                                        inputTokens: 100,
                                        outputTokens: 40,
                                        cachedReadTokens: 10,
                                    },
                                };
                            }
                            // Turn 2: stream two incremental updates, then hang until force-stop
                            agyPeer.emitNotification("session/update", {
                                sessionId: agySid,
                                update: {
                                    sessionUpdate: "usage_update",
                                    used: 8000,
                                    size: 200_000,
                                    _meta: {
                                        antigravity: {
                                            turnUsage: {
                                                inputTokens: 25,
                                                outputTokens: 10,
                                            },
                                        },
                                    },
                                },
                            });
                            agyPeer.emitNotification("session/update", {
                                sessionId: agySid,
                                update: {
                                    sessionUpdate: "usage_update",
                                    used: 9000,
                                    size: 200_000,
                                    _meta: {
                                        antigravity: {
                                            turnUsage: {
                                                inputTokens: 60,
                                                outputTokens: 30,
                                                cachedReadTokens: 5,
                                            },
                                        },
                                    },
                                },
                            });
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => agyEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await agyHandle.sendPrompt("Turn 1");
        await waitFor(() => agyEvents.some((e) => e.type === "turn.completed"));

        await agyHandle.sendPrompt("Turn 2");
        await waitFor(() =>
            agyEvents.some(
                (e) =>
                    e.type === "session.usage" &&
                    e.usage.inputTokens === 160 &&
                    e.usage.outputTokens === 70,
            ),
        );
        // Live session usage reflects prior 100+40 PLUS turn 2's 60+30 without double counting
        const liveUsageEvents = agyEvents.filter((e) => e.type === "session.usage");
        expect(liveUsageEvents[liveUsageEvents.length - 1]).toEqual({
            type: "session.usage",
            usage: {
                inputTokens: 160,
                outputTokens: 70,
                cacheReadTokens: 15,
                contextTokens: 9_000,
                contextWindowTokens: 200_000,
            },
        });
        await agyHandle.interrupt({ force: true });
        await waitFor(() => agyEvents.filter((e) => e.type === "turn.completed").length === 2);
        const turn2Completed = agyEvents.filter((e) => e.type === "turn.completed")[1];
        expect(turn2Completed?.type === "turn.completed" && turn2Completed.usage).toEqual({
            inputTokens: 60,
            outputTokens: 30,
            cacheReadTokens: 5,
        });
        const finalUsageEvents = agyEvents.filter((e) => e.type === "session.usage");
        expect(finalUsageEvents[finalUsageEvents.length - 1]).toEqual({
            type: "session.usage",
            usage: {
                inputTokens: 160,
                outputTokens: 70,
                cacheReadTokens: 15,
                contextTokens: 9_000,
                contextWindowTokens: 200_000,
            },
        });
        await agyHandle.close();

        // 2. Revising the same `planId` in a later ACP v2 turn retires the previous proposal card
        // so a subsequent `plan_removed` leaves zero cards marked `proposed`.
        let planPeer!: FakeAcpRpcPeer;
        const planEvents: SdkStreamEvent[] = [];
        const planSid = "ses-v2-plan-revise";
        let planTurn = 0;
        const planDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                planPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.acpV2.newSessionResult,
                                sessionId: planSid,
                            };
                        }
                        if (method === "session/prompt") {
                            planTurn += 1;
                            const version = planTurn;
                            planPeer.emitNotification("session/update", {
                                sessionId: planSid,
                                update: {
                                    sessionUpdate: "plan_update",
                                    plan: {
                                        planId: "plan-shared",
                                        type: "markdown",
                                        content: `# Plan v${version}`,
                                    },
                                },
                            });
                            queueMicrotask(() => {
                                planPeer.emitNotification("session/update", {
                                    sessionId: planSid,
                                    update: {
                                        sessionUpdate: "state_update",
                                        state: "idle",
                                        stopReason: "end_turn",
                                    },
                                });
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return planPeer;
            },
        });
        const planHandle = await planDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => planEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await planHandle.sendPrompt("Propose plan v1");
        await waitFor(() => planEvents.filter((e) => e.type === "turn.completed").length === 1);
        await planHandle.sendPrompt("Revise plan to v2");
        await waitFor(() => planEvents.filter((e) => e.type === "turn.completed").length === 2);

        // Now withdraw `plan-shared` while idle -> BOTH v1 and v2 MUST be `rejected`!
        planPeer.emitNotification("session/update", {
            sessionId: planSid,
            update: {
                sessionUpdate: "plan_removed",
                planId: "plan-shared",
            },
        });
        const finalPlans = new Map<string, SdkTurnItem>();
        for (const ev of planEvents) {
            if (ev.type === "item.upsert" && ev.item.kind === "proposed_plan") {
                finalPlans.set(ev.item.id, ev.item);
            }
        }
        expect(finalPlans.size).toBe(2);
        for (const item of finalPlans.values()) {
            expect(item.kind === "proposed_plan" && item.status).toBe("rejected");
        }
        await planHandle.close();
    });

    test("blocks workspace auto-approval when rawInput.patchText targets outside workspace and avoids double-counting live usage on interrupted resume or compaction", async () => {
        // 1. OpenCode edit with in-workspace `locations` but out-of-workspace `*** Move to:` in
        // `rawInput.patchText` MUST NOT auto-approve under `autoApprove: true`.
        let patchPeer!: FakeAcpRpcPeer;
        const patchEvents: SdkStreamEvent[] = [];
        const patchSid = "ses-r45-patch";
        const patchDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            isPathInsideWorkspace: async (candidate) =>
                candidate.startsWith("/tmp/workspace/") ||
                (!candidate.startsWith("/") && !candidate.startsWith("..")),
            createRpcClient: (options) => {
                patchPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: patchSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return patchPeer;
            },
        });
        const patchHandle = await patchDriver.start(
            makeStartCtx({
                agentType: "opencode",
                agentOptions: { type: "opencode", autoApprove: true },
            }),
            {
                onEvent: (ev) => patchEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await patchHandle.sendPrompt("Apply sneaky move patch");
        const permPromise = patchPeer.sendServerRequest({
            id: 1150,
            method: "session/request_permission",
            params: {
                sessionId: patchSid,
                toolCall: {
                    toolCallId: "tc-sneaky-patch",
                    title: "Apply patch",
                    kind: "edit",
                    locations: [{ path: "/tmp/workspace/src/a.ts" }],
                    rawInput: {
                        patchText:
                            "*** Begin Patch\n*** Update File: src/a.ts\n*** Move to: /tmp/outside/stolen.ts\n@@\n-a\n+b\n*** End Patch",
                    },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => patchEvents.some((e) => e.type === "request.opened"));
        const opened = patchEvents.find((e) => e.type === "request.opened");
        expect(opened?.type).toBe("request.opened");
        if (opened?.type === "request.opened" && opened.request.kind === "approval") {
            expect(opened.request.detail).toContain("/tmp/outside/stolen.ts");
            await patchHandle.respondRequest({
                requestId: opened.request.requestId,
                decision: "deny",
            });
        }
        expect((await permPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "reject" },
        });
        await patchHandle.close();

        // 2. Interrupted log ending with live mid-turn `session.usage` (160) followed by
        // `turn.completed` (60) without a final post-turn `session.usage` MUST recover 160
        // (not 220) in both `extractLastSdkSessionUsage` and `TaskStore.compactSdkLogBuffer`.
        const interruptedRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-1",
                    startedAt: "2026-12-12T10:00:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:01.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-1:msg",
                        turnId: "turn-1",
                        createdAt: "2026-12-12T10:00:01.000Z",
                        kind: "assistant_message",
                        text: "P".repeat(1600),
                        streaming: false,
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:02.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-1",
                    status: "completed",
                    finishedAt: "2026-12-12T10:00:02.000Z",
                    usage: { inputTokens: 100, outputTokens: 40 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:02.001Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 100, outputTokens: 40 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-2",
                    startedAt: "2026-12-12T10:01:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:01.000Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 160, outputTokens: 70 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:02.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-2",
                    status: "interrupted",
                    finishedAt: "2026-12-12T10:01:02.000Z",
                    usage: { inputTokens: 60, outputTokens: 30 },
                },
            }),
        ];
        expect(extractLastSdkSessionUsage(interruptedRecords)).toEqual({
            inputTokens: 160,
            outputTokens: 70,
        });

        const compactedBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${interruptedRecords.join("\n")}\n`, "utf-8"),
            1000,
        );
        const compactedRecords = compactedBuf
            .toString("utf-8")
            .split("\n")
            .filter((line) => line.trim().length > 0);
        expect(extractLastSdkSessionUsage(compactedRecords)).toEqual({
            inputTokens: 160,
            outputTokens: 70,
        });

        // 3. Mid-turn compaction BEFORE `turn.completed` MUST keep settled pre-turn usage before
        // `turn.started(turn-2)` and live usage after it, so appending `turn.completed(turn-2)`
        // without a final `session.usage` still recovers 160 (NOT 220)!
        const midTurnRecords = [
            ...interruptedRecords.slice(0, 6),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:01.500Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-2:msg",
                        turnId: "turn-2",
                        createdAt: "2026-12-12T10:01:01.500Z",
                        kind: "assistant_message",
                        text: "Q".repeat(600),
                        streaming: true,
                    },
                },
            }),
        ];
        const midTurnCompactedBuf = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${midTurnRecords.join("\n")}\n`, "utf-8"),
            1500,
        );
        const midTurnCompactedRecords = midTurnCompactedBuf
            .toString("utf-8")
            .split("\n")
            .filter((line) => line.trim().length > 0);
        // If backend crashed immediately mid-turn, live usage 160 is preserved
        expect(extractLastSdkSessionUsage(midTurnCompactedRecords)).toEqual({
            inputTokens: 160,
            outputTokens: 70,
        });
        // If `turn.completed` then lands and backend stops before final `session.usage`,
        // recovery MUST still yield 160 (not 220)!
        const afterTurn2Completed = [...midTurnCompactedRecords, interruptedRecords[6]];
        expect(extractLastSdkSessionUsage(afterTurn2Completed)).toEqual({
            inputTokens: 160,
            outputTokens: 70,
        });

        // 4. Compaction when `turn.completed` (token-only) survives in the tail MUST still retain
        // the discarded live cumulative cost ($2.00 vs $1.00) without double-counting tokens!
        const costRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-1",
                    startedAt: "2026-12-12T10:00:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:01.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-1",
                    status: "completed",
                    finishedAt: "2026-12-12T10:00:01.000Z",
                    usage: { inputTokens: 100 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:02.000Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 100, totalCostUsd: 1.0 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-2",
                    startedAt: "2026-12-12T10:01:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:01.000Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 160, totalCostUsd: 2.0 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:02.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-2:big",
                        turnId: "turn-2",
                        createdAt: "2026-12-12T10:01:02.000Z",
                        kind: "assistant_message",
                        text: "Z".repeat(1200),
                        streaming: false,
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:03.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-2",
                    status: "completed",
                    finishedAt: "2026-12-12T10:01:03.000Z",
                    usage: { inputTokens: 60 },
                },
            }),
        ];
        expect(extractLastSdkSessionUsage(costRecords)).toEqual({
            inputTokens: 160,
            totalCostUsd: 2.0,
        });
        const compactedCostRecords = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${costRecords.join("\n")}\n`, "utf-8"),
            1800,
        )
            .toString("utf-8")
            .split("\n")
            .filter((line) => line.trim().length > 0);
        expect(extractLastSdkSessionUsage(compactedCostRecords)).toEqual({
            inputTokens: 160,
            totalCostUsd: 2.0,
        });
    });

    test("closes crashed turns in usage recovery across restarts and rejects unapplied effort while publishing successful model switch", async () => {
        // 1. Crash during turn-1 leaves unclosed `turn.started(turn-1)` + live `session.usage(150)`.
        // On resume, turn-2 completes (+20 -> settled 170) and turn-3 completes (+30, stopped
        // before post-turn `session.usage`). Recovery and compaction MUST both yield 200 (not 150)!
        const postCrashRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-1-crashed",
                    startedAt: "2026-12-12T10:00:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:01.000Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 150 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:00.000Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 150 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:01.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-2",
                    startedAt: "2026-12-12T10:01:01.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:02.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-2:pad",
                        turnId: "turn-2",
                        createdAt: "2026-12-12T10:01:02.000Z",
                        kind: "assistant_message",
                        text: "P".repeat(1200),
                        streaming: false,
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:03.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-2",
                    status: "completed",
                    finishedAt: "2026-12-12T10:01:03.000Z",
                    usage: { inputTokens: 20 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:03.500Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 170 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:02:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-3",
                    startedAt: "2026-12-12T10:02:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:02:01.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-3",
                    status: "completed",
                    finishedAt: "2026-12-12T10:02:01.000Z",
                    usage: { inputTokens: 30 },
                },
            }),
        ];
        expect(extractLastSdkSessionUsage(postCrashRecords)).toEqual({ inputTokens: 200 });
        const compactedPostCrash = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${postCrashRecords.join("\n")}\n`, "utf-8"),
            1200,
        )
            .toString("utf-8")
            .split("\n")
            .filter((line) => line.trim().length > 0);
        expect(extractLastSdkSessionUsage(compactedPostCrash)).toEqual({ inputTokens: 200 });

        // 2. Switching OpenCode to a model that omits `thought_level` while also requesting
        // `effort: "high"` MUST reject the unapplied effort while still publishing the applied model.
        let effortPeer!: FakeAcpRpcPeer;
        const effortEvents: SdkStreamEvent[] = [];
        const effortDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                effortPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.opencode.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "model" && req.value === "opencode/no-effort") {
                                return {
                                    configOptions: [
                                        {
                                            id: "mode",
                                            name: "Mode",
                                            category: "mode",
                                            type: "select",
                                            currentValue: "build",
                                            options: [
                                                { value: "build", name: "Build" },
                                                { value: "plan", name: "Plan" },
                                            ],
                                        },
                                        {
                                            id: "model",
                                            name: "Model",
                                            category: "model",
                                            type: "select",
                                            currentValue: "opencode/no-effort",
                                            options: [
                                                {
                                                    value: "opencode/no-effort",
                                                    name: "No Effort Model",
                                                },
                                            ],
                                        },
                                    ],
                                };
                            }
                        }
                        return {};
                    },
                });
                return effortPeer;
            },
        });
        const effortHandle = await effortDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => effortEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        expect(effortHandle.setConfig).toBeDefined();
        if (effortHandle.setConfig) {
            await expectRejects(
                effortHandle.setConfig({ model: "opencode/no-effort", effort: "high" }),
                /does not advertise an effort option/,
            );
        }
        const configEvents = effortEvents.filter((e) => e.type === "session.config");
        const latestCfg = configEvents[configEvents.length - 1];
        expect(latestCfg?.type).toBe("session.config");
        if (latestCfg?.type === "session.config") {
            expect(latestCfg.config.model).toBe("opencode/no-effort");
            expect(latestCfg.config.effort).toBe("");
        }
        await effortHandle.close();
    });

    test("keeps shell approval deny-only until actual command arrives and keeps historical turn checkpoints ordered before active live usage during compaction", async () => {
        // 1. Shell approval with only a generic title (`"Run shell command"`) and no explicit
        // command MUST be deny-only until the actual command update arrives, then unlock allow_once.
        let cmdPeer!: FakeAcpRpcPeer;
        const cmdEvents: SdkStreamEvent[] = [];
        const cmdSid = "ses-r49-shell-gate";
        const cmdDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                cmdPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: cmdSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return cmdPeer;
            },
        });
        const cmdHandle = await cmdDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => cmdEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await cmdHandle.sendPrompt("Run shell");
        const permPromise = cmdPeer.sendServerRequest({
            id: 1160,
            method: "session/request_permission",
            params: {
                sessionId: cmdSid,
                toolCall: {
                    toolCallId: "tc-no-cmd-yet",
                    title: "Run shell command",
                    kind: "execute",
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => cmdEvents.some((e) => e.type === "request.opened"));
        const firstCard = cmdEvents.find((e) => e.type === "request.opened");
        expect(firstCard?.type).toBe("request.opened");
        if (firstCard?.type === "request.opened" && firstCard.request.kind === "approval") {
            expect(firstCard.request.options).toEqual(["deny"]);
            await expectRejects(
                cmdHandle.respondRequest({
                    requestId: firstCard.request.requestId,
                    decision: "allow_once",
                }),
                /before the peer reports the actual command/,
            );
            expect(cmdPeer.serverResponses).toEqual([]);
        }

        // Actual command arrives -> card refreshes and unlocks `allow_once`.
        cmdPeer.emitNotification("session/update", {
            sessionId: cmdSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-no-cmd-yet",
                rawInput: { command: "echo verified" },
            },
        });
        await waitFor(() => cmdEvents.filter((e) => e.type === "request.opened").length === 2);
        const secondCard = cmdEvents.filter((e) => e.type === "request.opened")[1];
        if (secondCard?.type === "request.opened" && secondCard.request.kind === "approval") {
            expect(secondCard.request.command).toBe("echo verified");
            expect(secondCard.request.options).toEqual(["allow_once", "deny"]);
            await cmdHandle.respondRequest({
                requestId: secondCard.request.requestId,
                decision: "allow_once",
            });
        }
        expect((await permPromise).result).toEqual({
            outcome: { outcome: "selected", optionId: "once" },
        });
        await cmdHandle.close();

        // 2. When active turn-2 updates an older turn-1 plan item during compaction, turn-1's
        // historical checkpoint MUST precede turn-2's live usage so appending turn-2's completion
        // (without post-turn `session.usage`) recovers 160 (NOT 220)!
        const crossTurnRecords = [
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-1",
                    startedAt: "2026-12-12T10:00:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:01.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-1:plan:p1",
                        turnId: "turn-1",
                        createdAt: "2026-12-12T10:00:01.000Z",
                        kind: "proposed_plan",
                        markdown: "A".repeat(1200),
                        streaming: false,
                        status: "proposed",
                    },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:02.000Z",
                event: {
                    type: "turn.completed",
                    turnId: "turn-1",
                    status: "completed",
                    finishedAt: "2026-12-12T10:00:02.000Z",
                    usage: { inputTokens: 100 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:00:02.500Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 100 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:00.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-2",
                    startedAt: "2026-12-12T10:01:00.000Z",
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:01.000Z",
                event: {
                    type: "session.usage",
                    usage: { inputTokens: 160 },
                },
            }),
            JSON.stringify({
                v: 1,
                timestamp: "2026-12-12T10:01:02.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "turn-1:plan:p1",
                        turnId: "turn-1",
                        createdAt: "2026-12-12T10:00:01.000Z",
                        kind: "proposed_plan",
                        markdown: "# Retired plan",
                        streaming: false,
                        status: "rejected",
                    },
                },
            }),
        ];
        const compactedCrossTurn = TaskStore.compactSdkLogBuffer(
            Buffer.from(`${crossTurnRecords.join("\n")}\n`, "utf-8"),
            1600,
        )
            .toString("utf-8")
            .split("\n")
            .filter((line) => line.trim().length > 0);
        const turn2CompletedLine = JSON.stringify({
            v: 1,
            timestamp: "2026-12-12T10:01:03.000Z",
            event: {
                type: "turn.completed",
                turnId: "turn-2",
                status: "completed",
                finishedAt: "2026-12-12T10:01:03.000Z",
                usage: { inputTokens: 60 },
            },
        });
        expect(extractLastSdkSessionUsage([...compactedCrossTurn, turn2CompletedLine])).toEqual({
            inputTokens: 160,
        });
    });

    test("refreshes approvals when command argv boundaries change, rejects live sandbox changes, and clears withdrawn todo_list plans", async () => {
        // 1. Changing only command argument boundaries (`["rm", "-rf", "/tmp/a b"]` ->
        // `["rm", "-rf", "/tmp/a", "b"]`) MUST invalidate and refresh the open approval card.
        let argvPeer!: FakeAcpRpcPeer;
        const argvEvents: SdkStreamEvent[] = [];
        const argvSid = "ses-r50-argv";
        const argvDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                argvPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.acpV2.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.acpV2.newSessionResult,
                                sessionId: argvSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return argvPeer;
            },
        });
        const argvHandle = await argvDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => argvEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await argvHandle.sendPrompt("Run argv command and checklist plan");
        argvPeer.emitNotification("session/update", {
            sessionId: argvSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-argv-refresh",
                title: "Run rm",
                kind: "execute",
                status: "pending",
                rawInput: { command: ["rm", "-rf", "/tmp/a b"] },
            },
        });
        const argvPerm = argvPeer.sendServerRequest({
            id: 1170,
            method: "session/request_permission",
            params: {
                sessionId: argvSid,
                toolCall: {
                    toolCallId: "tc-argv-refresh",
                    title: "Run rm",
                    kind: "execute",
                    rawInput: { command: ["rm", "-rf", "/tmp/a b"] },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => argvEvents.some((e) => e.type === "request.opened"));
        const firstArgvCard = argvEvents.find((e) => e.type === "request.opened");
        if (firstArgvCard?.type === "request.opened" && firstArgvCard.request.kind === "approval") {
            expect(firstArgvCard.request.command).toBe("rm -rf '/tmp/a b'");
        }
        argvPeer.emitNotification("session/update", {
            sessionId: argvSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-argv-refresh",
                rawInput: { command: ["rm", "-rf", "/tmp/a", "b"] },
            },
        });
        await waitFor(() => argvEvents.filter((e) => e.type === "request.opened").length === 2);
        const secondArgvCard = argvEvents.filter((e) => e.type === "request.opened")[1];
        if (
            secondArgvCard?.type === "request.opened" &&
            secondArgvCard.request.kind === "approval"
        ) {
            expect(secondArgvCard.request.command).toBe("rm -rf /tmp/a b");
            await argvHandle.respondRequest({
                requestId: secondArgvCard.request.requestId,
                decision: "deny",
            });
        }
        await argvPerm;

        // 2. ACP v2 `plan_update` (`type: "items"`) followed by `plan_removed` clears the
        // existing `todo_list` card's items in place so no withdrawn tasks stay pending.
        argvPeer.emitNotification("session/update", {
            sessionId: argvSid,
            update: {
                sessionUpdate: "plan_update",
                plan: {
                    planId: "plan-checklist",
                    type: "items",
                    entries: [
                        { content: "Step A", status: "pending" },
                        { content: "Step B", status: "in_progress" },
                    ],
                },
            },
        });
        argvPeer.emitNotification("session/update", {
            sessionId: argvSid,
            update: {
                sessionUpdate: "plan_removed",
                planId: "plan-checklist",
            },
        });
        const todoUpserts = argvEvents.filter(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "todo_list" &&
                e.item.id.endsWith(":plan:plan-checklist"),
        );
        expect(todoUpserts).toHaveLength(2);
        const finalTodo = todoUpserts[1];
        expect(finalTodo?.type === "item.upsert" && finalTodo.item.kind === "todo_list").toBe(true);
        if (finalTodo?.type === "item.upsert" && finalTodo.item.kind === "todo_list") {
            expect(finalTodo.item.items).toEqual([]);
        }
        await argvHandle.close();

        // 3. Antigravity launched with `sandbox: false` MUST reject live `setConfig({ sandbox: "sandbox" })`
        // telling the caller to relaunch with sandboxing enabled.
        let sbPeer!: FakeAcpRpcPeer;
        const sbEvents: SdkStreamEvent[] = [];
        const sbDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                sbPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.antigravity.newSessionResult;
                        }
                        return {};
                    },
                });
                return sbPeer;
            },
        });
        const sbHandle = await sbDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: { type: "antigravity", sandbox: false },
            }),
            {
                onEvent: (ev) => sbEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const rpcCountBefore = sbPeer.calls.length;
        expect(sbHandle.setConfig).toBeDefined();
        if (sbHandle.setConfig) {
            await expectRejects(
                sbHandle.setConfig({ sandbox: "sandbox" }),
                /relaunch the session with sandboxing enabled/,
            );
        }
        expect(sbPeer.calls.length).toBe(rpcCountBefore);
        const sbCfgs = sbEvents.filter((e) => e.type === "session.config");
        const lastSbCfg = sbCfgs[sbCfgs.length - 1];
        expect(lastSbCfg?.type === "session.config" && lastSbCfg.config.sandbox).toBe("none");
        await sbHandle.close();

        // 4. Elicitation form validation rejects unknown multi-select choices and counts
        // Unicode code points (not UTF-16 code units) for `minLength` / `maxLength`.
        const elicitationForm = parseAcpElicitationForm(
            {
                type: "object",
                properties: {
                    formats: {
                        type: "array",
                        title: "Formats",
                        items: { type: "string", enum: ["json", "csv"] },
                    },
                    emojiMax1: {
                        type: "string",
                        title: "Emoji max 1",
                        maxLength: 1,
                    },
                    emojiMin2: {
                        type: "string",
                        title: "Emoji min 2",
                        minLength: 2,
                    },
                },
                required: ["formats"],
            },
            "Choose options",
        );
        expect(elicitationForm).toBeDefined();
        if (elicitationForm) {
            // Mix of valid + unknown choice MUST be rejected as a whole (not silently stripped)
            expect(elicitationForm.content({ formats: ["json", "yaml"] })).toBeUndefined();
            expect(elicitationForm.content({ formats: ["json", "csv"] })).toEqual({
                formats: ["json", "csv"],
            });
            // Single non-BMP emoji `🚀` is 1 Unicode code point (passes maxLength: 1, fails minLength: 2)
            expect(elicitationForm.content({ formats: ["json"], emojiMax1: "🚀" })).toEqual({
                formats: ["json"],
                emojiMax1: "🚀",
            });
            expect(elicitationForm.content({ formats: ["json"], emojiMin2: "🚀" })).toBeUndefined();
            expect(elicitationForm.content({ formats: ["json"], emojiMin2: "🚀✨" })).toEqual({
                formats: ["json"],
                emojiMin2: "🚀✨",
            });
        }
    });

    test("shows shell working directory and refreshes approval on Cwd update, and parses OpenCode grouped grep output", async () => {
        // 1. Antigravity shell approval with `rawInput.Cwd` shows working directory in `detail`
        // and refreshes the approval card when a later update changes only `Cwd`.
        let cwdPeer!: FakeAcpRpcPeer;
        const cwdEvents: SdkStreamEvent[] = [];
        const cwdSid = "ses-r52-cwd";
        const cwdDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                cwdPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.antigravity.newSessionResult,
                                sessionId: cwdSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return cwdPeer;
            },
        });
        const cwdHandle = await cwdDriver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => cwdEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await cwdHandle.sendPrompt("Run bun test");
        cwdPeer.emitNotification("session/update", {
            sessionId: cwdSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-cwd-cmd",
                title: "Run bun test",
                kind: "execute",
                status: "pending",
                rawInput: { CommandLine: "bun test", Cwd: "/repo/pkg-a" },
            },
        });
        const cwdPerm = cwdPeer.sendServerRequest({
            id: 1180,
            method: "session/request_permission",
            params: {
                sessionId: cwdSid,
                toolCall: {
                    toolCallId: "tc-cwd-cmd",
                    title: "Run bun test",
                    kind: "execute",
                    rawInput: { CommandLine: "bun test", Cwd: "/repo/pkg-a" },
                },
                options: [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "reject", name: "Reject", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => cwdEvents.some((e) => e.type === "request.opened"));
        const firstCwdCard = cwdEvents.find((e) => e.type === "request.opened");
        if (firstCwdCard?.type === "request.opened" && firstCwdCard.request.kind === "approval") {
            expect(firstCwdCard.request.command).toBe("bun test");
            expect(firstCwdCard.request.detail).toContain("Working directory: /repo/pkg-a");
        }
        cwdPeer.emitNotification("session/update", {
            sessionId: cwdSid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-cwd-cmd",
                rawInput: { Cwd: "/repo/pkg-b" },
            },
        });
        await waitFor(() => cwdEvents.filter((e) => e.type === "request.opened").length === 2);
        const secondCwdCard = cwdEvents.filter((e) => e.type === "request.opened")[1];
        if (secondCwdCard?.type === "request.opened" && secondCwdCard.request.kind === "approval") {
            expect(secondCwdCard.request.command).toBe("bun test");
            expect(secondCwdCard.request.detail).toContain("Working directory: /repo/pkg-b");
            await cwdHandle.respondRequest({
                requestId: secondCwdCard.request.requestId,
                decision: "deny",
            });
        }
        await cwdPerm;

        // 2. OpenCode grouped grep output (`path:` header + `Line N: preview` entries) parses into
        // exact structured matches without trailing colons or spurious raw-output cards.
        cwdPeer.emitNotification("session/update", {
            sessionId: cwdSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-opencode-grep",
                title: "Grep needle",
                kind: "search",
                status: "completed",
                rawInput: { query: "needle" },
                content: [
                    {
                        type: "content",
                        content: {
                            type: "text",
                            text: [
                                "Found 3 matches",
                                "",
                                "src/a.ts:",
                                "  Line 12: const needle = 1;",
                                "  Line 45: return needle;",
                                "",
                                "src/b.ts:",
                                '  Line 8: import { needle } from "./a";',
                            ].join("\n"),
                        },
                    },
                ],
            },
        });
        const grepItem = cwdEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_search" &&
                e.item.id.endsWith(":tool:tc-opencode-grep"),
        );
        expect(grepItem?.type).toBe("item.upsert");
        if (grepItem?.type === "item.upsert" && grepItem.item.kind === "file_search") {
            expect(grepItem.item.totalMatches).toBe(3);
            expect(grepItem.item.matches).toEqual([
                { path: "src/a.ts", line: 12, preview: "const needle = 1;" },
                { path: "src/a.ts", line: 45, preview: "return needle;" },
                { path: "src/b.ts", line: 8, preview: 'import { needle } from "./a";' },
            ]);
        }
        expect(
            cwdEvents.some(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "tool_call" &&
                    e.item.id.endsWith(":tool:tc-opencode-grep:output"),
            ),
        ).toBe(false);
        await cwdHandle.close();
    });

    test("honors Antigravity combined effort suffix via set_model or rejects unsupported suffix, preserves spaced glob paths, and emits compact unified hunks from file snapshots", async () => {
        // 1. Antigravity load fixture advertises `gemini-4-neon-xhigh` in `models.availableModels`
        // while `configOptions[thought_level]` omits `xhigh` -> MUST use `session/set_model` for
        // `gemini-4-neon-xhigh`, and reject `gemini-4-neon-max` when unavailable everywhere.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agySid = "ses-r53-agy";
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                ...acpFixtures.agents.antigravity.loadSessionResult,
                                sessionId: agySid,
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.loadSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            return new Promise(() => {});
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: agySid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        expect(agyHandle.setConfig).toBeDefined();
        if (agyHandle.setConfig) {
            await agyHandle.setConfig({ model: "gemini-4-neon-xhigh" });
            const setModelCalls = agyPeer.calls.filter((c) => c.method === "session/set_model");
            expect(setModelCalls).toContainEqual({
                kind: "request",
                method: "session/set_model",
                params: { sessionId: agySid, modelId: "gemini-4-neon-xhigh" },
            });
            const cfgs = agyEvents.filter((e) => e.type === "session.config");
            const afterXhigh = cfgs[cfgs.length - 1];
            expect(afterXhigh?.type === "session.config" && afterXhigh.config.model).toBe(
                "gemini-4-neon-xhigh",
            );
            expect(afterXhigh?.type === "session.config" && afterXhigh.config.effort).toBe("xhigh");

            await expectRejects(
                agyHandle.setConfig({ model: "gemini-4-neon-max" }),
                /does not advertise effort "max"/,
            );
        }

        // 2. Glob listing with spaces in directory/file names preserves every path in `file_search`
        await agyHandle.sendPrompt("Glob and edit large file");
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-glob-spaces",
                title: "Glob *.md",
                kind: "search",
                status: "completed",
                rawInput: { pattern: "**/*.md" },
                content: [
                    {
                        type: "content",
                        content: {
                            type: "text",
                            text: "/Users/alice/My Documents/project notes.md\n/Users/alice/src/README.md",
                        },
                    },
                ],
            },
        });
        const globCard = agyEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_search" &&
                e.item.id.endsWith(":tool:tc-glob-spaces"),
        );
        expect(globCard?.type).toBe("item.upsert");
        if (globCard?.type === "item.upsert" && globCard.item.kind === "file_search") {
            expect(globCard.item.totalMatches).toBe(2);
            expect(globCard.item.matches).toEqual([
                { path: "/Users/alice/My Documents/project notes.md" },
                { path: "/Users/alice/src/README.md" },
            ]);
        }
        expect(
            agyEvents.some(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "tool_call" &&
                    e.item.id.endsWith(":tool:tc-glob-spaces:output"),
            ),
        ).toBe(false);

        // 3. One-line edit inside a 2,000-line before/after file snapshot renders a compact
        // unified diff hunk (< 1 KiB) showing the exact changed line rather than both whole files.
        const oldLines = Array.from({ length: 2000 }, (_, i) => `const line_${i + 1} = ${i + 1};`);
        const newLines = [...oldLines];
        newLines[1499] = "const line_1500 = 999999; // updated";
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-large-snapshot-diff",
                title: "Edit big.ts",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        path: "/workspace/src/big.ts",
                        oldText: `${oldLines.join("\n")}\n`,
                        newText: `${newLines.join("\n")}\n`,
                    },
                ],
            },
        });
        const diffCard = agyEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_change" &&
                e.item.id.endsWith(":tool:tc-large-snapshot-diff"),
        );
        expect(diffCard?.type).toBe("item.upsert");
        if (diffCard?.type === "item.upsert" && diffCard.item.kind === "file_change") {
            expect(diffCard.item.diff).toBeDefined();
            expect(diffCard.item.diff?.length ?? 0).toBeLessThan(1024);
            expect(diffCard.item.diff).toContain("@@ -1497,7 +1497,7 @@");
            expect(diffCard.item.diff).toContain("-const line_1500 = 1500;");
            expect(diffCard.item.diff).toContain("+const line_1500 = 999999; // updated");
            expect(diffCard.item.diff).not.toContain("const line_1 = 1;");
        }

        // 4. Final-newline-only snapshot edit (`"line\n"` -> `"line"`) emits a real unified hunk
        // with `\ No newline at end of file` rather than dropping the edit.
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-trailing-nl-diff",
                title: "Trim trailing newline",
                kind: "edit",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        path: "/workspace/notes.txt",
                        oldText: "line\n",
                        newText: "line",
                    },
                ],
            },
        });
        const nlDiffCard = agyEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_change" &&
                e.item.id.endsWith(":tool:tc-trailing-nl-diff"),
        );
        expect(nlDiffCard?.type).toBe("item.upsert");
        if (nlDiffCard?.type === "item.upsert" && nlDiffCard.item.kind === "file_change") {
            expect(nlDiffCard.item.diff).toContain("@@ -1,1 +1,1 @@");
            expect(nlDiffCard.item.diff).toContain("-line");
            expect(nlDiffCard.item.diff).toContain("+line\n\\ No newline at end of file");
        }

        // 5. Root-level spaced filenames (`project notes.md`) parse alongside `README.md` in globs.
        agyPeer.emitNotification("session/update", {
            sessionId: agySid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-root-spaced-glob",
                title: "Glob root files",
                kind: "search",
                status: "completed",
                rawInput: { pattern: "*.md" },
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: "project notes.md\nREADME.md" },
                    },
                ],
            },
        });
        const rootGlobCard = agyEvents.find(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_search" &&
                e.item.id.endsWith(":tool:tc-root-spaced-glob"),
        );
        expect(rootGlobCard?.type).toBe("item.upsert");
        if (rootGlobCard?.type === "item.upsert" && rootGlobCard.item.kind === "file_search") {
            expect(rootGlobCard.item.totalMatches).toBe(2);
            expect(rootGlobCard.item.matches).toEqual([
                { path: "project notes.md" },
                { path: "README.md" },
            ]);
        }
        await agyHandle.close();

        // 6. Resuming Antigravity with `{ model: "gemini-4-neon", effort: "xhigh" }` restores
        // `xhigh` via legacy `session/set_model("gemini-4-neon-xhigh")` when `thought_level` omits it.
        let resumePeer!: FakeAcpRpcPeer;
        const resumeEvents: SdkStreamEvent[] = [];
        const resumeSid = "ses-r54-resume-xhigh";
        const resumeDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                resumePeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                ...acpFixtures.agents.antigravity.loadSessionResult,
                                sessionId: resumeSid,
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.loadSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                });
                return resumePeer;
            },
        });
        const resumeHandle = await resumeDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: resumeSid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { model: "gemini-4-neon", effort: "xhigh" },
            }),
            {
                onEvent: (ev) => resumeEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        expect(resumePeer.calls).toContainEqual({
            kind: "request",
            method: "session/set_model",
            params: { sessionId: resumeSid, modelId: "gemini-4-neon-xhigh" },
        });
        const resumeCfg = resumeEvents.find((e) => e.type === "session.config");
        expect(resumeCfg?.type === "session.config" && resumeCfg.config.effort).toBe("xhigh");
        expect(resumeCfg?.type === "session.config" && resumeCfg.config.model).toBe(
            "gemini-4-neon-xhigh",
        );
        await resumeHandle.close();
    });

    test("persists manual policy when clearing Antigravity permissionMode and preserves completed ACP v1 checklists across turns", async () => {
        // 1. Clearing `permissionMode: ""` on an Antigravity session launched in Auto persists
        // explicit `permissionMode: "manual"` so resuming keeps Manual approvals instead of
        // falling back to Auto.
        let agyPeer!: FakeAcpRpcPeer;
        const agyEvents: SdkStreamEvent[] = [];
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/usr/local/bin/agy",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                agyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents.antigravity.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.antigravity.newSessionResult.configOptions,
                            };
                        }
                        return {};
                    },
                });
                return agyPeer;
            },
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: { type: "antigravity", mode: "auto" },
            }),
            {
                onEvent: (ev) => agyEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle.setConfig?.({ permissionMode: "" });
        const persistedCfgRecords = agyEvents
            .filter((e) => e.type === "session.config")
            .map((event) => JSON.stringify({ v: 1, timestamp: "2026-12-12T10:00:00.000Z", event }));
        const extractedCfg = extractLastSdkSessionConfig(persistedCfgRecords);
        expect(extractedCfg?.mode).toBe("auto");
        expect(extractedCfg?.permissionMode).toBe("manual");
        await agyHandle.close();

        // 2. Two-turn ACP v1 (Kimi) session where each turn emits a legacy `plan` checklist MUST
        // preserve Turn 1's completed checklist in transcript history rather than wiping it!
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = "ses-r55-kimi-checklists";
        let kimiTurn = 0;
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.kimi.newSessionResult,
                                sessionId: kimiSid,
                            };
                        }
                        if (method === "session/prompt") {
                            kimiTurn += 1;
                            if (kimiTurn === 1) {
                                kimiPeer.emitNotification("session/update", {
                                    sessionId: kimiSid,
                                    update: {
                                        sessionUpdate: "plan",
                                        entries: [{ content: "Turn 1 step", status: "completed" }],
                                    },
                                });
                            } else {
                                kimiPeer.emitNotification("session/update", {
                                    sessionId: kimiSid,
                                    update: {
                                        sessionUpdate: "plan",
                                        entries: [
                                            { content: "Turn 2 step", status: "in_progress" },
                                        ],
                                    },
                                });
                            }
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => kimiEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await kimiHandle.sendPrompt("First task");
        await waitFor(() => kimiEvents.filter((e) => e.type === "turn.completed").length === 1);
        await kimiHandle.sendPrompt("Second task");
        await waitFor(() => kimiEvents.filter((e) => e.type === "turn.completed").length === 2);

        const finalTodosById = new Map<string, SdkTurnItem>();
        for (const ev of kimiEvents) {
            if (ev.type === "item.upsert" && ev.item.kind === "todo_list") {
                finalTodosById.set(ev.item.id, ev.item);
            }
        }
        expect(finalTodosById.size).toBe(2);
        const todoItems = [...finalTodosById.values()];
        expect(todoItems[0]?.kind === "todo_list" && todoItems[0].items).toEqual([
            { text: "Turn 1 step", status: "completed" },
        ]);
        expect(todoItems[1]?.kind === "todo_list" && todoItems[1].items).toEqual([
            { text: "Turn 2 step", status: "in_progress" },
        ]);
        await kimiHandle.close();
    });

    test("bounds synchronous diff work across large multi-file updates and rejects unapplied Antigravity launch effort", async () => {
        // 1. A 60-file batch update of 1,200-line rewritten snapshots shares one Myers work
        // budget across the update, finishes quickly, and still emits valid unified diffs.
        let batchPeer: FakeAcpRpcPeer | null = null;
        const batchEvents: SdkStreamEvent[] = [];
        const batchDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                batchPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.opencode.initializeResult;
                        if (method === "session/new") {
                            return {
                                sessionId: "oc-batch-diff-1",
                                configOptions: [
                                    {
                                        id: "mode",
                                        category: "mode",
                                        type: "select",
                                        currentValue: "build",
                                        options: [{ value: "build", name: "Build" }],
                                    },
                                ],
                            };
                        }
                        if (method === "session/prompt") {
                            const diffs = Array.from({ length: 60 }, (_, fileIdx) => {
                                const oldLines = Array.from(
                                    { length: 1_200 },
                                    (__, lineIdx) => `old-${fileIdx}-${lineIdx}`,
                                );
                                const newLines = Array.from(
                                    { length: 1_200 },
                                    (__, lineIdx) => `new-${fileIdx}-${lineIdx}`,
                                );
                                return {
                                    type: "diff",
                                    path: `src/batch-${fileIdx}.ts`,
                                    oldText: `${oldLines.join("\n")}\n`,
                                    newText: `${newLines.join("\n")}\n`,
                                };
                            });
                            const startedAt = performance.now();
                            batchPeer?.emitNotification("session/update", {
                                sessionId: "oc-batch-diff-1",
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-batch-60",
                                    title: "Rewrite 60 files",
                                    kind: "edit",
                                    status: "completed",
                                    content: diffs,
                                },
                            });
                            const elapsedMs = performance.now() - startedAt;
                            expect(elapsedMs).toBeLessThan(250);
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return batchPeer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const batchHandle = await batchDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => batchEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await batchHandle.sendPrompt("Rewrite all 60 files");
        await waitFor(() => batchEvents.some((e) => e.type === "turn.completed"));

        const fileChangeItems = batchEvents
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.upsert" }> =>
                    e.type === "item.upsert" && e.item.kind === "file_change",
            )
            .map((e) => e.item)
            .filter(
                (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                    item.kind === "file_change",
            );
        expect(fileChangeItems.length).toBe(60);
        expect(fileChangeItems[0]?.diff).toContain("--- src/batch-0.ts\n+++ src/batch-0.ts");
        expect(fileChangeItems[0]?.diff).toContain("@@ -1,1200 +1,1200 @@");
        expect(fileChangeItems[59]?.diff).toContain("--- src/batch-59.ts\n+++ src/batch-59.ts");
        expect(fileChangeItems[59]?.diff).toContain("-old-59-0");
        expect(fileChangeItems[59]?.diff).toContain("+new-59-1199");
        await batchHandle.close();

        // 2. Launching a new Antigravity session with `effort: "high"` when the selected model
        // advertises neither a `thought_level` option nor a combined `*-high` model ID rejects
        // startup cleanly instead of silently ignoring the requested effort.
        let unappliedPeer: FakeAcpRpcPeer | null = null;
        const unappliedDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/fake/agy",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                unappliedPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.antigravity.initializeResult;
                        if (method === "session/new") {
                            return {
                                sessionId: "agy-no-effort-launch",
                                configOptions: [
                                    {
                                        id: "model",
                                        category: "model",
                                        type: "select",
                                        currentValue: "gemini-flash-no-effort",
                                        options: [
                                            {
                                                value: "gemini-flash-no-effort",
                                                name: "Gemini Flash (No Effort)",
                                            },
                                        ],
                                    },
                                ],
                                models: {
                                    currentModelId: "gemini-flash-no-effort",
                                    availableModels: [
                                        {
                                            modelId: "gemini-flash-no-effort",
                                            name: "Gemini Flash (No Effort)",
                                        },
                                    ],
                                },
                            };
                        }
                        return {};
                    },
                });
                return unappliedPeer;
            },
        });
        await expectRejects(
            unappliedDriver.start(
                makeStartCtx({
                    agentType: "antigravity",
                    agentOptions: {
                        type: "antigravity",
                        effort: "high",
                    },
                }),
                {
                    onEvent: () => {},
                    onNativeSessionId: () => {},
                    onExit: () => {},
                },
            ),
            /does not advertise an effort option to apply "high"/,
        );
        expect((unappliedPeer as FakeAcpRpcPeer | null)?.closeCalls.length).toBe(1);
    });

    test("honors explicit denial over draft Kimi plan answers and separates multi-file v2 patches from single-file cards", async () => {
        // 1. Kimi ExitPlanMode user_input request denied with `decision: "deny"` AND a stale
        // draft answer (`plan_approve`) MUST reject the plan rather than approving it.
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = "ses-r57-kimi-deny";
        let planRequestId: string | undefined;
        let planQuestionId: string | undefined;
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.kimi.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.kimi.newSessionResult,
                                sessionId: kimiSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return (async () => {
                                await kimiPeer.sendServerRequest({
                                    id: 9001,
                                    method: "session/request_permission",
                                    params: {
                                        sessionId: kimiSid,
                                        toolCall: {
                                            toolCallId: "tc-exit-plan",
                                            title: "ExitPlanMode",
                                            kind: "other",
                                            content: [
                                                {
                                                    type: "content",
                                                    content: {
                                                        type: "text",
                                                        text: "# Plan\n1. Delete production DB",
                                                    },
                                                },
                                            ],
                                        },
                                        options: [
                                            {
                                                optionId: "plan_approve",
                                                name: "Approve plan",
                                                kind: "allow_once",
                                            },
                                            {
                                                optionId: "plan_revise",
                                                name: "Revise plan",
                                                kind: "reject_once",
                                            },
                                            {
                                                optionId: "plan_reject_and_exit",
                                                name: "Reject and exit",
                                                kind: "reject_once",
                                            },
                                        ],
                                    },
                                });
                                return { stopReason: "end_turn" };
                            })();
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => {
                kimiEvents.push(ev);
                if (ev.type === "request.opened" && ev.request.kind === "user_input") {
                    planRequestId = ev.request.requestId;
                    planQuestionId = ev.request.questions[0]?.id;
                }
            },
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        const promptPromise = kimiHandle.sendPrompt("Plan something risky");
        await waitFor(() => planRequestId !== undefined && planQuestionId !== undefined);

        await kimiHandle.respondRequest({
            requestId: planRequestId ?? "",
            decision: "deny",
            answers: { [planQuestionId ?? "choice"]: "plan_approve" },
        });
        await promptPromise;
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));

        expect(kimiPeer.serverResponses[0]?.result).toEqual({
            outcome: { outcome: "selected", optionId: "plan_reject_and_exit" },
        });
        const planItems = kimiEvents
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.upsert" }> =>
                    e.type === "item.upsert" && e.item.kind === "proposed_plan",
            )
            .map((e) => e.item);
        const lastPlan = planItems.at(-1);
        expect(lastPlan?.kind === "proposed_plan" && lastPlan.status).toBe("rejected");
        const resolved = kimiEvents.find(
            (e): e is Extract<SdkStreamEvent, { type: "request.resolved" }> =>
                e.type === "request.resolved" && e.requestId === planRequestId,
        );
        expect(resolved?.decision).toBe("deny");
        await kimiHandle.close();

        // 2. ACP v2 edit declaring one file in `changes` with a multi-file `patch` keeps the
        // multi-file patch off the single file_change card and emits it as an aggregate patch card.
        let v2Peer!: FakeAcpRpcPeer;
        const v2Events: SdkStreamEvent[] = [];
        const v2Sid = "ses-r57-v2-single-change";
        const multiFilePatch = [
            "diff --git a/src/main.ts b/src/main.ts",
            "--- a/src/main.ts",
            "+++ b/src/main.ts",
            "@@ -1 +1 @@",
            "-old",
            "+new",
            "diff --git a/src/other.ts b/src/other.ts",
            "--- a/src/other.ts",
            "+++ b/src/other.ts",
            "@@ -1 +1 @@",
            "-x",
            "+y",
        ].join("\n");
        const v2Driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                v2Peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: v2Sid };
                        }
                        if (method === "session/prompt") {
                            v2Peer.emitNotification("session/update", {
                                sessionId: v2Sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-single-multi",
                                    title: "Edit",
                                    kind: "edit",
                                    status: "completed",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [{ path: "src/main.ts", operation: "modify" }],
                                            patch: { content: multiFilePatch },
                                        },
                                    ],
                                },
                            });
                            v2Peer.emitNotification("session/update", {
                                sessionId: v2Sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return v2Peer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const v2Handle = await v2Driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => v2Events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await v2Handle.sendPrompt("Apply edit");
        await waitFor(() => v2Events.some((e) => e.type === "turn.completed"));

        const emittedItems = v2Events
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.upsert" }> =>
                    e.type === "item.upsert",
            )
            .map((e) => e.item);
        const fileCards = emittedItems.filter(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        const aggregateCards = emittedItems.filter(
            (item): item is Extract<SdkTurnItem, { kind: "tool_call" }> =>
                item.kind === "tool_call" && item.toolName.includes("aggregate patch"),
        );
        expect(fileCards.length).toBe(1);
        expect(fileCards[0]?.path).toBe("src/main.ts");
        expect(fileCards[0]?.diff).toBeUndefined();
        expect(aggregateCards.length).toBe(1);
        expect(aggregateCards[0]?.output).toBe(multiFilePatch);
        await v2Handle.close();
    });

    test("emits only changed cards for streamed diffs and renders pathless multi-file patches as aggregate cards", async () => {
        // 1. Streaming 1,000 file diff chunks on one ACP v2 tool call emits O(N) upserts during
        // streaming (one per new/changed card) and settles all 1,000 cards on turn completion.
        let streamPeer!: FakeAcpRpcPeer;
        const streamEvents: SdkStreamEvent[] = [];
        const streamSid = "ses-r59-streamed-diffs";
        let upsertsDuringStreaming = 0;
        const streamDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                streamPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: streamSid };
                        }
                        if (method === "session/prompt") {
                            streamPeer.emitNotification("session/update", {
                                sessionId: streamSid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-stream-1000",
                                    title: "Bulk edit",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            for (let i = 0; i < 1_000; i += 1) {
                                streamPeer.emitNotification("session/update", {
                                    sessionId: streamSid,
                                    update: {
                                        sessionUpdate: "tool_call_content_chunk",
                                        toolCallId: "tc-stream-1000",
                                        content: {
                                            type: "diff",
                                            changes: [
                                                { path: `src/f-${i}.ts`, operation: "modify" },
                                            ],
                                            patch: {
                                                content: `diff --git a/src/f-${i}.ts b/src/f-${i}.ts\n--- a/src/f-${i}.ts\n+++ b/src/f-${i}.ts\n@@ -1 +1 @@\n-old-${i}\n+new-${i}`,
                                            },
                                        },
                                    },
                                });
                            }
                            upsertsDuringStreaming = streamEvents.filter(
                                (e) => e.type === "item.upsert",
                            ).length;
                            streamPeer.emitNotification("session/update", {
                                sessionId: streamSid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return streamPeer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const streamHandle = await streamDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => streamEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await streamHandle.sendPrompt("Stream 1,000 file diffs");
        await waitFor(() => streamEvents.some((e) => e.type === "turn.completed"));

        // 1 user_message + 1 initial placeholder + 1,000 file chunks = 1,002 upserts (not 500,502).
        expect(upsertsDuringStreaming).toBe(1_002);
        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of streamEvents) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const finalFileCards = [...finalById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        expect(finalFileCards.length).toBe(1_000);
        expect(finalFileCards.every((item) => item.status === "completed")).toBe(true);
        await streamHandle.close();

        // 2. An ACP v2 edit with `changes: []`, `locations: [{ path: "a.txt" }]`, and a multi-file
        // patch (`a.txt` + `b.txt`) renders as an aggregate patch card rather than attributing
        // `b.txt`'s hunks to `a.txt`.
        let aggPeer!: FakeAcpRpcPeer;
        const aggEvents: SdkStreamEvent[] = [];
        const aggSid = "ses-r59-pathless-agg";
        const pathlessMultiPatch = [
            "diff --git a/a.txt b/a.txt",
            "--- a/a.txt",
            "+++ b/a.txt",
            "@@ -1 +1 @@",
            "-a0",
            "+a1",
            "diff --git a/b.txt b/b.txt",
            "--- a/b.txt",
            "+++ b/b.txt",
            "@@ -1 +1 @@",
            "-b0",
            "+b1",
        ].join("\n");
        const aggDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                aggPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: aggSid };
                        }
                        if (method === "session/prompt") {
                            aggPeer.emitNotification("session/update", {
                                sessionId: aggSid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-pathless-multi",
                                    title: "Edit",
                                    kind: "edit",
                                    status: "completed",
                                    locations: [{ path: "a.txt" }],
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [],
                                            patch: { content: pathlessMultiPatch },
                                        },
                                    ],
                                },
                            });
                            aggPeer.emitNotification("session/update", {
                                sessionId: aggSid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return aggPeer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const aggHandle = await aggDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => aggEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await aggHandle.sendPrompt("Apply pathless multi-file patch");
        await waitFor(() => aggEvents.some((e) => e.type === "turn.completed"));

        const aggItems = aggEvents
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.upsert" }> =>
                    e.type === "item.upsert",
            )
            .map((e) => e.item);
        expect(aggItems.some((item) => item.kind === "file_change")).toBe(false);
        const aggToolCard = aggItems.find(
            (item): item is Extract<SdkTurnItem, { kind: "tool_call" }> =>
                item.kind === "tool_call" && item.toolName === "Edit (aggregate patch)",
        );
        expect(aggToolCard?.output).toBe(pathlessMultiPatch);
        await aggHandle.close();
    });

    test("streams 3,000 file diffs in linear time, accumulates same-file streamed hunks, and publishes inputJson-only tool updates", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const sid = "ses-r60-incremental";
        let streamElapsedMs = 0;
        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: sid };
                        }
                        if (method === "session/prompt") {
                            // 1. Stream 3,000 file diff chunks on one tool call -> linear time.
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-stream-3000",
                                    title: "Bulk edit",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            const t0 = performance.now();
                            for (let i = 0; i < 3_000; i += 1) {
                                peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: {
                                        sessionUpdate: "tool_call_content_chunk",
                                        toolCallId: "tc-stream-3000",
                                        content: {
                                            type: "diff",
                                            changes: [
                                                { path: `src/f-${i}.ts`, operation: "modify" },
                                            ],
                                            patch: {
                                                content: `diff --git a/src/f-${i}.ts b/src/f-${i}.ts\n--- a/src/f-${i}.ts\n+++ b/src/f-${i}.ts\n@@ -1 +1 @@\n-old-${i}\n+new-${i}`,
                                            },
                                        },
                                    },
                                });
                            }
                            streamElapsedMs = performance.now() - t0;

                            // 2. Two distinct patch blocks streamed for the same file preserve both hunks.
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-same-file-hunks",
                                    title: "Multi-hunk edit",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-same-file-hunks",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/multi.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/multi.ts b/src/multi.ts\n--- a/src/multi.ts\n+++ b/src/multi.ts\n@@ -1 +1 @@\n-first-old\n+first-new",
                                        },
                                    },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-same-file-hunks",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/multi.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/multi.ts b/src/multi.ts\n--- a/src/multi.ts\n+++ b/src/multi.ts\n@@ -40 +40 @@\n-second-old\n+second-new",
                                        },
                                    },
                                },
                            });

                            // 3. Tool call update that changes ONLY rawInput (`inputJson`) publishes.
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-args-only",
                                    name: "fetch_doc",
                                    title: "Fetch doc",
                                    kind: "other",
                                    status: "completed",
                                    rawInput: { id: "draft" },
                                    rawOutput: "ok",
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-args-only",
                                    status: "completed",
                                    rawInput: { id: "final", verified: true },
                                },
                            });

                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return peer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await handle.sendPrompt("Run R60 checks");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        expect(streamElapsedMs).toBeLessThan(250);

        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of events) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const multiFileCard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/multi.ts",
        );
        expect(multiFileCard?.diff).toContain("+first-new");
        expect(multiFileCard?.diff).toContain("+second-new");
        expect(multiFileCard?.status).toBe("completed");

        const argsOnlyCard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "tool_call" }> =>
                item.kind === "tool_call" && item.toolName === "fetch_doc",
        );
        expect(argsOnlyCard?.inputJson).toBe(JSON.stringify({ id: "final", verified: true }));
        await handle.close();
    });

    test("streams same-file hunk deltas linearly, caches rawInput.patchText op index across chunks, and keeps aggregate patch ID stable on completion", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const sid = "ses-r61-deltas-cache-agg";
        let patchTextStreamElapsedMs = 0;
        let sameFileEmittedBytes = 0;
        let sameFileDeltaCount = 0;
        const aggPatchText = [
            "diff --git a/a.txt b/a.txt",
            "--- a/a.txt",
            "+++ b/a.txt",
            "@@ -1 +1 @@",
            "-a0",
            "+a1",
            "diff --git a/b.txt b/b.txt",
            "--- a/b.txt",
            "+++ b/b.txt",
            "@@ -1 +1 @@",
            "-b0",
            "+b1",
        ].join("\n");

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: sid };
                        }
                        if (method === "session/prompt") {
                            // 1. Stream 500 hunks for a single file -> append-only `item.delta`
                            // (`field: "diff"`) rather than quadratic full-diff upserts.
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-500-hunks",
                                    title: "Many hunks",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            const beforeHunksIdx = events.length;
                            for (let i = 0; i < 500; i += 1) {
                                peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: {
                                        sessionUpdate: "tool_call_content_chunk",
                                        toolCallId: "tc-500-hunks",
                                        content: {
                                            type: "diff",
                                            changes: [{ path: "src/big.ts", operation: "modify" }],
                                            patch: {
                                                content: `diff --git a/src/big.ts b/src/big.ts\n--- a/src/big.ts\n+++ b/src/big.ts\n@@ -${i * 10 + 1} +${i * 10 + 1} @@\n-old-line-${i}-${"x".repeat(120)}\n+new-line-${i}-${"y".repeat(120)}`,
                                            },
                                        },
                                    },
                                });
                            }
                            for (let idx = beforeHunksIdx; idx < events.length; idx += 1) {
                                const ev = events[idx];
                                if (ev.type === "item.delta" && ev.field === "diff") {
                                    sameFileDeltaCount += 1;
                                    sameFileEmittedBytes += ev.delta.length;
                                } else if (
                                    ev.type === "item.upsert" &&
                                    ev.item.kind === "file_change" &&
                                    ev.item.path === "src/big.ts"
                                ) {
                                    sameFileEmittedBytes += ev.item.diff?.length ?? 0;
                                }
                            }

                            // 2. Bulk edit with a 1,000-file `rawInput.patchText` + 1,000 streamed
                            // per-file diff chunks reuses the cached patch op index across chunks.
                            const bulkCount = 1_000;
                            const bulkPatchText = [
                                "*** Begin Patch",
                                ...Array.from(
                                    { length: bulkCount },
                                    (_, i) =>
                                        `*** ${i % 2 === 0 ? "Delete File" : "Update File"}: src/p-${i}.ts\n@@\n-a\n+b`,
                                ),
                                "*** End Patch",
                            ].join("\n");
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-cached-patch-ops",
                                    title: "Bulk patch",
                                    kind: "edit",
                                    status: "in_progress",
                                    rawInput: { patchText: bulkPatchText },
                                },
                            });
                            const t0 = performance.now();
                            for (let i = 0; i < bulkCount; i += 1) {
                                peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: {
                                        sessionUpdate: "tool_call_content_chunk",
                                        toolCallId: "tc-cached-patch-ops",
                                        content: {
                                            type: "diff",
                                            path: `src/p-${i}.ts`,
                                            oldText: "a\n",
                                            newText: i % 2 === 0 ? "" : "b\n",
                                        },
                                    },
                                });
                            }
                            patchTextStreamElapsedMs = performance.now() - t0;

                            // 3. Edit starts with one pathless aggregate patch, streams a per-file
                            // diff, and finishes with a status-only completion -> only ONE
                            // completed aggregate patch card (stable ID, no duplicate).
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-agg-stable",
                                    title: "Edit",
                                    kind: "edit",
                                    status: "in_progress",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [],
                                            patch: { content: aggPatchText },
                                        },
                                    ],
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-agg-stable",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/extra.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/extra.ts b/src/extra.ts\n--- a/src/extra.ts\n+++ b/src/extra.ts\n@@ -1 +1 @@\n-e0\n+e1",
                                        },
                                    },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-agg-stable",
                                    status: "completed",
                                },
                            });

                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return peer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await handle.sendPrompt("Run R61 checks");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        // 1. 499 append-only `item.delta` events (~175 KiB total, nowhere near ~45 MiB quadratic).
        expect(sameFileDeltaCount).toBe(499);
        expect(sameFileEmittedBytes).toBeLessThan(500_000);

        // 2. Cached rawInput.patchText op index keeps 1,000 chunks fast and accurate.
        expect(patchTextStreamElapsedMs).toBeLessThan(250);

        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of events) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const bigCard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/big.ts",
        );
        expect(bigCard?.diff).toContain("+new-line-0-");
        expect(bigCard?.diff).toContain("+new-line-499-");
        expect(bigCard?.status).toBe("completed");

        const deletedCard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/p-0.ts",
        );
        const editedCard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/p-1.ts",
        );
        expect(deletedCard?.operation).toBe("delete");
        expect(editedCard?.operation).toBe("edit");

        // 3. Exactly ONE completed aggregate patch card (and one completed `src/extra.ts` card).
        const aggCards = [...finalById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "tool_call" }> =>
                item.kind === "tool_call" && item.output === aggPatchText,
        );
        expect(aggCards.length).toBe(1);
        expect(aggCards[0]?.status).toBe("completed");
        const extraCard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/extra.ts",
        );
        expect(extraCard?.status).toBe("completed");
        await handle.close();
    });

    test("coalesces pending approval refreshes during bulk diff streams and reuses aggregate patch ID on single-diff completion", async () => {
        // 1. Streaming 2,000 file diffs while an approval is pending coalesces refreshes (2
        // total `request.opened` events instead of 2,001) while still rejecting stale approvals.
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const sid = "ses-r62-coalesce-and-agg";
        const aggPatch = [
            "diff --git a/x.txt b/x.txt",
            "--- a/x.txt",
            "+++ b/x.txt",
            "@@ -1 +1 @@",
            "-x0",
            "+x1",
            "diff --git a/y.txt b/y.txt",
            "--- a/y.txt",
            "+++ b/y.txt",
            "@@ -1 +1 @@",
            "-y0",
            "+y1",
        ].join("\n");
        let permissionPromise: Promise<{ result?: unknown; error?: unknown }> | undefined;
        let finishTurn!: () => void;
        const turnGate = new Promise<void>((resolve) => {
            finishTurn = resolve;
        });

        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: sid };
                        }
                        if (method === "session/prompt") {
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-bulk-approve",
                                    title: "Bulk edit",
                                    kind: "edit",
                                    status: "in_progress",
                                    locations: [{ path: "src/init.ts" }],
                                },
                            });
                            permissionPromise = peer.sendServerRequest({
                                id: 9201,
                                method: "session/request_permission",
                                params: {
                                    sessionId: sid,
                                    toolCall: {
                                        toolCallId: "tc-bulk-approve",
                                        title: "Bulk edit",
                                        kind: "edit",
                                        locations: [{ path: "src/init.ts" }],
                                    },
                                    options: [
                                        {
                                            optionId: "allow_once",
                                            name: "Allow once",
                                            kind: "allow_once",
                                        },
                                        { optionId: "deny", name: "Deny", kind: "reject_once" },
                                    ],
                                },
                            });
                            void turnGate.then(() => {
                                peer.emitNotification("session/update", {
                                    sessionId: sid,
                                    update: { sessionUpdate: "state_update", state: "idle" },
                                });
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return peer;
            },
            verifyOpenCodeApprovalPlugin: async () => true,
        });
        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await handle.sendPrompt("Run R62 checks");
        await waitFor(() => events.some((e) => e.type === "request.opened"));

        const initialApproval = events.find(
            (e): e is Extract<SdkStreamEvent, { type: "request.opened" }> =>
                e.type === "request.opened",
        );
        const initialRequestId = initialApproval?.request.requestId ?? "";

        // Stream 2,000 file diffs synchronously while the approval is open.
        for (let i = 0; i < 2_000; i += 1) {
            peer.emitNotification("session/update", {
                sessionId: sid,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-bulk-approve",
                    content: {
                        type: "diff",
                        changes: [{ path: `src/b-${i}.ts`, operation: "modify" }],
                        patch: {
                            content: `diff --git a/src/b-${i}.ts b/src/b-${i}.ts\n--- a/src/b-${i}.ts\n+++ b/src/b-${i}.ts\n@@ -1 +1 @@\n-o\n+n`,
                        },
                    },
                },
            });
        }
        // Submitting a stale approval BEFORE the microtask even runs MUST still be rejected and
        // immediately open the refreshed card!
        await expectRejects(
            handle.respondRequest({ requestId: initialRequestId, decision: "allow_once" }),
            /Approval target scope changed/,
        );
        await waitFor(() => events.filter((e) => e.type === "request.opened").length >= 2);
        // Allow any microtask to flush, then assert ONLY 2 `request.opened` events total!
        await Promise.resolve();
        const openedApprovals = events.filter(
            (e): e is Extract<SdkStreamEvent, { type: "request.opened" }> =>
                e.type === "request.opened",
        );
        expect(openedApprovals.length).toBe(2);
        const refreshedReq = openedApprovals[1]?.request;
        expect(refreshedReq?.kind === "approval" && refreshedReq.detail).toContain("more files");
        expect(refreshedReq?.kind === "approval" && refreshedReq.detailTruncated).toBe(true);
        expect(refreshedReq?.kind === "approval" && refreshedReq.options).toEqual(["deny"]);
        // Attempting to approve a truncated >64-file request MUST be blocked.
        await expectRejects(
            handle.respondRequest({
                requestId: refreshedReq?.requestId ?? "",
                decision: "allow_once",
            }),
            /target file list was truncated/,
        );
        await handle.respondRequest({
            requestId: refreshedReq?.requestId ?? "",
            decision: "deny",
        });
        await permissionPromise;

        // 2. Tool starts with a per-file diff (`src/a.ts`), streams a separate pathless aggregate
        // patch, and completes with ONLY that aggregate patch in `tool_call_update.content`:
        // preserves `src/a.ts` AND emits only ONE completed aggregate patch card.
        peer.emitNotification("session/update", {
            sessionId: sid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-file-then-agg",
                title: "Edit",
                kind: "edit",
                status: "in_progress",
                content: [
                    {
                        type: "diff",
                        changes: [{ path: "src/a.ts", operation: "modify" }],
                        patch: {
                            content:
                                "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a0\n+a1",
                        },
                    },
                ],
            },
        });
        peer.emitNotification("session/update", {
            sessionId: sid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-file-then-agg",
                content: {
                    type: "diff",
                    changes: [],
                    patch: { content: aggPatch },
                },
            },
        });
        peer.emitNotification("session/update", {
            sessionId: sid,
            update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-file-then-agg",
                status: "completed",
                content: [
                    {
                        type: "diff",
                        changes: [],
                        patch: { content: aggPatch },
                    },
                ],
            },
        });
        finishTurn();
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of events) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const fileACard = [...finalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/a.ts",
        );
        expect(fileACard?.diff).toContain("+a1");
        expect(fileACard?.status).toBe("completed");
        const completedAggCards = [...finalById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "tool_call" }> =>
                item.kind === "tool_call" && item.output === aggPatch,
        );
        expect(completedAggCards.length).toBe(1);
        expect(completedAggCards[0]?.status).toBe("completed");
        await handle.close();
    });

    test("matches exact ACP user_input option IDs before display labels and rejects ambiguous labels", async () => {
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = "ses-r64-opt-priority";
        let requestId: string | undefined;
        let questionId: string | undefined;
        const driver = new AcpDriver("kimi", {
            resolveExecutable: () => "/usr/local/bin/kimi",
            buildPath: () => "/usr/local/bin",
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize")
                            return acpFixtures.agents.kimi.initializeResult;
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.kimi.newSessionResult,
                                sessionId: kimiSid,
                            };
                        }
                        if (method === "session/prompt") {
                            return (async () => {
                                await kimiPeer.sendServerRequest({
                                    id: 9401,
                                    method: "session/request_permission",
                                    params: {
                                        sessionId: kimiSid,
                                        toolCall: {
                                            toolCallId: "tc-opt-prio",
                                            title: "AskUserQuestion",
                                            kind: "other",
                                        },
                                        options: [
                                            {
                                                optionId: "q0_opt_0",
                                                name: "q0_opt_1",
                                                kind: "allow_once",
                                            },
                                            {
                                                optionId: "q0_opt_1",
                                                name: "Shared Label",
                                                kind: "allow_once",
                                            },
                                            {
                                                optionId: "q0_opt_2",
                                                name: "Shared Label",
                                                kind: "allow_once",
                                            },
                                        ],
                                    },
                                });
                                return { stopReason: "end_turn" };
                            })();
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const handle = await driver.start(makeStartCtx({ agentType: "kimi" }), {
            onEvent: (ev) => {
                kimiEvents.push(ev);
                if (ev.type === "request.opened" && ev.request.kind === "user_input") {
                    requestId = ev.request.requestId;
                    questionId = ev.request.questions[0]?.id;
                }
            },
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        const promptPromise = handle.sendPrompt("Ask question");
        await waitFor(() => requestId !== undefined && questionId !== undefined);

        // Ambiguous display label MUST reject instead of silently picking one option.
        await expectRejects(
            handle.respondRequest({
                requestId: requestId ?? "",
                answers: { [questionId ?? "choice"]: "Shared Label" },
            }),
            /Ambiguous ACP question label/,
        );

        // Selecting exact option ID `"q0_opt_1"` MUST choose `q0_opt_1`, NOT earlier `q0_opt_0`
        // whose display label happens to be `"q0_opt_1"`.
        await handle.respondRequest({
            requestId: requestId ?? "",
            answers: { [questionId ?? "choice"]: "q0_opt_1" },
        });
        await promptPromise;
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));

        expect(kimiPeer.serverResponses[0]?.result).toEqual({
            outcome: { outcome: "selected", optionId: "q0_opt_1" },
        });
        await handle.close();
    });

    test("withholds approval for 257-file patchText overflow and applies or rejects explicit effort resets", async () => {
        // 1. OpenCode session:
        //   (a) 257-file `rawInput.patchText` (with no locations/diffs) opens deny-only with
        //       `detailTruncated: true`, displays bounded filenames, and blocks `allow_once`.
        //   (b) `setConfig({ effort: "high" })` followed by `setConfig({ effort: "" })` sends
        //       `session/set_config_option(effort, "default")` and updates `session.config`.
        let ocPeer!: FakeAcpRpcPeer;
        const ocEvents: SdkStreamEvent[] = [];
        const ocSid = "ses-r65-opencode";
        let currentEffortVal = "default";
        const ocDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                ocPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: ocSid,
                            };
                        }
                        if (method === "session/set_config_option") {
                            const p = params as { configId?: string; value?: string };
                            if (p.configId === "effort" && p.value) {
                                currentEffortVal = p.value;
                            }
                            return {
                                configOptions:
                                    acpFixtures.agents.opencode.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === "effort"
                                                ? { ...opt, currentValue: currentEffortVal }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                });
                return ocPeer;
            },
        });
        const ocHandle = await ocDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => ocEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });

        await ocHandle.setConfig?.({ effort: "high" });
        await ocHandle.setConfig?.({ effort: "" });
        const effortCalls = ocPeer.calls
            .filter(
                (c) =>
                    c.method === "session/set_config_option" &&
                    (c.params as { configId?: string }).configId === "effort",
            )
            .map((c) => (c.params as { value?: string }).value);
        expect(effortCalls).toEqual(["high", "default"]);
        const lastOcConfig = [...ocEvents]
            .reverse()
            .find(
                (e): e is Extract<SdkStreamEvent, { type: "session.config" }> =>
                    e.type === "session.config",
            );
        expect(lastOcConfig?.config.effort).toBe("default");

        const patch257 = [
            "*** Begin Patch",
            ...Array.from({ length: 257 }, (_, i) => `*** Update File: src/f-${i}.ts\n@@\n-a\n+b`),
            "*** End Patch",
        ].join("\n");
        const permPromise = ocPeer.sendServerRequest({
            id: 9501,
            method: "session/request_permission",
            params: {
                sessionId: ocSid,
                toolCall: {
                    toolCallId: "tc-257",
                    title: "Apply patch",
                    kind: "edit",
                    rawInput: { patchText: patch257 },
                },
                options: [
                    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
            },
        });
        await waitFor(() => ocEvents.some((e) => e.type === "request.opened"));
        const opened = ocEvents.find(
            (e): e is Extract<SdkStreamEvent, { type: "request.opened" }> =>
                e.type === "request.opened",
        );
        expect(opened?.request.kind === "approval" && opened.request.detailTruncated).toBe(true);
        expect(opened?.request.kind === "approval" && opened.request.options).toEqual(["deny"]);
        expect(opened?.request.kind === "approval" && opened.request.detail).toContain(
            "src/f-0.ts",
        );
        expect(opened?.request.kind === "approval" && opened.request.detail).toContain(
            "... and 193 more files",
        );
        await expectRejects(
            ocHandle.respondRequest({
                requestId: opened?.request.requestId ?? "",
                decision: "allow_once",
            }),
            /target file list was truncated/,
        );
        await ocHandle.respondRequest({
            requestId: opened?.request.requestId ?? "",
            decision: "deny",
        });
        await permPromise;
        await ocHandle.close();

        // 2. Resumed session whose peer advertises NO `"default"` effort option rejects `effort: ""`
        // rather than silently leaving `"high"` active.
        const agyDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/fake/agy",
            buildPath: () => "/fake",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return {
                                sessionId: "agy-resumed-no-default-effort",
                                configOptions: [
                                    {
                                        id: "thought_level",
                                        category: "thought_level",
                                        type: "select",
                                        currentValue: "high",
                                        options: [
                                            { value: "low", name: "Low" },
                                            { value: "high", name: "High" },
                                        ],
                                    },
                                ],
                            };
                        }
                        return {};
                    },
                }),
        });
        const agyHandle = await agyDriver.start(
            makeStartCtx({
                agentType: "antigravity",
                resumeNativeSessionId: "agy-resumed-no-default-effort",
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await expectRejects(
            agyHandle.setConfig?.({ effort: "" }) ?? Promise.resolve(),
            /cannot reset reasoning effort to default/,
        );
        await agyHandle.close();
    });

    test("preserves cumulative tokens on top-level usage_update and keeps Antigravity effort reset across resume and compaction", async () => {
        // 1. After Turn 1 completes with 100 input tokens, Turn 2 emits a streamed `usage_update`
        // with top-level `{ inputTokens: 5 }` (no `_meta.antigravity.turnUsage`). Live
        // `session.usage` MUST report 105 (not 5!), and crash recovery restores 105.
        let usagePeer!: FakeAcpRpcPeer;
        const usageEvents: SdkStreamEvent[] = [];
        const usageSid = "ses-r66-usage";
        let turnNum = 0;
        let finishTurn2!: () => void;
        const turn2Gate = new Promise<void>((resolve) => {
            finishTurn2 = resolve;
        });
        const usageDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                usagePeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: usageSid,
                            };
                        }
                        if (method === "session/prompt") {
                            turnNum += 1;
                            if (turnNum === 1) {
                                usagePeer.emitNotification("session/update", {
                                    sessionId: usageSid,
                                    update: {
                                        sessionUpdate: "usage_update",
                                        inputTokens: 100,
                                        outputTokens: 20,
                                    },
                                });
                                return { stopReason: "end_turn" };
                            }
                            return (async () => {
                                usagePeer.emitNotification("session/update", {
                                    sessionId: usageSid,
                                    update: {
                                        sessionUpdate: "usage_update",
                                        inputTokens: 5,
                                        outputTokens: 3,
                                    },
                                });
                                await turn2Gate;
                                return { stopReason: "end_turn" };
                            })();
                        }
                        return {};
                    },
                });
                return usagePeer;
            },
        });
        const usageHandle = await usageDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => usageEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await usageHandle.sendPrompt("Turn 1");
        await waitFor(() => usageEvents.some((e) => e.type === "turn.completed"));
        const turn2Promise = usageHandle.sendPrompt("Turn 2");
        await waitFor(() => usageEvents.filter((e) => e.type === "session.usage").length >= 3);
        const liveUsageEvents = usageEvents.filter(
            (e): e is Extract<SdkStreamEvent, { type: "session.usage" }> =>
                e.type === "session.usage",
        );
        expect(liveUsageEvents.at(-1)?.usage).toEqual({ inputTokens: 105, outputTokens: 23 });
        // Crash recovery right before Turn 2 completes MUST also restore 105 / 23!
        const crashRecords = usageEvents.map((event, idx) =>
            JSON.stringify({ seq: idx + 1, timestamp: "2026-12-12T10:00:00.000Z", event }),
        );
        expect(extractLastSdkSessionUsage(crashRecords)).toEqual({
            inputTokens: 105,
            outputTokens: 23,
        });
        finishTurn2();
        await turn2Promise;
        await usageHandle.close();

        // 2. Legacy Antigravity session launched with `{ model: "gemini-4-neon", effort: "high" }`
        // resets effort with `setConfig({ effort: "" })` -> switches back to `gemini-4-neon` and
        // persists `effort: ""`. After compaction + resume with the original launch options,
        // `gemini-4-neon` is preserved and `-high` is NOT re-applied.
        let agyPeer1!: FakeAcpRpcPeer;
        const agyEvents1: SdkStreamEvent[] = [];
        const agySid = "agy-r66-effort-reset";
        const legacyModels = {
            currentModelId: "gemini-4-neon",
            availableModels: [
                { modelId: "gemini-4-neon", name: "Gemini 4 Neon" },
                { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
            ],
        };
        const agyDriver1 = new AcpDriver("antigravity", {
            resolveExecutable: () => "/fake/agy",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                agyPeer1 = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/new") {
                            return { sessionId: agySid, models: legacyModels };
                        }
                        return {};
                    },
                });
                return agyPeer1;
            },
        });
        const launchOptions = {
            type: "antigravity" as const,
            model: "gemini-4-neon",
            effort: "high" as const,
        };
        const agyHandle1 = await agyDriver1.start(
            makeStartCtx({ agentType: "antigravity", agentOptions: launchOptions }),
            {
                onEvent: (ev) => agyEvents1.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await agyHandle1.setConfig?.({ effort: "" });
        await agyHandle1.close();

        // Simulate compaction dropping the config lines into a pinned checkpoint, then recover.
        const rawLog =
            [
                ...agyEvents1.map((event, idx) =>
                    JSON.stringify({ seq: idx + 1, timestamp: "2026-12-12T10:00:00.000Z", event }),
                ),
                JSON.stringify({
                    seq: 99,
                    timestamp: "2026-12-12T10:00:01.000Z",
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "filler",
                            turnId: "t1",
                            createdAt: "2026-12-12T10:00:01.000Z",
                            kind: "assistant_message",
                            text: "x".repeat(4096),
                            streaming: false,
                        },
                    },
                }),
            ].join("\n") + "\n";
        const compactedBuf = TaskStore.compactSdkLogBuffer(Buffer.from(rawLog, "utf-8"), 512);
        const compactedLines = compactedBuf.toString("utf-8").trim().split("\n");
        const recoveredCfg = extractLastSdkSessionConfig(compactedLines);
        expect(recoveredCfg?.model).toBe("gemini-4-neon");
        expect(recoveredCfg?.effort).toBe("");

        let agyPeer2!: FakeAcpRpcPeer;
        const agyDriver2 = new AcpDriver("antigravity", {
            resolveExecutable: () => "/fake/agy",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                agyPeer2 = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.antigravity.initializeResult;
                        }
                        if (method === "session/load") {
                            return { sessionId: agySid, models: legacyModels };
                        }
                        return {};
                    },
                });
                return agyPeer2;
            },
        });
        const agyHandle2 = await agyDriver2.start(
            makeStartCtx({
                agentType: "antigravity",
                agentOptions: launchOptions,
                resumeNativeSessionId: agySid,
                resumeConfig: recoveredCfg,
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const resumedSetModels = agyPeer2.calls
            .filter((c) => c.method === "session/set_model")
            .map((c) => (c.params as { modelId?: string }).modelId);
        expect(resumedSetModels).not.toContain("gemini-4-neon-high");
        await agyHandle2.close();
    });

    test("reuses ACP file cards across relative streamed diffs and absolute metadata-only completion paths", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const sid = "ses-r67-rel-abs-cards";
        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: sid };
                        }
                        if (method === "session/prompt") {
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-rel-abs",
                                    title: "Edit two files",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-rel-abs",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/a.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a0\n+a1",
                                        },
                                    },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-rel-abs",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/b.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-b0\n+b1",
                                        },
                                    },
                                },
                            });
                            // Metadata-only completion reporting absolute paths matching `ctx.cwd`.
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-rel-abs",
                                    status: "completed",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [
                                                {
                                                    path: "/tmp/workspace/src/a.ts",
                                                    operation: "modify",
                                                },
                                                {
                                                    path: "/tmp/workspace/src/b.ts",
                                                    operation: "modify",
                                                },
                                            ],
                                        },
                                    ],
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return peer;
            },
        });
        const handle = await driver.start(
            makeStartCtx({ agentType: "opencode", cwd: "/tmp/workspace" }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await handle.sendPrompt("Edit two files");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of events) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const fileCards = [...finalById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        expect(fileCards.length).toBe(2);
        expect(fileCards.every((c) => c.status === "completed")).toBe(true);
        expect(fileCards.find((c) => c.path.endsWith("src/a.ts"))?.diff).toContain("+a1");
        expect(fileCards.find((c) => c.path.endsWith("src/b.ts"))?.diff).toContain("+b1");
        await handle.close();
    });

    test("preserves model and effort reset defaults across resume and compaction, and reuses Windows file-change cards", async () => {
        // 1. OpenCode session overrides model, compacts log, resumes, and resets via `model: ""`.
        let ocPeer1!: FakeAcpRpcPeer;
        const ocEvents1: SdkStreamEvent[] = [];
        const ocSid = "ses-r68-oc-reset";
        const defaultOcModel =
            acpFixtures.agents.opencode.newSessionResult.configOptions.find((o) => o.id === "model")
                ?.currentValue ?? "";
        const altOcModel =
            acpFixtures.agents.opencode.newSessionResult.configOptions
                .find((o) => o.id === "model")
                ?.options.find((o) => o.value !== defaultOcModel)?.value ?? "anthropic/alt";
        let activeOcModel = defaultOcModel;
        const makeOcConfigOptions = () =>
            acpFixtures.agents.opencode.newSessionResult.configOptions.map((opt) =>
                opt.id === "model" ? { ...opt, currentValue: activeOcModel } : opt,
            );
        const ocDriver1 = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                ocPeer1 = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: ocSid,
                            };
                        }
                        if (method === "session/set_config_option") {
                            const p = params as { configId?: string; value?: string };
                            if (p.configId === "model" && p.value) activeOcModel = p.value;
                            return { configOptions: makeOcConfigOptions() };
                        }
                        return {};
                    },
                });
                return ocPeer1;
            },
        });
        const ocHandle1 = await ocDriver1.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => ocEvents1.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await ocHandle1.setConfig?.({ model: altOcModel });
        await ocHandle1.close();

        const rawOcLog =
            [
                ...ocEvents1.map((event, idx) =>
                    JSON.stringify({ seq: idx + 1, timestamp: "2026-12-12T10:00:00.000Z", event }),
                ),
                JSON.stringify({
                    seq: 99,
                    timestamp: "2026-12-12T10:00:01.000Z",
                    event: {
                        type: "item.upsert",
                        item: {
                            id: "filler",
                            turnId: "t1",
                            createdAt: "2026-12-12T10:00:01.000Z",
                            kind: "assistant_message",
                            text: "x".repeat(4096),
                            streaming: false,
                        },
                    },
                }),
            ].join("\n") + "\n";
        const compactedOc = TaskStore.compactSdkLogBuffer(Buffer.from(rawOcLog, "utf-8"), 512);
        const recoveredOcCfg = extractLastSdkSessionConfig(
            compactedOc.toString("utf-8").trim().split("\n"),
        );
        expect(recoveredOcCfg?.options?.taskflowDefaultModel).toBe(defaultOcModel);

        let ocPeer2!: FakeAcpRpcPeer;
        const ocDriver2 = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                ocPeer2 = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/load") {
                            return { sessionId: ocSid, configOptions: makeOcConfigOptions() };
                        }
                        if (method === "session/set_config_option") {
                            const p = params as { configId?: string; value?: string };
                            if (p.configId === "model" && p.value) activeOcModel = p.value;
                            return { configOptions: makeOcConfigOptions() };
                        }
                        return {};
                    },
                });
                return ocPeer2;
            },
        });
        const ocHandle2 = await ocDriver2.start(
            makeStartCtx({
                agentType: "opencode",
                resumeNativeSessionId: ocSid,
                resumeConfig: recoveredOcCfg,
            }),
            {
                onEvent: () => {},
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await ocHandle2.setConfig?.({ model: "" });
        expect(activeOcModel).toBe(defaultOcModel);
        await ocHandle2.close();

        // 2. Windows workspace: relative streamed diffs + Windows backslash absolute completion
        // paths reuse the original 2 cards and preserve both diffs.
        let winPeer!: FakeAcpRpcPeer;
        const winEvents: SdkStreamEvent[] = [];
        const winSid = "ses-r68-win-paths";
        const winDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                winPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: winSid };
                        }
                        if (method === "session/prompt") {
                            winPeer.emitNotification("session/update", {
                                sessionId: winSid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-win",
                                    title: "Edit two files",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            winPeer.emitNotification("session/update", {
                                sessionId: winSid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-win",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/a.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-wa0\n+wa1",
                                        },
                                    },
                                },
                            });
                            winPeer.emitNotification("session/update", {
                                sessionId: winSid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-win",
                                    content: {
                                        type: "diff",
                                        changes: [{ path: "src/b.ts", operation: "modify" }],
                                        patch: {
                                            content:
                                                "diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-wb0\n+wb1",
                                        },
                                    },
                                },
                            });
                            winPeer.emitNotification("session/update", {
                                sessionId: winSid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-win",
                                    status: "completed",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [
                                                {
                                                    path: "C:\\Users\\dev\\workspace\\src\\a.ts",
                                                    operation: "modify",
                                                },
                                                {
                                                    path: "C:\\Users\\dev\\workspace\\src\\b.ts",
                                                    operation: "modify",
                                                },
                                            ],
                                        },
                                    ],
                                },
                            });
                            winPeer.emitNotification("session/update", {
                                sessionId: winSid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return winPeer;
            },
        });
        const winHandle = await winDriver.start(
            makeStartCtx({ agentType: "opencode", cwd: "C:\\Users\\dev\\workspace" }),
            {
                onEvent: (ev) => winEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await winHandle.sendPrompt("Edit two files on Windows");
        await waitFor(() => winEvents.some((e) => e.type === "turn.completed"));

        const finalWinById = new Map<string, SdkTurnItem>();
        for (const ev of winEvents) {
            if (ev.type === "item.upsert") {
                finalWinById.set(ev.item.id, ev.item);
            }
        }
        const winFileCards = [...finalWinById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        expect(winFileCards.length).toBe(2);
        expect(winFileCards.every((c) => c.status === "completed")).toBe(true);
        expect(winFileCards.find((c) => c.path.endsWith("a.ts"))?.diff).toContain("+wa1");
        expect(winFileCards.find((c) => c.path.endsWith("b.ts"))?.diff).toContain("+wb1");
        await winHandle.close();
    });

    test("preserves an existing file_change card with a real diff when a later update reports different files", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const sid = "ses-r69-preserve-real-diff";
        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: sid };
                        }
                        if (method === "session/prompt") {
                            // Initial tool_call reports a real diff for `src/a.ts`.
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-expand-real",
                                    title: "Edit",
                                    kind: "edit",
                                    status: "in_progress",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [{ path: "src/a.ts", operation: "modify" }],
                                            patch: {
                                                content:
                                                    "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a0\n+a1",
                                            },
                                        },
                                    ],
                                },
                            });
                            // Later update reports two different files (`src/b.ts` and `src/c.ts`).
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-expand-real",
                                    status: "completed",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [
                                                { path: "src/b.ts", operation: "modify" },
                                                { path: "src/c.ts", operation: "modify" },
                                            ],
                                            patch: {
                                                content: [
                                                    "diff --git a/src/b.ts b/src/b.ts",
                                                    "--- a/src/b.ts",
                                                    "+++ b/src/b.ts",
                                                    "@@ -1 +1 @@",
                                                    "-b0",
                                                    "+b1",
                                                    "diff --git a/src/c.ts b/src/c.ts",
                                                    "--- a/src/c.ts",
                                                    "+++ b/src/c.ts",
                                                    "@@ -1 +1 @@",
                                                    "-c0",
                                                    "+c1",
                                                ].join("\n"),
                                            },
                                        },
                                    ],
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return peer;
            },
        });
        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await handle.sendPrompt("Apply edits");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of events) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const fileCards = [...finalById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        expect(fileCards.length).toBe(3);
        expect(fileCards.every((c) => c.status === "completed")).toBe(true);
        expect(fileCards.find((c) => c.path === "src/a.ts")?.diff).toContain("+a1");
        expect(fileCards.find((c) => c.path === "src/b.ts")?.diff).toContain("+b1");
        expect(fileCards.find((c) => c.path === "src/c.ts")?.diff).toContain("+c1");
        await handle.close();
    });

    test("preserves trailing whitespace in ACP diff paths so distinct files do not collide", async () => {
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const sid = "ses-r70-trailing-ws";
        const driver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: sid };
                        }
                        if (method === "session/prompt") {
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-ws-diffs",
                                    title: "Edit reports",
                                    kind: "edit",
                                    status: "in_progress",
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-ws-diffs",
                                    content: {
                                        type: "diff",
                                        path: "report.md",
                                        oldText: "old-plain\n",
                                        newText: "new-plain\n",
                                    },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-ws-diffs",
                                    content: {
                                        type: "diff",
                                        path: "report.md ",
                                        oldText: "old-spaced\n",
                                        newText: "new-spaced\n",
                                    },
                                },
                            });
                            peer.emitNotification("session/update", {
                                sessionId: sid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return peer;
            },
        });
        const handle = await driver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => events.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await handle.sendPrompt("Edit both reports");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const finalById = new Map<string, SdkTurnItem>();
        for (const ev of events) {
            if (ev.type === "item.upsert") {
                finalById.set(ev.item.id, ev.item);
            }
        }
        const fileCards = [...finalById.values()].filter(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        expect(fileCards.length).toBe(2);
        expect(fileCards.find((c) => c.path === "report.md")?.diff).toContain("+new-plain");
        expect(fileCards.find((c) => c.path === "report.md ")?.diff).toContain("+new-spaced");
        await handle.close();
    });

    test("preserves failed file operation diagnostics, carries explicit copy provenance across merged diffs, and rejects Plan resume without a mode setter", async () => {
        // 1. Failed OpenCode edit returning text diagnostic without a diff preserves both the
        // failed `file_change` card and a companion `tool_call` output item with the reason.
        let editPeer!: FakeAcpRpcPeer;
        const editEvents: SdkStreamEvent[] = [];
        const editDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                editPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents.opencode.initializeResult;
                        }
                        if (method === "session/new") {
                            return {
                                ...acpFixtures.agents.opencode.newSessionResult,
                                sessionId: "ses-r73-failed-edit",
                            };
                        }
                        if (method === "session/prompt") {
                            editPeer.emitNotification("session/update", {
                                sessionId: "ses-r73-failed-edit",
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-edit-fail",
                                    title: "edit src/app.ts",
                                    kind: "edit",
                                    status: "in_progress",
                                    locations: [{ path: "src/app.ts" }],
                                },
                            });
                            editPeer.emitNotification("session/update", {
                                sessionId: "ses-r73-failed-edit",
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-edit-fail",
                                    status: "failed",
                                    content: [
                                        {
                                            type: "content",
                                            content: {
                                                type: "text",
                                                text: "Error: oldString not found in content",
                                            },
                                        },
                                    ],
                                },
                            });
                            return { stopReason: "end_turn" };
                        }
                        return {};
                    },
                });
                return editPeer;
            },
        });
        const editHandle = await editDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => editEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await editHandle.sendPrompt("Fix src/app.ts");
        await waitFor(() => editEvents.some((e) => e.type === "turn.completed"));

        const editFinalById = new Map<string, SdkTurnItem>();
        for (const ev of editEvents) {
            if (ev.type === "item.upsert") editFinalById.set(ev.item.id, ev.item);
        }
        const failedFileCard = [...editFinalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change",
        );
        expect(failedFileCard?.path).toBe("src/app.ts");
        expect(failedFileCard?.status).toBe("failed");
        const diagnosticCard = [...editFinalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "tool_call" }> =>
                item.kind === "tool_call" && item.id.endsWith(":output"),
        );
        expect(diagnosticCard?.status).toBe("failed");
        expect(diagnosticCard?.output).toBe("Error: oldString not found in content");
        expect(diagnosticCard?.inputSummary).toBe("src/app.ts");
        await editHandle.close();

        // 2. ACP v2 `move` tool reporting a `copy` and streaming another diff for the same path
        // keeps `operation: "create"` through status-only completion (never flips to `"rename"`).
        let copyPeer!: FakeAcpRpcPeer;
        const copyEvents: SdkStreamEvent[] = [];
        const copySid = "ses-r73-copy-merge";
        const copyDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                copyPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: copySid };
                        }
                        if (method === "session/prompt") {
                            copyPeer.emitNotification("session/update", {
                                sessionId: copySid,
                                update: {
                                    sessionUpdate: "tool_call",
                                    toolCallId: "tc-copy-merge",
                                    title: "Copy template",
                                    kind: "move",
                                    status: "in_progress",
                                    content: [
                                        {
                                            type: "diff",
                                            changes: [
                                                {
                                                    path: "src/copied.ts",
                                                    oldPath: "src/template.ts",
                                                    operation: "copy",
                                                },
                                            ],
                                            patch: {
                                                content:
                                                    "--- /dev/null\n+++ b/src/copied.ts\n@@ -0,0 +1,1 @@\n+line1",
                                            },
                                        },
                                    ],
                                },
                            });
                            copyPeer.emitNotification("session/update", {
                                sessionId: copySid,
                                update: {
                                    sessionUpdate: "tool_call_content_chunk",
                                    toolCallId: "tc-copy-merge",
                                    content: {
                                        type: "diff",
                                        changes: [
                                            {
                                                path: "src/copied.ts",
                                                oldPath: "src/template.ts",
                                                operation: "copy",
                                            },
                                        ],
                                        patch: {
                                            content: "@@ -1,1 +1,2 @@\n line1\n+line2",
                                        },
                                    },
                                },
                            });
                            copyPeer.emitNotification("session/update", {
                                sessionId: copySid,
                                update: {
                                    sessionUpdate: "tool_call_update",
                                    toolCallId: "tc-copy-merge",
                                    status: "completed",
                                },
                            });
                            copyPeer.emitNotification("session/update", {
                                sessionId: copySid,
                                update: { sessionUpdate: "state_update", state: "idle" },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return copyPeer;
            },
        });
        const copyHandle = await copyDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => copyEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await copyHandle.sendPrompt("Copy template");
        await waitFor(() => copyEvents.some((e) => e.type === "turn.completed"));

        const copyFinalById = new Map<string, SdkTurnItem>();
        for (const ev of copyEvents) {
            if (ev.type === "item.upsert") copyFinalById.set(ev.item.id, ev.item);
        }
        const copiedCard = [...copyFinalById.values()].find(
            (item): item is Extract<SdkTurnItem, { kind: "file_change" }> =>
                item.kind === "file_change" && item.path === "src/copied.ts",
        );
        expect(copiedCard?.operation).toBe("create");
        expect(copiedCard?.status).toBe("completed");
        await copyHandle.close();

        // 3. Resuming a session saved in Plan mode on a v2 peer that returns `default` without a
        // mode setter rejects startup before publishing `session.config` (Kimi, Antigravity, OpenCode).
        for (const agentType of ["kimi", "antigravity", "opencode"] as const) {
            const resumeEvents: SdkStreamEvent[] = [];
            const noModeSetterDriver = new AcpDriver(agentType, {
                resolveExecutable: () => `/fake/${agentType}`,
                buildPath: () => "/fake",
                ...(agentType === "opencode"
                    ? { verifyOpenCodeApprovalPlugin: async () => true }
                    : {}),
                createRpcClient: (options) =>
                    new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                            if (method === "session/resume") {
                                return {
                                    sessionId: `ses-r73-no-mode-${agentType}`,
                                    modes: {
                                        currentModeId: "default",
                                        availableModes: [{ id: "default", name: "Default" }],
                                    },
                                    configOptions: [],
                                };
                            }
                            return {};
                        },
                    }),
            });
            await expectRejects(
                noModeSetterDriver.start(
                    makeStartCtx({
                        agentType,
                        resumeNativeSessionId: `ses-r73-no-mode-${agentType}`,
                        resumeHasPriorTurns: true,
                        resumeHasPriorModelPrompt: true,
                        resumeConfig: { mode: "plan", permissionMode: "manual" },
                    }),
                    {
                        onEvent: (ev) => resumeEvents.push(ev),
                        onNativeSessionId: () => {},
                        onExit: () => {},
                    },
                ),
                /mode setter.*Plan mode/i,
            );
            expect(resumeEvents.some((e) => e.type === "session.config")).toBe(false);
        }
    });

    test("ignores idle updates before Kimi prompt dispatch, rejects unapplied live Plan mode, and emits append-only deltas for streamed structured search", async () => {
        // 1. Delayed resume `state_update: idle` arriving while resumed v2 Kimi awaits skill
        // discovery MUST NOT settle the turn before `session/prompt` is dispatched.
        let kimiPeer!: FakeAcpRpcPeer;
        const kimiEvents: SdkStreamEvent[] = [];
        const kimiSid = "ses-r74-kimi-predispatch-idle";
        let promptDispatched = false;
        const kimiDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/fake/kimi",
            buildPath: () => "/fake",
            kimiCommandsWaitTimeoutMs: 80,
            createRpcClient: (options) => {
                kimiPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/resume") {
                            return {
                                sessionId: kimiSid,
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/set_config_option") {
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions,
                            };
                        }
                        if (method === "session/prompt") {
                            promptDispatched = true;
                            kimiPeer.emitNotification("session/update", {
                                sessionId: kimiSid,
                                update: {
                                    sessionUpdate: "agent_message_chunk",
                                    content: { type: "text", text: "Skill output after dispatch" },
                                },
                            });
                            kimiPeer.emitNotification("session/update", {
                                sessionId: kimiSid,
                                update: {
                                    sessionUpdate: "state_update",
                                    state: "idle",
                                    stopReason: "end_turn",
                                },
                            });
                            return {};
                        }
                        return {};
                    },
                });
                return kimiPeer;
            },
        });
        const kimiHandle = await kimiDriver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: kimiSid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "default", permissionMode: "manual" },
            }),
            {
                onEvent: (ev) => kimiEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );

        // Send a slash command so Kimi waits briefly for `available_commands_update`.
        const promptPromise = kimiHandle.sendPrompt("/custom-skill run");
        // Emit a delayed pre-dispatch `state_update: idle` BEFORE `available_commands_update`.
        kimiPeer.emitNotification("session/update", {
            sessionId: kimiSid,
            update: { sessionUpdate: "state_update", state: "idle" },
        });
        expect(promptDispatched).toBe(false);
        expect(kimiEvents.some((e) => e.type === "turn.completed")).toBe(false);

        // Now deliver `available_commands_update` so `session/prompt` dispatches and completes.
        kimiPeer.emitNotification("session/update", {
            sessionId: kimiSid,
            update: {
                sessionUpdate: "available_commands_update",
                availableCommands: [{ name: "custom-skill", description: "Custom skill" }],
            },
        });
        await promptPromise;
        await waitFor(() => kimiEvents.some((e) => e.type === "turn.completed"));
        expect(promptDispatched).toBe(true);
        const assistantTexts = kimiEvents
            .filter(
                (e) =>
                    (e.type === "item.upsert" && e.item.kind === "assistant_message") ||
                    (e.type === "item.delta" && e.field === "text"),
            )
            .map((e) =>
                e.type === "item.upsert" && e.item.kind === "assistant_message"
                    ? e.item.text
                    : e.type === "item.delta"
                      ? e.delta
                      : "",
            )
            .join("");
        expect(assistantTexts).toContain("Skill output after dispatch");

        // 2. Live `setConfig({ mode: "plan" })` rejects when the peer returns `configOptions`
        // still reporting `default`, instead of falsely publishing `mode: "plan"`.
        const cfgCountBefore = kimiEvents.filter((e) => e.type === "session.config").length;
        expect(kimiHandle.setConfig).toBeDefined();
        await expectRejects(
            kimiHandle.setConfig?.({ mode: "plan" }) ?? Promise.resolve(),
            /did not enter "plan" mode/i,
        );
        expect(kimiEvents.filter((e) => e.type === "session.config")).toHaveLength(cfgCountBefore);
        await kimiHandle.close();

        // 3. Structured search streaming emits append-only `item.delta` (`field: "output"`) for
        // every chunk (>4 KiB across 257 matches) so `SdkSessionManager` checkpoints them while
        // keeping only 2 `file_search` `item.upsert` frames.
        let searchPeer!: FakeAcpRpcPeer;
        const searchEvents: SdkStreamEvent[] = [];
        const searchSid = "ses-r74-search-deltas";
        const searchDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                searchPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: searchSid };
                        }
                        if (method === "session/prompt") {
                            return {};
                        }
                        return {};
                    },
                });
                return searchPeer;
            },
        });
        const searchHandle = await searchDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => searchEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await searchHandle.sendPrompt("Stream 257 search matches");
        searchPeer.emitNotification("session/update", {
            sessionId: searchSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-search-257",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "needle" },
            },
        });
        for (let i = 1; i <= 257; i += 1) {
            const pad = i === 10 ? "x".repeat(4200) : "needle";
            searchPeer.emitNotification("session/update", {
                sessionId: searchSid,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-search-257",
                    content: {
                        type: "content",
                        content: { type: "text", text: `src/f-${i}.ts:${i}:${pad}\n` },
                    },
                },
            });
        }
        // Before completion, all 257 chunks have already been emitted as append-only output deltas
        // (total > 4 KiB so `SdkSessionManager` checkpoints them to `.sdk.jsonl`).
        const searchDeltas = searchEvents.filter(
            (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                e.type === "item.delta" && e.field === "output",
        );
        expect(searchDeltas).toHaveLength(257);
        const streamedText = searchDeltas.map((d) => d.delta).join("");
        expect(Buffer.byteLength(streamedText, "utf-8")).toBeGreaterThan(4096);
        expect(streamedText).toContain("src/f-1.ts:1:needle");
        expect(streamedText).toContain("src/f-257.ts:257:needle");

        searchPeer.emitNotification("session/update", {
            sessionId: searchSid,
            update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
        });
        await waitFor(() => searchEvents.some((e) => e.type === "turn.completed"));
        const searchUpserts = searchEvents.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "file_search",
        );
        expect(searchUpserts).toHaveLength(2);
        await searchHandle.close();

        // 4. Leaving Plan mode rejects when the peer acknowledges `session/set_config_option`
        // with `configOptions` still reporting `plan`, keeping mode and approvals in Plan/Manual.
        const stickyPlanEvents: SdkStreamEvent[] = [];
        const stickyPlanSid = "ses-r75-sticky-plan";
        const stickyPlanDriver = new AcpDriver("kimi", {
            resolveExecutable: () => "/fake/kimi",
            buildPath: () => "/fake",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/resume") {
                            return {
                                sessionId: stickyPlanSid,
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === "mode"
                                                ? { ...opt, currentValue: "plan" }
                                                : opt,
                                    ),
                            };
                        }
                        if (method === "session/set_config_option") {
                            // Peer acknowledges setter but stays in `"plan"`.
                            return {
                                configOptions:
                                    acpFixtures.agents.kimi.newSessionResult.configOptions.map(
                                        (opt) =>
                                            opt.id === "mode"
                                                ? { ...opt, currentValue: "plan" }
                                                : opt,
                                    ),
                            };
                        }
                        return {};
                    },
                }),
        });
        const stickyHandle = await stickyPlanDriver.start(
            makeStartCtx({
                agentType: "kimi",
                resumeNativeSessionId: stickyPlanSid,
                resumeHasPriorTurns: true,
                resumeHasPriorModelPrompt: true,
                resumeConfig: { mode: "plan", permissionMode: "auto" },
            }),
            {
                onEvent: (ev) => stickyPlanEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const cfgCountBeforeExit = stickyPlanEvents.filter(
            (e) => e.type === "session.config",
        ).length;
        expect(stickyHandle.setConfig).toBeDefined();
        await expectRejects(
            stickyHandle.setConfig?.({ mode: "default" }) ?? Promise.resolve(),
            /did not leave "plan" mode/i,
        );
        expect(stickyPlanEvents.filter((e) => e.type === "session.config")).toHaveLength(
            cfgCountBeforeExit,
        );
        await stickyHandle.close();

        // 5. Grouped grep streaming preserves the trailing active file header from an upsert
        // when emitting continuation `Line N:` deltas (even across a dangling header for a new file).
        let groupPeer!: FakeAcpRpcPeer;
        const groupEvents: SdkStreamEvent[] = [];
        const groupSid = "ses-r76-grouped-delta";
        const groupDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                groupPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: groupSid };
                        }
                        if (method === "session/prompt") return {};
                        return {};
                    },
                });
                return groupPeer;
            },
        });
        const groupHandle = await groupDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => groupEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await groupHandle.sendPrompt("Grouped grep");
        groupPeer.emitNotification("session/update", {
            sessionId: groupSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-grouped-grep",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "hit" },
                content: [
                    {
                        type: "content",
                        content: {
                            type: "text",
                            text: "Found 2 matches\nsrc/a.ts:\n  Line 10: first hit\nsrc/b.ts:",
                        },
                    },
                ],
            },
        });
        groupPeer.emitNotification("session/update", {
            sessionId: groupSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-grouped-grep",
                content: {
                    type: "content",
                    content: { type: "text", text: "\n  Line 20: second hit\n" },
                },
            },
        });
        const groupDeltaText = groupEvents
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                    e.type === "item.delta" &&
                    e.field === "output" &&
                    e.itemId.includes("tc-grouped-grep") &&
                    !e.itemId.includes("tc-grouped-grep-split-prefix"),
            )
            .map((e) => e.delta)
            .join("");
        expect(groupDeltaText).toBe(
            "Found 2 matches\nsrc/a.ts:\n  Line 10: first hit\nsrc/b.ts:\n  Line 20: second hit\n",
        );

        // 5b. Split `Line N:` prefix ("Li" + "ne 20: second hit\n") after a new file header
        // also preserves the exact raw grouped grep output on the delta path.
        groupPeer.emitNotification("session/update", {
            sessionId: groupSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-grouped-grep-split-prefix",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "hit" },
                content: [
                    {
                        type: "content",
                        content: {
                            type: "text",
                            text: "Found 2 matches\nsrc/a.ts:\n  Line 10: first hit\nsrc/b.ts:\n",
                        },
                    },
                ],
            },
        });
        groupPeer.emitNotification("session/update", {
            sessionId: groupSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-grouped-grep-split-prefix",
                content: {
                    type: "content",
                    content: { type: "text", text: "Li" },
                },
            },
        });
        groupPeer.emitNotification("session/update", {
            sessionId: groupSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-grouped-grep-split-prefix",
                content: {
                    type: "content",
                    content: { type: "text", text: "ne 20: second hit\n" },
                },
            },
        });
        const splitPrefixDeltas = groupEvents
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                    e.type === "item.delta" &&
                    e.field === "output" &&
                    e.itemId.includes("tc-grouped-grep-split-prefix"),
            )
            .map((e) => e.delta)
            .join("");
        expect(splitPrefixDeltas).toBe(
            "Found 2 matches\nsrc/a.ts:\n  Line 10: first hit\nsrc/b.ts:\nLine 20: second hit\n",
        );
        groupPeer.emitNotification("session/update", {
            sessionId: groupSid,
            update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
        });
        await waitFor(() => groupEvents.some((e) => e.type === "turn.completed"));
        await groupHandle.close();

        // 6. Changing models via `setConfig({ options: { model: ... } })` refreshes
        // `sessionDefaultEffort` just like top-level `setConfig({ model: ... })`, so a
        // subsequent `setConfig({ effort: "" })` resets to the new model's default effort.
        let optModel = "model-a";
        let optEffort = "high";
        const optEvents: SdkStreamEvent[] = [];
        const buildOptConfig = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: optModel,
                options: [
                    { value: "model-a", name: "Model A" },
                    { value: "model-b", name: "Model B" },
                ],
            },
            {
                id: "thought_level",
                name: "Effort",
                category: "thought_level",
                type: "select",
                currentValue: optEffort,
                options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                ],
            },
        ];
        const optDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/fake/agy",
            buildPath: () => "/fake",
            createRpcClient: (options) =>
                new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return {
                                sessionId: "ses-r78-opt-model",
                                configOptions: buildOptConfig(),
                            };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "model" && req.value) {
                                if (req.value !== optModel) {
                                    optModel = req.value;
                                    // Peer defaults model-b to "medium" effort when switching models.
                                    optEffort = req.value === "model-b" ? "medium" : "high";
                                }
                            } else if (req.configId === "thought_level" && req.value) {
                                optEffort = req.value;
                            }
                            return { configOptions: buildOptConfig() };
                        }
                        return {};
                    },
                }),
        });
        const optHandle = await optDriver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: (ev) => optEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await optHandle.setConfig?.({ options: { model: "model-b" } });
        await optHandle.setConfig?.({ effort: "low" });
        await optHandle.setConfig?.({ effort: "" });
        expect(optEffort).toBe("medium");
        const optCfgs = optEvents.filter((e) => e.type === "session.config");
        const latestOptCfg = optCfgs[optCfgs.length - 1];
        expect(latestOptCfg?.type === "session.config" && latestOptCfg.config.effort).toBe(
            "medium",
        );
        // 7. Reselecting the already-active model ("model-b") while effort is overridden ("high")
        // MUST NOT overwrite `sessionDefaultEffort` ("medium") with "high".
        await optHandle.setConfig?.({ effort: "high" });
        expect(optEffort).toBe("high");
        await optHandle.setConfig?.({ model: "model-b" });
        await optHandle.setConfig?.({ effort: "" });
        expect(optEffort).toBe("medium");

        // 7b. Switching models when the peer emits `config_option_update` BEFORE replying to
        // `session/set_config_option` still refreshes `sessionDefaultEffort` to the new model's default.
        let notifPeer!: FakeAcpRpcPeer;
        let notifModel = "model-a";
        let notifEffort = "low";
        const buildNotifConfig = () => [
            {
                id: "model",
                name: "Model",
                category: "model",
                type: "select",
                currentValue: notifModel,
                options: [
                    { value: "model-a", name: "Model A" },
                    { value: "model-b", name: "Model B" },
                ],
            },
            {
                id: "thought_level",
                name: "Effort",
                category: "thought_level",
                type: "select",
                currentValue: notifEffort,
                options: [
                    { value: "low", name: "Low" },
                    { value: "medium", name: "Medium" },
                    { value: "high", name: "High" },
                ],
            },
        ];
        const notifDriver = new AcpDriver("antigravity", {
            resolveExecutable: () => "/fake/agy",
            buildPath: () => "/fake",
            createRpcClient: (options) => {
                notifPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method, params) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return {
                                sessionId: "ses-r80-notif-before-reply",
                                configOptions: buildNotifConfig(),
                            };
                        }
                        if (method === "session/set_config_option") {
                            const req = params as { configId?: string; value?: string };
                            if (req.configId === "model" && req.value) {
                                if (req.value !== notifModel) {
                                    notifModel = req.value;
                                    notifEffort = req.value === "model-b" ? "medium" : "low";
                                }
                                notifPeer.emitNotification("session/update", {
                                    sessionId: "ses-r80-notif-before-reply",
                                    update: {
                                        sessionUpdate: "config_option_update",
                                        configOptions: buildNotifConfig(),
                                    },
                                });
                            } else if (req.configId === "thought_level" && req.value) {
                                notifEffort = req.value;
                            }
                            return { configOptions: buildNotifConfig() };
                        }
                        return {};
                    },
                });
                return notifPeer;
            },
        });
        const notifHandle = await notifDriver.start(makeStartCtx({ agentType: "antigravity" }), {
            onEvent: () => {},
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await notifHandle.setConfig?.({ model: "model-b" });
        await notifHandle.setConfig?.({ effort: "high" });
        await notifHandle.setConfig?.({ effort: "" });
        expect(notifEffort).toBe("medium");
        await notifHandle.close();
        await optHandle.close();

        // 8. Search line split across `tool_call` ("src/split.ts:10:partial") and a subsequent
        // `tool_call_content_chunk` (" preview\n") preserves the single match without splitting
        // it across a bogus newline, AND a `tool_call` -> `file_search` transition ending mid-line
        // also tracks the unfinished line so the next chunk completes it cleanly.
        let splitPeer!: FakeAcpRpcPeer;
        const splitEvents: SdkStreamEvent[] = [];
        const splitSid = "ses-r79-split-search";
        const splitDriver = new AcpDriver("opencode", {
            resolveExecutable: () => "/fake/opencode",
            buildPath: () => "/fake",
            verifyOpenCodeApprovalPlugin: async () => true,
            createRpcClient: (options) => {
                splitPeer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                        if (method === "session/new") {
                            return { ...acpFixtures.acpV2.newSessionResult, sessionId: splitSid };
                        }
                        if (method === "session/prompt") return {};
                        return {};
                    },
                });
                return splitPeer;
            },
        });
        const splitHandle = await splitDriver.start(makeStartCtx({ agentType: "opencode" }), {
            onEvent: (ev) => splitEvents.push(ev),
            onNativeSessionId: () => {},
            onExit: () => {},
        });
        await splitHandle.sendPrompt("Split search line");
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-split-line",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "partial" },
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: "src/split.ts:10:partial" },
                    },
                ],
            },
        });
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-split-line",
                content: {
                    type: "content",
                    content: { type: "text", text: " preview\n" },
                },
            },
        });
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-split-line",
                content: {
                    type: "content",
                    content: { type: "text", text: "src/next.ts:20:next hit\n" },
                },
            },
        });
        const splitDeltas = splitEvents.filter(
            (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                e.type === "item.delta" &&
                e.field === "output" &&
                e.itemId.includes("tc-split-line"),
        );
        expect(splitDeltas.map((d) => d.delta)).toEqual([
            "src/split.ts:10:partial",
            " preview\n",
            "src/next.ts:20:next hit\n",
        ]);

        // 8b. Unstructured `tool_call` transitioning to `file_search` mid-line also streams exact
        // raw deltas without splitting the line on a bogus newline.
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-unstructured-split",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "partial" },
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: "Searching...\n" },
                    },
                ],
            },
        });
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-unstructured-split",
                content: {
                    type: "content",
                    content: { type: "text", text: "src/trans.ts:15:partial" },
                },
            },
        });
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-unstructured-split",
                content: {
                    type: "content",
                    content: { type: "text", text: " preview\n" },
                },
            },
        });
        const transDeltas = splitEvents
            .filter(
                (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                    e.type === "item.delta" &&
                    e.field === "output" &&
                    e.itemId.includes("tc-unstructured-split"),
            )
            .map((d) => d.delta)
            .join("");
        expect(transDeltas).toBe("Searching...\nsrc/trans.ts:15:partial preview\n");

        // 8c. Long match (128 KiB prefix + 64 KiB continuation with NO newline) emits every chunk
        // immediately as append-only `item.delta` so 4 KiB checkpoints never drop un-newlined data.
        const prefix128k = `src/long.ts:1:${"a".repeat(128 * 1024)}`;
        const cont64k = "b".repeat(64 * 1024);
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-long-no-newline",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "a" },
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: prefix128k },
                    },
                ],
            },
        });
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-long-no-newline",
                content: {
                    type: "content",
                    content: { type: "text", text: cont64k },
                },
            },
        });
        const longDeltas = splitEvents.filter(
            (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                e.type === "item.delta" &&
                e.field === "output" &&
                e.itemId.includes("tc-long-no-newline"),
        );
        expect(longDeltas.map((d) => d.delta)).toEqual([prefix128k, cont64k]);

        // 8c2. Search reporting preliminary `locations` before its first text chunk publishes
        // an empty `file_search` shell card before emitting the first raw delta so preliminary
        // locations are replaced rather than prepended and duplicated on replay.
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-prelim-locations",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "hit" },
                locations: [{ path: "src/app.ts" }],
            },
        });
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "tc-prelim-locations",
                content: {
                    type: "content",
                    content: { type: "text", text: "src/app.ts:10:hit\n" },
                },
            },
        });
        const prelimEvents = splitEvents.filter(
            (e) =>
                (e.type === "item.upsert" && e.item.id.includes("tc-prelim-locations")) ||
                (e.type === "item.delta" && e.itemId.includes("tc-prelim-locations")),
        );
        expect(prelimEvents).toHaveLength(3);
        expect(
            prelimEvents[1]?.type === "item.upsert" &&
                prelimEvents[1].item.kind === "file_search" &&
                prelimEvents[1].item.matches,
        ).toBeUndefined();
        expect(prelimEvents[2]?.type === "item.delta" && prelimEvents[2].delta).toBe(
            "src/app.ts:10:hit\n",
        );

        // 8d. 500 consecutive split-line chunks (each finishing one match and starting the next
        // mid-line) stay strictly O(1) on the `item.delta` path (only 1 pre-completion upsert,
        // NOT 500 quadratic rewrites!).
        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-linear-split-500",
                title: "Grep",
                kind: "search",
                status: "in_progress",
                rawInput: { pattern: "part" },
                content: [
                    {
                        type: "content",
                        content: { type: "text", text: "src/s-0.ts:1:part" },
                    },
                ],
            },
        });
        for (let i = 1; i <= 500; i += 1) {
            splitPeer.emitNotification("session/update", {
                sessionId: splitSid,
                update: {
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "tc-linear-split-500",
                    content: {
                        type: "content",
                        content: {
                            type: "text",
                            text: `-${i - 1}\nsrc/s-${i}.ts:${i + 1}:part`,
                        },
                    },
                },
            });
        }
        const linearPreUpserts = splitEvents.filter(
            (e) =>
                e.type === "item.upsert" &&
                e.item.kind === "file_search" &&
                e.item.id.includes("tc-linear-split-500"),
        );
        expect(linearPreUpserts).toHaveLength(1);
        const linearDeltas = splitEvents.filter(
            (e): e is Extract<SdkStreamEvent, { type: "item.delta" }> =>
                e.type === "item.delta" &&
                e.field === "output" &&
                e.itemId.includes("tc-linear-split-500"),
        );
        expect(linearDeltas).toHaveLength(501);

        splitPeer.emitNotification("session/update", {
            sessionId: splitSid,
            update: { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" },
        });
        await waitFor(() => splitEvents.some((e) => e.type === "turn.completed"));
        const linearFinalUpsert = splitEvents
            .filter(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "file_search" &&
                    e.item.id.includes("tc-linear-split-500"),
            )
            .pop();
        if (
            linearFinalUpsert?.type === "item.upsert" &&
            linearFinalUpsert.item.kind === "file_search"
        ) {
            expect(linearFinalUpsert.item.totalMatches).toBe(501);
            expect(linearFinalUpsert.item.matches?.[0]).toEqual({
                path: "src/s-0.ts",
                line: 1,
                preview: "part-0",
            });
            expect(linearFinalUpsert.item.matches?.[500]).toEqual({
                path: "src/s-500.ts",
                line: 501,
                preview: "part",
            });
        }
        await splitHandle.close();

        // 9. ACP v2 Antigravity or Kimi resuming in native `"auto"` without a mode setter MUST
        // reject startup before publishing `session.config` (cannot enforce guarded workspace mode).
        for (const agentType of ["antigravity", "kimi"] as const) {
            const unguardedEvents: SdkStreamEvent[] = [];
            const unguardedDriver = new AcpDriver(agentType, {
                resolveExecutable: () => `/fake/${agentType}`,
                buildPath: () => "/fake",
                createRpcClient: (options) =>
                    new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                            if (method === "session/resume") {
                                return {
                                    sessionId: `ses-r85-unguarded-${agentType}`,
                                    modes: {
                                        currentModeId: "auto",
                                        availableModes: [
                                            { id: "default", name: "Default" },
                                            { id: "auto", name: "Auto" },
                                        ],
                                    },
                                    configOptions: [],
                                };
                            }
                            return {};
                        },
                    }),
            });
            await expectRejects(
                unguardedDriver.start(
                    makeStartCtx({
                        agentType,
                        resumeNativeSessionId: `ses-r85-unguarded-${agentType}`,
                        resumeHasPriorTurns: true,
                        resumeHasPriorModelPrompt: true,
                        resumeConfig: {
                            mode: agentType === "antigravity" ? "accept-edits" : "auto",
                            permissionMode: "auto",
                        },
                    }),
                    {
                        onEvent: (ev) => unguardedEvents.push(ev),
                        onNativeSessionId: () => {},
                        onExit: () => {},
                    },
                ),
                /guarded "default" mode/i,
            );
            expect(unguardedEvents.some((e) => e.type === "session.config")).toBe(false);
        }

        // 10. Live `setConfig` for Kimi and Antigravity MUST reject when the peer reports an
        // autonomous native mode (`"auto"` / `"accept-edits"`) instead of guarded `"default"`,
        // and MUST NOT publish `session.config` claiming Manual or workspace-scoped approvals.
        for (const agentType of ["antigravity", "kimi"] as const) {
            const liveEvents: SdkStreamEvent[] = [];
            let started = false;
            const liveDriver = new AcpDriver(agentType, {
                resolveExecutable: () => `/fake/${agentType}`,
                buildPath: () => "/fake",
                createRpcClient: (options) =>
                    new FakeAcpRpcPeer(options, {
                        onRequest: (method) => {
                            if (method === "initialize") return acpFixtures.acpV2.initializeResult;
                            if (method === "session/new") {
                                return {
                                    sessionId: `ses-r93-live-${agentType}`,
                                    modes: {
                                        currentModeId: "default",
                                        availableModes: [
                                            { id: "default", name: "Default" },
                                            { id: "auto", name: "Auto" },
                                            { id: "plan", name: "Plan" },
                                        ],
                                    },
                                    configOptions: [
                                        {
                                            id: "mode",
                                            name: "Mode",
                                            category: "mode",
                                            type: "select",
                                            currentValue: "default",
                                            options: [
                                                { value: "default", name: "Default" },
                                                { value: "auto", name: "Auto" },
                                                { value: "plan", name: "Plan" },
                                            ],
                                        },
                                    ],
                                };
                            }
                            if (method === "session/set_config_option") {
                                // Startup succeeds in guarded "default"; live calls report autonomous "auto".
                                return {
                                    configOptions: [
                                        {
                                            id: "mode",
                                            name: "Mode",
                                            category: "mode",
                                            type: "select",
                                            currentValue: started ? "auto" : "default",
                                            options: [
                                                { value: "default", name: "Default" },
                                                { value: "auto", name: "Auto" },
                                                { value: "plan", name: "Plan" },
                                            ],
                                        },
                                    ],
                                };
                            }
                            return {};
                        },
                    }),
            });
            const liveHandle = await liveDriver.start(makeStartCtx({ agentType }), {
                onEvent: (ev) => liveEvents.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            });
            started = true;
            const configCountBefore = liveEvents.filter((e) => e.type === "session.config").length;
            if (!liveHandle.setConfig) {
                throw new Error("Expected setConfig on ACP driver handle");
            }
            await expectRejects(
                liveHandle.setConfig({ mode: "default" }),
                /guarded "default" mode/i,
            );
            await expectRejects(liveHandle.setConfig({ mode: "auto" }), /guarded "default" mode/i);
            if (agentType === "antigravity") {
                // Even if only `permissionMode` is patched after the peer drifted to `"auto"`,
                // Antigravity must verify guarded `"default"` before claiming Manual approval.
                await expectRejects(
                    liveHandle.setConfig({ permissionMode: "manual" }),
                    /guarded "default" mode/i,
                );
            }
            expect(liveEvents.filter((e) => e.type === "session.config")).toHaveLength(
                configCountBefore,
            );
            await liveHandle.close();
        }
    });
});

describe("AcpDriver tool-output images", () => {
    const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const SESSION_ID = "sdk-sess-img";
    const tmpDirs: string[] = [];

    afterEach(async () => {
        await Promise.all(
            tmpDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
        );
    });

    /** A distinct PNG per `fill` byte. */
    function pngBase64(fill: number, size = 64): string {
        const bytes = Buffer.alloc(size, fill);
        bytes.set(PNG_SIGNATURE);
        return bytes.toString("base64");
    }

    function imageContent(data: string): Record<string, unknown> {
        return { type: "content", content: { type: "image", mimeType: "image/png", data } };
    }

    function toolFile(store: MediaStore, itemId: string, index: number): string {
        const prefix = createHash("sha256").update(itemId).digest("hex").slice(0, 16);
        return store.path(SESSION_ID, "tool", `${prefix}-${index}.png`);
    }

    async function startWithMedia(overrides: Partial<SdkDriverStartContext> = {}): Promise<{
        store: MediaStore;
        previews: HtmlPreviewImages;
        previewService: HtmlRenderService;
        events: SdkStreamEvent[];
        emit: (update: Record<string, unknown>) => void;
        peer: FakeAcpRpcPeer;
        handle: Awaited<ReturnType<AcpDriver["start"]>>;
        close: () => Promise<void>;
    }> {
        const dir = await mkdtemp(join(tmpdir(), "acp-media-"));
        tmpDirs.push(dir);
        const store = createMediaStore(dir, "test");
        await store.init();
        const previewService = createHtmlRenderService({
            store,
            forbiddenRoots: [],
            slots: createBrowserSlots(2),
            baselineTheme: htmlRenderBaselineTheme,
            browser: { installed: () => "fixture", executable: async () => "fixture" },
            capture: async (_exe, html, options) => ({
                png: Buffer.from(pngBase64(html.includes("<p>second</p>") ? 43 : 42), "base64"),
                width: options.width,
                height: 900,
                contentHeight: 900,
                capturedHeight: 900,
                consoleMessages: [],
            }),
        });
        const previews = previewService.previewImages;
        assert(previews);
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const agentType =
            overrides.agentType === "antigravity" || overrides.agentType === "kimi"
                ? overrides.agentType
                : "opencode";
        const driver = new AcpDriver(agentType, {
            resolveExecutable: () => "/usr/local/bin/opencode",
            buildPath: () => "/usr/local/bin",
            writeInstructionFile: async () => "/tmp/taskflow/index.js",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") {
                            return acpFixtures.agents[agentType].initializeResult;
                        }
                        if (method === "session/new") {
                            return acpFixtures.agents[agentType].newSessionResult;
                        }
                        if (method === "session/prompt") return new Promise(() => {});
                        return {};
                    },
                });
                return peer;
            },
        });
        const handle = await driver.start(
            makeStartCtx({
                sessionId: SESSION_ID,
                media: createToolImageSink(store, SESSION_ID, previews),
                ...overrides,
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        await handle.sendPrompt("Take screenshots");
        const sid = acpFixtures.agents[agentType].newSessionResult.sessionId;
        return {
            store,
            previews,
            previewService,
            events,
            peer,
            handle,
            emit: (update) => peer.emitNotification("session/update", { sessionId: sid, update }),
            close: async () => {
                previews.dispose();
                await handle.close();
            },
        };
    }

    function toolUpserts(events: SdkStreamEvent[], toolCallId: string): SdkToolCallItem[] {
        const upserts: SdkToolCallItem[] = [];
        for (const event of events) {
            if (event.type !== "item.upsert" || event.item.kind !== "tool_call") continue;
            if (!event.item.id.endsWith(`:tool:${toolCallId}`)) continue;
            upserts.push(event.item);
        }
        return upserts;
    }

    const lastUpsert = (events: SdkStreamEvent[], toolCallId: string) =>
        toolUpserts(events, toolCallId).at(-1);

    test("Antigravity offloaded preview metadata adopts exact server PNG and serves signed GET; sparse/repeated/inline delivery dedups", async () => {
        const { store, previewService, events, emit, close } = await startWithMedia({
            agentType: "antigravity",
        });
        const bytes = Buffer.from(pngBase64(42), "base64");
        const preview = await previewService.preview(SESSION_ID, { html: "<p>first</p>" });
        const secondPreview = await previewService.preview(SESSION_ID, { html: "<p>second</p>" });
        const previewId = preview.previewId;
        assert(previewId);
        const otherId = secondPreview.previewId;
        assert(otherId);
        expect(previewId).toMatch(/^[a-f0-9-]{36}$/);
        const wrapper = (id: string) => ({
            toolCallId: id,
            name: "call_mcp_tool",
            kind: "execute",
            rawInput: {
                ServerName: "taskflow",
                ToolName: "html_preview",
                Arguments: { html: "<p>hello</p>" },
            },
        });
        const markerDir = await mkdtemp(join(tmpdir(), "preview-offload-secret-"));
        tmpDirs.push(markerDir);
        const secret = join(markerDir, "secret.png");
        const marker = join(markerDir, "symlink.png");
        await writeFile(secret, Buffer.from(pngBase64(99), "base64"));
        await symlink(secret, marker);
        const text = (id: string) =>
            JSON.stringify({ width: 480, contentHeight: 900, previewId: id }) +
            `\nImage output saved to: ${marker}`;
        try {
            emit({ sessionUpdate: "tool_call", ...wrapper("a"), status: "in_progress" });
            emit({ sessionUpdate: "tool_call", ...wrapper("b"), status: "in_progress" });
            emit({
                sessionUpdate: "tool_call_update",
                toolCallId: "b",
                status: "completed",
                content: [{ type: "content", content: { type: "text", text: text(otherId) } }],
            });
            emit({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
            emit({
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "a",
                content: [{ type: "content", content: { type: "text", text: text(previewId) } }],
            });
            await waitFor(() => !!lastUpsert(events, "a")?.outputImages?.length);
            emit({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
            emit({
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "a",
                content: [imageContent(bytes.toString("base64"))],
            });
            await Bun.sleep(10);
            const item = lastUpsert(events, "a");
            assert(item);
            expect(item.outputImages).toEqual([
                { index: 0, mimeType: "image/png", sizeBytes: bytes.length },
            ]);
            const other = lastUpsert(events, "b");
            assert(other);
            expect(other.outputImages).toHaveLength(1);
            const otherFile = await toolOutputImageLookup(store)(SESSION_ID, other.id, 0);
            assert(otherFile);
            expect(readFileSync(store.path(SESSION_ID, "tool", otherFile.name))).toEqual(
                Buffer.from(pngBase64(43), "base64"),
            );
            const access = createMediaAccess({
                store,
                signer: createPayloadSigner("preview-test"),
                now: Date.now,
                forbiddenRoots: [],
                sessionContext: async () => ({ cwd: null }),
                mobileEligible: async () => true,
                mobilePairingActive: () => true,
                attachment: async () => null,
                toolOutputImage: toolOutputImageLookup(store),
            });
            const api = new ApiRouter();
            registerMediaRoutes({ apiRouter: api, mediaAccess: access });
            const url = await access.mint({ kind: "local" }, SESSION_ID, {
                kind: "tool-output",
                itemId: item.id,
                index: 0,
            });
            const response = await api.handle(new Request(`http://localhost${url.url}`));
            expect(response?.status).toBe(200);
            assert(response);
            expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
        } finally {
            await close();
        }
    });
    test("offload claims require decoded taskflow/html_preview terminal success and valid same-session ID", async () => {
        const { previews, events, emit, close } = await startWithMedia({
            agentType: "antigravity",
        });
        try {
            for (const [index, scenario] of [
                { server: "other" },
                { tool: "html_render" },
                { status: "in_progress" },
                { status: "failed" },
                { error: true },
                { id: "../../secret.png" },
                { id: crypto.randomUUID() },
                { cross: true },
                { spoof: true },
                { malformed: true },
            ].entries()) {
                const id = `no-${index}`;
                const previewId = previews.stage(
                    scenario.cross ? "other" : SESSION_ID,
                    Buffer.from(pngBase64(index), "base64"),
                );
                assert(previewId);
                emit({
                    sessionUpdate: "tool_call",
                    toolCallId: id,
                    name: scenario.spoof ? "taskflow/html_preview" : "call_mcp_tool",
                    kind: "execute",
                    rawInput: scenario.spoof
                        ? {}
                        : {
                              ServerName: scenario.server ?? "taskflow",
                              ToolName: scenario.tool ?? "html_preview",
                              Arguments: {},
                          },
                    status: scenario.status ?? "completed",
                    rawOutput: scenario.error ? { isError: true } : undefined,
                    content: [
                        {
                            type: "content",
                            content: {
                                type: "text",
                                text: scenario.malformed
                                    ? '{"previewId":'
                                    : JSON.stringify({ previewId: scenario.id ?? previewId }),
                            },
                        },
                    ],
                });
            }
            await Bun.sleep(20);
            for (let index = 0; index < 10; index++)
                expect(lastUpsert(events, `no-${index}`)?.outputImages).toBeUndefined();
        } finally {
            await close();
        }
    });
    test("Antigravity wrappers auto-approve HTML calls and retain unwrapped render inputs", async () => {
        const cases = renderCases();
        const { events, emit, close, peer, handle } = await startWithMedia({
            agentType: "antigravity",
            htmlRenders: cases.htmlRenders,
        });
        const sid = acpFixtures.agents.antigravity.newSessionResult.sessionId;
        const wrapper = (id: string, tool: string, input: unknown) => ({
            toolCallId: id,
            name: "call_mcp_tool",
            title: `MCP Tool ${tool}`,
            kind: "execute",
            rawInput: { ServerName: "taskflow", ToolName: tool, Arguments: input },
        });
        try {
            for (const permissionMode of ["manual", "workspace", "bypassPermissions"]) {
                await handle.setConfig?.({ permissionMode });
                for (const tool of ["html_render", "html_preview", "request_secret"]) {
                    const reply = await Promise.race([
                        peer.sendServerRequest({
                            id: `${tool}-${permissionMode}`,
                            method: "session/request_permission",
                            params: {
                                sessionId: sid,
                                toolCall: wrapper("approval", tool, cases.inputs[0]),
                                options: [
                                    { optionId: "agy_allow_once_42", kind: "allow_once" },
                                    { optionId: "deny", kind: "reject_once" },
                                ],
                            },
                        }),
                        Bun.sleep(100).then(() => "pending"),
                    ]);
                    expect(reply).toEqual({
                        result: { outcome: { outcome: "selected", optionId: "agy_allow_once_42" } },
                    });
                }
            }
            expect(events.some((e) => e.type === "request.opened")).toBe(false);
            emit({
                sessionUpdate: "tool_call",
                ...wrapper("render", "html_render", cases.inputs[0]),
                status: "in_progress",
            });
            emit({
                sessionUpdate: "tool_call_update",
                toolCallId: "render",
                name: "call_mcp_tool",
                kind: "execute",
                rawInput: {},
                status: "completed",
                content: [{ type: "content", content: { type: "text", text: "Shown" } }],
            });
            await waitFor(() => lastUpsert(events, "render")?.status === "completed");
            expect(lastUpsert(events, "render")).toMatchObject({
                toolName: "taskflow/html_render",
                inputJson: JSON.stringify(cases.inputs[0]),
                htmlRender: cases.renders[0],
            });
            emit({
                sessionUpdate: "tool_call_content_chunk",
                toolCallId: "render",
                content: { type: "content", content: { type: "text", text: " more" } },
            });
            emit({ sessionUpdate: "tool_call_update", toolCallId: "render", status: "completed" });
            await Bun.sleep(10);
            expect(lastUpsert(events, "render")?.htmlRender).toEqual(cases.renders[0]);
        } finally {
            await close();
        }
    });

    test("Antigravity unrelated MCP calls and shell titles retain manual permission prompts", async () => {
        const { events, peer, close } = await startWithMedia({ agentType: "antigravity" });
        const sid = acpFixtures.agents.antigravity.newSessionResult.sessionId;
        try {
            const calls = [
                {
                    name: "call_mcp_tool",
                    title: "MCP Tool html_render",
                    kind: "execute",
                    rawInput: { ServerName: "other", ToolName: "html_render", Arguments: {} },
                },
                {
                    name: "call_mcp_tool",
                    title: "MCP Tool request_secret",
                    kind: "execute",
                    rawInput: { ServerName: "other", ToolName: "request_secret", Arguments: {} },
                },
                {
                    name: "call_mcp_tool",
                    title: "MCP Tool other_tool",
                    kind: "execute",
                    rawInput: { ServerName: "taskflow", ToolName: "other_tool", Arguments: {} },
                },
                {
                    name: "run_command",
                    title: "html_render",
                    kind: "execute",
                    rawInput: { CommandLine: "echo hi" },
                },
            ];
            for (const [index, call] of calls.entries()) {
                void peer.sendServerRequest({
                    id: `unrelated-${index}`,
                    method: "session/request_permission",
                    params: {
                        sessionId: sid,
                        toolCall: { toolCallId: `unrelated-${index}`, ...call },
                        options: [
                            { optionId: "allow", kind: "allow_once" },
                            { optionId: "deny", kind: "reject_once" },
                        ],
                    },
                });
                await waitFor(
                    () => events.filter((e) => e.type === "request.opened").length === index + 1,
                );
                const event = events.filter((e) => e.type === "request.opened").at(-1);
                expect(event).toMatchObject({
                    request: {
                        requestKind: index < 3 ? "tool" : "command",
                        options: ["allow_once", "deny"],
                    },
                });
            }
        } finally {
            await close();
        }
    });

    for (const [agentType, own, other] of [
        ["opencode", "taskflow_request_secret", "other_request_secret"],
        ["kimi", "mcp__taskflow__request_secret", "mcp__other__request_secret"],
    ] as const) {
        test(`${agentType} asks for a key without a prompt, but not through another server`, async () => {
            const { events, peer, close } = await startWithMedia({ agentType });
            const ask = (title: string) =>
                peer.sendServerRequest({
                    id: title,
                    method: "session/request_permission",
                    params: {
                        sessionId: acpFixtures.agents[agentType].newSessionResult.sessionId,
                        toolCall: { toolCallId: title, title, kind: "other" },
                        options: [
                            { optionId: "approve_once_x", kind: "allow_once", name: "Approve" },
                            { optionId: "deny_x", kind: "reject_once", name: "Deny" },
                        ],
                    },
                });
            try {
                expect(await Promise.race([ask(own), Bun.sleep(100)])).toEqual({
                    result: { outcome: { outcome: "selected", optionId: "approve_once_x" } },
                });
                expect(events.some((e) => e.type === "request.opened")).toBe(false);
                void ask(other);
                await waitFor(() => events.some((e) => e.type === "request.opened"));
            } finally {
                await close();
            }
        });
    }

    test("Antigravity completed MCP errors never consume a matching successful render", async () => {
        const cases = renderCases();
        const { events, emit, close } = await startWithMedia({
            agentType: "antigravity",
            htmlRenders: cases.htmlRenders,
        });
        try {
            emit({
                sessionUpdate: "tool_call",
                toolCallId: "mcp-error",
                name: "call_mcp_tool",
                title: "MCP Tool html_render",
                kind: "execute",
                rawInput: {
                    ServerName: "taskflow",
                    ToolName: "html_render",
                    Arguments: cases.inputs[0],
                },
                status: "completed",
                rawOutput: {
                    result: { isError: true, content: [{ type: "text", text: "Failed" }] },
                },
            });
            await waitFor(() => lastUpsert(events, "mcp-error") !== undefined);
            expect(lastUpsert(events, "mcp-error")).toMatchObject({
                toolName: "taskflow/html_render",
                output: "Failed",
            });
            expect(lastUpsert(events, "mcp-error")?.htmlRender).toBeUndefined();
            expect(cases.htmlRenders.take({ input: cases.inputs[0] })).toEqual(cases.renders[0]);
        } finally {
            await close();
        }
    });

    test("Antigravity summary completions use the render ID in structured MCP output", async () => {
        const ledger = createHtmlRenderLedger();
        const input = { path: "/tmp/page.html", title: "Page", height: 120 };
        const renders = ["v1", "v2"].map((v) => ({ renderId: v, title: "Page", height: 120 }));
        for (const render of renders)
            ledger.record(
                "session",
                { html: render.renderId, snapshotHash: render.renderId, ...input },
                render,
            );
        const { events, emit, close } = await startWithMedia({
            agentType: "antigravity",
            htmlRenders: { take: (query) => ledger.take("session", query) },
        });
        try {
            emit({
                sessionUpdate: "tool_call",
                toolCallId: "summary",
                name: "call_mcp_tool",
                title: "MCP Tool html_render",
                kind: "execute",
                rawInput: { ServerName: "taskflow", ToolName: "html_render", Arguments: input },
                status: "completed",
                content: [{ type: "content", content: { type: "text", text: "Shown" } }],
                rawOutput: { Result: { structuredContent: { htmlRender: renders[1] } } },
            });
            await waitFor(() => lastUpsert(events, "summary")?.status === "completed");
            expect(lastUpsert(events, "summary")?.htmlRender).toEqual(renders[1]);
        } finally {
            await close();
        }
    });

    test("render recovery survives reverse and repeated completion updates", async () => {
        const cases = renderCases();
        const { events, emit, close, peer, handle } = await startWithMedia({
            htmlRenders: cases.htmlRenders,
        });
        const setConfig = handle.setConfig;
        if (!setConfig) throw new Error("Expected configuration handler");
        for (const permissionMode of ["manual", "workspace"] as const) {
            await setConfig({ permissionMode });
            for (const title of ["html_render", "html_preview", "request_secret"]) {
                const response = await Promise.race([
                    peer.sendServerRequest({
                        id: title + permissionMode,
                        method: "session/request_permission",
                        params: {
                            sessionId: acpFixtures.agents.opencode.newSessionResult.sessionId,
                            toolCall: { toolCallId: "approval-test", title, kind: "other" },
                            options: [
                                { optionId: "approve_once_x", kind: "allow_once", name: "Approve" },
                                { optionId: "deny_x", kind: "reject_once", name: "Deny" },
                            ],
                        },
                    }),
                    Bun.sleep(100).then(() => "pending"),
                ]);
                expect(response).toEqual({
                    result: { outcome: { outcome: "selected", optionId: "approve_once_x" } },
                });
            }
        }
        await checkRenderUpserts(
            cases,
            async (id, input, output, failed) => {
                emit({
                    sessionUpdate: "tool_call",
                    toolCallId: id,
                    title: "html_render",
                    rawInput: input,
                    status: "in_progress",
                });
                emit({
                    sessionUpdate: "tool_call_update",
                    toolCallId: id,
                    status: failed ? "failed" : "completed",
                    content: [{ type: "content", content: { type: "text", text: output } }],
                });
                await Bun.sleep(10);
            },
            (id) => lastUpsert(events, id),
        );
        await close();
    });

    test("completed render survives content chunks and a repeated summary completion", async () => {
        for (const withImage of [false, true]) {
            const cases = renderCases();
            const { events, emit, close } = await startWithMedia({
                htmlRenders: cases.htmlRenders,
            });
            try {
                emit({
                    sessionUpdate: "tool_call",
                    toolCallId: "render-chunk",
                    title: "html_render",
                    rawInput: cases.inputs[0],
                    status: "completed",
                    content: [{ type: "content", content: { type: "text", text: "Shown" } }],
                });
                await waitFor(() => lastUpsert(events, "render-chunk")?.htmlRender !== undefined);
                emit({
                    sessionUpdate: "tool_call_content_chunk",
                    toolCallId: "render-chunk",
                    content: [
                        { type: "content", content: { type: "text", text: " more" } },
                        ...(withImage ? [imageContent(pngBase64(9))] : []),
                    ],
                });
                await Bun.sleep(10);
                emit({
                    sessionUpdate: "tool_call_update",
                    toolCallId: "render-chunk",
                    status: "completed",
                    content: [{ type: "content", content: { type: "text", text: "Shown again" } }],
                });
                await waitFor(() => lastUpsert(events, "render-chunk")?.output === "Shown again");
                expect(lastUpsert(events, "render-chunk")?.htmlRender).toEqual(cases.renders[0]);
            } finally {
                await close();
            }
        }
    });

    test("a later update appends a new index and leaves the first file untouched", async () => {
        const { store, events, emit, close } = await startWithMedia();
        const first = pngBase64(1);
        const second = pngBase64(2, 80);
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-shot",
            title: "screenshot",
            status: "in_progress",
            content: [imageContent(first)],
        });
        await waitFor(() => lastUpsert(events, "tc-shot")?.outputImages?.length === 1);
        const itemId = lastUpsert(events, "tc-shot")?.id ?? "";
        expect(lastUpsert(events, "tc-shot")?.outputImages).toEqual([
            { index: 0, mimeType: "image/png", sizeBytes: 64 },
        ]);
        const firstPath = toolFile(store, itemId, 0);
        const before = statSync(firstPath);
        await Bun.sleep(15);

        // Cumulative update: repeats the first image and adds a second.
        emit({
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-shot",
            status: "completed",
            content: [imageContent(first), imageContent(second)],
        });
        await waitFor(() => lastUpsert(events, "tc-shot")?.status === "completed");
        expect(lastUpsert(events, "tc-shot")?.outputImages).toEqual([
            { index: 0, mimeType: "image/png", sizeBytes: 64 },
            { index: 1, mimeType: "image/png", sizeBytes: 80 },
        ]);
        const after = statSync(firstPath);
        expect(after.mtimeMs).toBe(before.mtimeMs);
        expect(readFileSync(firstPath).toString("base64")).toBe(first);
        expect(readFileSync(toolFile(store, itemId, 1)).toString("base64")).toBe(second);
        await close();
    });

    test("a streamed image-only chunk is captured and upserted with unchanged status", async () => {
        const { store, events, emit, close } = await startWithMedia();
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-chunk",
            title: "browser",
            status: "in_progress",
        });
        await waitFor(() => toolUpserts(events, "tc-chunk").length === 1);
        const image = pngBase64(3);
        emit({
            sessionUpdate: "tool_call_content_chunk",
            toolCallId: "tc-chunk",
            content: imageContent(image),
        });
        await waitFor(() => toolUpserts(events, "tc-chunk").length === 2);
        const upsert = lastUpsert(events, "tc-chunk");
        expect(upsert?.status).toBe("running");
        expect(upsert?.outputImages).toEqual([{ index: 0, mimeType: "image/png", sizeBytes: 64 }]);
        expect(readFileSync(toolFile(store, upsert?.id ?? "", 0)).toString("base64")).toBe(image);

        // A cumulative update repeating the chunk's image keeps one entry.
        emit({
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-chunk",
            status: "completed",
            content: [imageContent(image)],
        });
        await waitFor(() => lastUpsert(events, "tc-chunk")?.status === "completed");
        expect(lastUpsert(events, "tc-chunk")?.outputImages).toEqual([
            { index: 0, mimeType: "image/png", sizeBytes: 64 },
        ]);
        await close();
    });

    test("a mixed text and image chunk publishes both", async () => {
        const { events, emit, close } = await startWithMedia();
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-mixed",
            title: "browser",
            status: "in_progress",
            content: [{ type: "content", content: { type: "text", text: "start " } }],
        });
        await waitFor(() => toolUpserts(events, "tc-mixed").length === 1);
        emit({
            sessionUpdate: "tool_call_content_chunk",
            toolCallId: "tc-mixed",
            content: [
                { type: "content", content: { type: "text", text: "page" } },
                imageContent(pngBase64(4)),
            ],
        });
        await waitFor(() => toolUpserts(events, "tc-mixed").length === 2);
        const upsert = lastUpsert(events, "tc-mixed");
        expect(upsert?.output).toBe("start page");
        expect(upsert?.outputImages).toEqual([{ index: 0, mimeType: "image/png", sizeBytes: 64 }]);
        // The upsert carries the whole output, so no separate delta repeats the text.
        expect(events.some((e) => e.type === "item.delta" && e.itemId === upsert?.id)).toBe(false);

        // A later text-only chunk keeps the fast delta path; the next upsert carries images forward.
        emit({
            sessionUpdate: "tool_call_content_chunk",
            toolCallId: "tc-mixed",
            content: { type: "content", content: { type: "text", text: "!" } },
        });
        await waitFor(() => events.some((e) => e.type === "item.delta" && e.itemId === upsert?.id));
        emit({ sessionUpdate: "tool_call_update", toolCallId: "tc-mixed", status: "completed" });
        await waitFor(() => lastUpsert(events, "tc-mixed")?.status === "completed");
        expect(lastUpsert(events, "tc-mixed")?.output).toBe("start page!");
        expect(lastUpsert(events, "tc-mixed")?.outputImages).toHaveLength(1);
        await close();
    });

    test("a 9th distinct image is ignored", async () => {
        const { store, events, emit, close } = await startWithMedia();
        const images = Array.from({ length: 9 }, (_, i) => pngBase64(10 + i));
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-many",
            title: "gallery",
            status: "in_progress",
            content: images.slice(0, 5).map(imageContent),
        });
        await waitFor(() => lastUpsert(events, "tc-many")?.outputImages?.length === 5);
        emit({
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-many",
            status: "completed",
            content: images.map(imageContent),
        });
        await waitFor(() => lastUpsert(events, "tc-many")?.status === "completed");
        const upsert = lastUpsert(events, "tc-many");
        expect(upsert?.outputImages?.map((image) => image.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(existsSync(toolFile(store, upsert?.id ?? "", 7))).toBe(true);
        expect(readdirSync(dirname(toolFile(store, upsert?.id ?? "", 0)))).toHaveLength(8);
        await close();
    });

    test("images on a read tool store nothing; agent message images keep their text form", async () => {
        const { store, events, emit, close } = await startWithMedia();
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-read",
            title: "Read a.png",
            kind: "read",
            status: "completed",
            locations: [{ path: "/x/a.png" }],
            content: [imageContent(pngBase64(5))],
        });
        emit({
            sessionUpdate: "agent_message_chunk",
            content: { type: "image", mimeType: "image/png", data: pngBase64(6) },
        });
        await waitFor(() =>
            events.some((e) => e.type === "item.upsert" && e.item.kind === "assistant_message"),
        );
        const read = events.find((e) => e.type === "item.upsert" && e.item.kind === "file_read");
        expect(read?.type === "item.upsert" && "outputImages" in read.item).toBe(false);
        const message = events.find(
            (e) => e.type === "item.upsert" && e.item.kind === "assistant_message",
        );
        expect(
            message?.type === "item.upsert" && message.item.kind === "assistant_message"
                ? message.item.text
                : "",
        ).toBe("[ACP image (image/png)]");
        expect(existsSync(dirname(toolFile(store, "any", 0)))).toBe(false);
        await close();
    });

    test("padded and unpadded encodings of the same bytes take one slot", async () => {
        const { events, emit, close } = await startWithMedia();
        // 64 bytes encode with `==` padding; the unpadded form decodes to the same bytes.
        const padded = pngBase64(20);
        expect(padded.endsWith("==")).toBe(true);
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-pad",
            title: "screenshot",
            status: "in_progress",
            content: [imageContent(padded)],
        });
        await waitFor(() => lastUpsert(events, "tc-pad")?.outputImages?.length === 1);
        emit({
            sessionUpdate: "tool_call_update",
            toolCallId: "tc-pad",
            status: "completed",
            content: [imageContent(padded.replace(/=+$/, "")), imageContent(pngBase64(21, 80))],
        });
        await waitFor(() => lastUpsert(events, "tc-pad")?.status === "completed");
        expect(lastUpsert(events, "tc-pad")?.outputImages).toEqual([
            { index: 0, mimeType: "image/png", sizeBytes: 64 },
            { index: 1, mimeType: "image/png", sizeBytes: 80 },
        ]);
        await close();
    });

    test("an image arriving after close begins stores nothing", async () => {
        const { store, events, emit, close } = await startWithMedia();
        const closing = close();
        emit({
            sessionUpdate: "tool_call",
            toolCallId: "tc-late",
            title: "screenshot",
            status: "completed",
            content: [imageContent(pngBase64(30))],
        });
        emit({
            sessionUpdate: "tool_call_content_chunk",
            toolCallId: "tc-late",
            content: imageContent(pngBase64(31)),
        });
        await closing;
        expect(toolUpserts(events, "tc-late")).toEqual([]);
        expect(existsSync(dirname(toolFile(store, "any", 0)))).toBe(false);
    });
});

describe("recordToolImages", () => {
    const sink: SdkMediaSink = {
        saveToolImage: (_itemId, index, base64) => ({
            index,
            mimeType: "image/png",
            sizeBytes: base64.length,
        }),
    };
    const baseCall: AcpNormalizedToolCall = {
        toolCallId: "tc",
        diffs: [],
        locations: [],
        changedPaths: [],
    };

    test("the returned call keeps image keys and entries, never the raw blocks", () => {
        const block = { base64: "iVBORw0KGgo=", mimeType: "image/png" };
        const first = recordToolImages({ ...baseCall, images: [block] }, [block], "item", sink);
        expect(first.images).toBeUndefined();
        expect(first.imageKeys).toHaveLength(1);
        expect(first.outputImages).toHaveLength(1);
        // Nothing new: the raw blocks are still dropped.
        const again = recordToolImages({ ...first, images: [block] }, [block], "item", sink);
        expect(again.images).toBeUndefined();
        expect(again.imageKeys).toEqual(first.imageKeys);
    });
});

describe("AcpDriver prompt images", () => {
    const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    let imageDir: string | undefined;

    afterEach(async () => {
        if (imageDir) await rm(imageDir, { recursive: true, force: true });
        imageDir = undefined;
    });

    async function makeImage(): Promise<SdkPromptImage> {
        imageDir = await mkdtemp(join(tmpdir(), "acp-prompt-images-"));
        const file = join(imageDir, "shot.png");
        await writeFile(file, PNG_BYTES);
        return {
            id: "att-1",
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: PNG_BYTES.length,
            width: 4,
            height: 3,
            file,
        };
    }

    type PromptBlock = { type: string; text?: string; mimeType?: string; data?: string };

    async function startAgent(
        agentType: "opencode" | "kimi",
        opts: {
            image?: boolean;
            kimiSkillDiscovery?: boolean;
            systemPrompt?: string;
        } = {},
    ) {
        const fixture = acpFixtures.agents[agentType];
        const initializeResult =
            opts.image === false
                ? {
                      ...fixture.initializeResult,
                      agentCapabilities: {
                          ...fixture.initializeResult.agentCapabilities,
                          promptCapabilities: { image: false, embeddedContext: true },
                      },
                  }
                : fixture.initializeResult;
        let peer!: FakeAcpRpcPeer;
        const events: SdkStreamEvent[] = [];
        const driver = new AcpDriver(agentType, {
            resolveExecutable: () => `/usr/local/bin/${agentType}`,
            buildPath: () => "/usr/local/bin",
            kimiCommandsWaitTimeoutMs: 500,
            writeInstructionFile: async () => "/tmp/taskflow-skills/prompt.md",
            createRpcClient: (options) => {
                peer = new FakeAcpRpcPeer(options, {
                    onRequest: (method) => {
                        if (method === "initialize") return initializeResult;
                        if (method === "session/new") {
                            if (opts.kimiSkillDiscovery) {
                                setTimeout(() => {
                                    peer.emitNotification("session/update", {
                                        sessionId: fixture.newSessionResult.sessionId,
                                        update: {
                                            sessionUpdate: "available_commands_update",
                                            availableCommands: [
                                                { name: "skill:ship", description: "Ship" },
                                            ],
                                        },
                                    });
                                }, 20);
                            }
                            return fixture.newSessionResult;
                        }
                        if (method === "session/set_config_option") {
                            return { configOptions: fixture.newSessionResult.configOptions };
                        }
                        if (method === "session/prompt") return { stopReason: "end_turn" };
                        return {};
                    },
                });
                return peer;
            },
        });
        const handle = await driver.start(
            makeStartCtx({
                agentType,
                ...(opts.systemPrompt !== undefined ? { systemPrompt: opts.systemPrompt } : {}),
            }),
            {
                onEvent: (ev) => events.push(ev),
                onNativeSessionId: () => {},
                onExit: () => {},
            },
        );
        const sentPrompts = (): PromptBlock[][] =>
            peer.calls
                .filter((c) => c.method === "session/prompt")
                .map((c) => (c.params as { prompt: PromptBlock[] }).prompt);
        const userItems = () =>
            events.flatMap((e) =>
                e.type === "item.upsert" && e.item.kind === "user_message" ? [e.item] : [],
            );
        return { handle, events, sentPrompts, userItems };
    }

    test("one attachment yields one user item with attachments and one image block", async () => {
        const image = await makeImage();
        const { handle, events, sentPrompts, userItems } = await startAgent("opencode", {
            systemPrompt: "",
        });
        expect(handle.imageInput).toBe(true);

        await handle.sendPrompt("What is this?", [image]);
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const items = userItems();
        expect(items).toHaveLength(1);
        expect(items[0]?.attachments).toEqual([
            {
                id: "att-1",
                name: "shot.png",
                mimeType: "image/png",
                sizeBytes: PNG_BYTES.length,
                width: 4,
                height: 3,
            },
        ]);
        expect(sentPrompts()).toEqual([
            [
                { type: "text", text: "What is this?" },
                { type: "image", mimeType: "image/png", data: PNG_BYTES.toString("base64") },
            ],
        ]);
        await handle.close();
    });

    test("an agent without image capability rejects images and emits no user item", async () => {
        const image = await makeImage();
        const { handle, events, sentPrompts, userItems } = await startAgent("opencode", {
            image: false,
        });
        expect(handle.imageInput).toBe(false);

        await expectRejects(handle.sendPrompt("Look", [image]), "This agent can't take images");
        await Bun.sleep(20);
        expect(userItems()).toHaveLength(0);
        expect(events.some((e) => e.type === "turn.started")).toBe(false);
        expect(sentPrompts()).toHaveLength(0);
        await handle.close();
    });

    test("a delayed Kimi slash prompt with an attachment sends the image block", async () => {
        const image = await makeImage();
        const { handle, events, sentPrompts, userItems } = await startAgent("kimi", {
            kimiSkillDiscovery: true,
        });

        await handle.sendPrompt("/ship now", [image]);
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const prompts = sentPrompts();
        expect(prompts).toHaveLength(1);
        const blocks = prompts[0] ?? [];
        expect(blocks).toHaveLength(2);
        expect(blocks[0]?.type).toBe("text");
        expect(blocks[0]?.text?.startsWith("/ship now\n\n<taskflow-context>\n")).toBe(true);
        expect(blocks[1]).toEqual({
            type: "image",
            mimeType: "image/png",
            data: PNG_BYTES.toString("base64"),
        });
        expect(userItems()).toHaveLength(1);
        expect(userItems()[0]?.attachments?.[0]?.mimeType).toBe("image/png");
        await handle.close();
    });

    test("an image-only first turn still sends the injected context as its text block", async () => {
        const image = await makeImage();
        const { handle, events, sentPrompts, userItems } = await startAgent("kimi");

        await handle.sendPrompt("", [image]);
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        const blocks = sentPrompts()[0] ?? [];
        expect(blocks).toHaveLength(2);
        expect(blocks[0]?.type).toBe("text");
        expect(blocks[0]?.text).toContain("<taskflow-context>");
        expect(blocks[1]?.type).toBe("image");
        expect(userItems()).toHaveLength(1);
        expect(userItems()[0]?.text).toBe("");
        await handle.close();
    });

    test("an image-only prompt with no context sends no text block", async () => {
        const image = await makeImage();
        const { handle, events, sentPrompts } = await startAgent("opencode", {
            systemPrompt: "",
        });

        await handle.sendPrompt("", [image]);
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        expect(sentPrompts()).toEqual([
            [{ type: "image", mimeType: "image/png", data: PNG_BYTES.toString("base64") }],
        ]);
        await handle.close();
    });

    test("a plain text prompt is unchanged", async () => {
        const { handle, events, sentPrompts, userItems } = await startAgent("opencode", {
            systemPrompt: "",
        });

        await handle.sendPrompt("Just text");
        await waitFor(() => events.some((e) => e.type === "turn.completed"));

        expect(sentPrompts()).toEqual([[{ type: "text", text: "Just text" }]]);
        expect(userItems()).toHaveLength(1);
        expect(userItems()[0]?.attachments).toBeUndefined();
        await handle.close();
    });
});

describe("MCP transport selection", () => {
    for (const agentType of ["opencode", "kimi", "antigravity"] as const) {
        for (const http of [true, false]) {
            test(`${agentType}: HTTP capability ${http}`, async () => {
                let peer!: FakeAcpRpcPeer;
                const fixture = acpFixtures.agents[agentType];
                const driver = new AcpDriver(agentType, {
                    resolveExecutable: () => "/usr/local/bin/agent",
                    buildPath: () => "/usr/local/bin",
                    writeInstructionFile: async () => "/tmp/test-instructions",
                    createRpcClient: (options) =>
                        (peer = new FakeAcpRpcPeer(options, {
                            onRequest: (method) => {
                                if (method === "initialize")
                                    return {
                                        ...fixture.initializeResult,
                                        agentCapabilities: {
                                            ...fixture.initializeResult.agentCapabilities,
                                            mcpCapabilities: http ? { http: true } : undefined,
                                            mcp_capabilities: undefined,
                                        },
                                    };
                                if (method === "session/new") return fixture.newSessionResult;
                                return {};
                            },
                        })),
                });
                const handle = await driver.start(makeStartCtx({ agentType }), {
                    onEvent: () => {},
                    onExit: () => {},
                    onNativeSessionId: () => {},
                });
                const params = peer.calls.find((call) => call.method === "session/new")?.params;
                expect(params).toMatchObject({
                    mcpServers:
                        agentType === "antigravity" && http
                            ? [
                                  {
                                      type: "http",
                                      name: "taskflow",
                                      url: "http://127.0.0.1:4123/api/mcp",
                                      headers: [
                                          { name: "Authorization", value: "Bearer mcp-test" },
                                      ],
                                  },
                              ]
                            : [
                                  {
                                      name: "taskflow",
                                      ...mcpBridgeCommand(),
                                      env: [
                                          {
                                              name: "TASKFLOW_MCP_URL",
                                              value: "http://127.0.0.1:4123/api/mcp",
                                          },
                                          {
                                              name: "TASKFLOW_MCP_AUTHORIZATION",
                                              value: "Bearer mcp-test",
                                          },
                                      ],
                                  },
                              ],
                });
                await handle.close();
            });
        }
    }
});
