import { inlinePreviewFixture } from "./inline-preview-fixture";
import { renderCases, checkRenderUpserts } from "./html-render-cases";
import { createHtmlRenderLedger } from "../../html-render/render-ledger";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "fs";
import { rm } from "fs/promises";
import { homedir, tmpdir } from "os";
import { join } from "path";
import type { SdkStreamEvent, SdkTurnItem } from "@taskflow/shared";
import { deferred } from "../../../../tests/deferred";
import { expectRejects } from "../../../../tests/expect-rejects";
import {
    CodexAppServerDriver,
    codexApprovalsReviewer,
    encodeCodexCommandApprovalResponse,
    encodeCodexFileChangeApprovalResponse,
    encodeCodexPermissionsApprovalResponse,
    encodeCodexUserInputResponse,
    sandboxModeToSandboxPolicy,
    type CodexRpcClient,
} from "../codex-driver";
import { hasPriorSdkTurns } from "../prior-turns";
import {
    JsonRpcError,
    type JsonRpcExitInfo,
    type JsonRpcId,
    type JsonRpcRequestOptions,
    type JsonRpcServerRequest,
    type JsonRpcServerRequestResponder,
    type JsonRpcStdioClientOptions,
} from "../jsonrpc-stdio";
import {
    SdkDefinitivePreDeliveryError,
    type SdkDriverCallbacks,
    type SdkDriverStartContext,
    type SdkPromptImage,
} from "../types";
import codexSchemasFixture from "./fixtures/codex-schemas.json";
import { createMediaStore, type MediaStore } from "../../media/media-store";
import {
    createToolImageSink,
    DISABLED_MEDIA_SINK,
    toolOutputImageLookup,
} from "../../media/tool-images";

type JsonSchema = Record<string, unknown>;

function resolveJsonPointer(root: JsonSchema, ref: string): JsonSchema {
    if (!ref.startsWith("#/")) {
        throw new Error(`Unsupported external $ref: ${ref}`);
    }
    const parts = ref.slice(2).split("/");
    let cur: unknown = root;
    for (const part of parts) {
        if (typeof cur !== "object" || cur === null || !(part in cur)) {
            throw new Error(`Unresolved $ref: ${ref}`);
        }
        cur = (cur as Record<string, unknown>)[part];
    }
    return cur as JsonSchema;
}

function validateAgainstSchema(
    value: unknown,
    schema: JsonSchema,
    root: JsonSchema = schema,
    path = "$",
): string[] {
    if (typeof schema.$ref === "string") {
        const target = resolveJsonPointer(root, schema.$ref);
        return validateAgainstSchema(value, target, root, path);
    }

    const errors: string[] = [];

    if (Array.isArray(schema.allOf)) {
        for (const sub of schema.allOf) {
            errors.push(...validateAgainstSchema(value, sub as JsonSchema, root, path));
        }
    }

    if (Array.isArray(schema.anyOf)) {
        const matched = schema.anyOf.some(
            (sub) => validateAgainstSchema(value, sub as JsonSchema, root, path).length === 0,
        );
        if (!matched) {
            errors.push(`${path}: value did not match anyOf`);
        }
    }

    if (Array.isArray(schema.oneOf)) {
        const matches = schema.oneOf.filter(
            (sub) => validateAgainstSchema(value, sub as JsonSchema, root, path).length === 0,
        );
        if (matches.length !== 1) {
            errors.push(`${path}: value matched ${matches.length} branches of oneOf (expected 1)`);
        }
    }

    if (Array.isArray(schema.enum)) {
        const found = schema.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value));
        if (!found) {
            errors.push(`${path}: value ${JSON.stringify(value)} not in enum`);
        }
    }

    if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) {
        errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
    }

    if (schema.type !== undefined) {
        const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
        const matchesType = allowed.some((t) => {
            switch (t) {
                case "null":
                    return value === null;
                case "boolean":
                    return typeof value === "boolean";
                case "string":
                    return typeof value === "string";
                case "number":
                    return typeof value === "number" && Number.isFinite(value);
                case "integer":
                    return typeof value === "number" && Number.isInteger(value);
                case "array":
                    return Array.isArray(value);
                case "object":
                    return typeof value === "object" && value !== null && !Array.isArray(value);
                default:
                    return false;
            }
        });
        if (!matchesType) {
            errors.push(`${path}: expected type ${JSON.stringify(allowed)}, got ${typeof value}`);
            return errors;
        }
    }

    if (typeof value === "string" && typeof schema.minLength === "number") {
        if (value.length < schema.minLength) {
            errors.push(`${path}: string length ${value.length} < minLength ${schema.minLength}`);
        }
    }

    if (typeof value === "number" && typeof schema.minimum === "number") {
        if (value < schema.minimum) {
            errors.push(`${path}: number ${value} < minimum ${schema.minimum}`);
        }
    }

    if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
        for (let i = 0; i < value.length; i += 1) {
            errors.push(
                ...validateAgainstSchema(
                    value[i],
                    schema.items as JsonSchema,
                    root,
                    `${path}[${i}]`,
                ),
            );
        }
    }

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (Array.isArray(schema.required)) {
            for (const reqKey of schema.required) {
                if (typeof reqKey === "string" && !(reqKey in record)) {
                    errors.push(`${path}: missing required property "${reqKey}"`);
                }
            }
        }
        const props =
            typeof schema.properties === "object" && schema.properties !== null
                ? (schema.properties as Record<string, JsonSchema>)
                : {};
        for (const [key, val] of Object.entries(record)) {
            if (key in props) {
                errors.push(...validateAgainstSchema(val, props[key], root, `${path}.${key}`));
            } else if (schema.additionalProperties === false) {
                errors.push(`${path}: unexpected additional property "${key}"`);
            } else if (
                typeof schema.additionalProperties === "object" &&
                schema.additionalProperties !== null
            ) {
                errors.push(
                    ...validateAgainstSchema(
                        val,
                        schema.additionalProperties as JsonSchema,
                        root,
                        `${path}.${key}`,
                    ),
                );
            }
        }
    }

    return errors;
}

function assertValidSchema(value: unknown, schema: JsonSchema, label: string): void {
    const errors = validateAgainstSchema(value, schema);
    if (errors.length > 0) {
        throw new Error(`Schema validation failed for ${label}:\n${errors.join("\n")}`);
    }
}

interface FakeRpcHarness {
    client: CodexRpcClient;
    spawnOptions: JsonRpcStdioClientOptions;
    requests: Array<{ method: string; params: unknown; opts?: JsonRpcRequestOptions }>;
    notifications: Array<{ method: string; params: unknown }>;
    closeCalls: Array<{ force?: boolean }>;
    captureDescendantsCalls: () => number;
    serverRequestReplies: Array<
        | { id: JsonRpcId; kind: "result"; result: unknown }
        | { id: JsonRpcId; kind: "error"; code: number; message: string; data?: unknown }
    >;
    emitNotification: (method: string, params: unknown) => void;
    sendServerRequest: (id: JsonRpcId, method: string, params: unknown) => void;
    triggerProcessExit: (code: number) => void;
    triggerExit: (info: JsonRpcExitInfo) => void;
}

function createFakeRpcFactory(
    onRequest: (method: string, params: unknown, opts?: JsonRpcRequestOptions) => unknown,
    opts: {
        pid?: number;
        stderrTail?: string;
        closeError?: Error;
        /** Answers the `skills/list` every session sends at startup. Default: no skills. */
        skillsList?: (params: unknown) => unknown;
    } = {},
): {
    createRpcClient: (options: JsonRpcStdioClientOptions) => CodexRpcClient;
    getHarness: () => FakeRpcHarness;
} {
    let harness: FakeRpcHarness | null = null;

    const createRpcClient = (options: JsonRpcStdioClientOptions): CodexRpcClient => {
        const requests: Array<{ method: string; params: unknown; opts?: JsonRpcRequestOptions }> =
            [];
        const notifications: Array<{ method: string; params: unknown }> = [];
        const closeCalls: Array<{ force?: boolean }> = [];
        let captureCount = 0;
        const serverRequestReplies: FakeRpcHarness["serverRequestReplies"] = [];
        const exitCbs = new Set<(info: JsonRpcExitInfo) => void>();
        if (options.onExit) exitCbs.add(options.onExit);

        const client: CodexRpcClient = {
            pid: opts.pid ?? 4242,
            startedAt: "2026-12-12T10:00:00.000Z",
            stderrTail: opts.stderrTail ?? "",
            async request<T = unknown>(
                method: string,
                params?: unknown,
                reqOpts?: JsonRpcRequestOptions,
            ): Promise<T> {
                requests.push({ method, params, opts: reqOpts });
                if (method === "skills/list") {
                    return (opts.skillsList ? await opts.skillsList(params) : { data: [] }) as T;
                }
                return (await onRequest(method, params, reqOpts)) as T;
            },
            async notify(method: string, params?: unknown): Promise<void> {
                notifications.push({ method, params });
            },
            async close(closeOpts?: { force?: boolean }): Promise<void> {
                closeCalls.push(closeOpts ?? {});
                if (opts.closeError) {
                    throw opts.closeError;
                }
            },
            onExit(cb) {
                exitCbs.add(cb);
                return () => exitCbs.delete(cb);
            },
            hasPendingSignals: () => false,
            waitForPendingSignals: async () => {},
            captureDescendants: async () => {
                captureCount += 1;
            },
        };

        harness = {
            client,
            spawnOptions: options,
            requests,
            notifications,
            closeCalls,
            captureDescendantsCalls: () => captureCount,
            serverRequestReplies,
            emitNotification(method, params) {
                options.onNotification?.(method, params);
            },
            sendServerRequest(id, method, params) {
                let settled = false;
                const responder: JsonRpcServerRequestResponder = {
                    get settled() {
                        return settled;
                    },
                    async respond(result: unknown) {
                        if (settled) return;
                        settled = true;
                        serverRequestReplies.push({ id, kind: "result", result });
                    },
                    async reject(code: number, message: string, data?: unknown) {
                        if (settled) return;
                        settled = true;
                        serverRequestReplies.push({ id, kind: "error", code, message, data });
                    },
                };
                const req: JsonRpcServerRequest = { id, method, params };
                void options.onServerRequest?.(req, responder);
            },
            triggerProcessExit(code) {
                options.onProcessExit?.(code);
            },
            triggerExit(info) {
                for (const cb of exitCbs) cb(info);
            },
        };

        return client;
    };

    return {
        createRpcClient,
        getHarness: () => {
            if (!harness) throw new Error("RPC client was not created");
            return harness;
        },
    };
}

/** Methods requested so far, without the skill lookup every session starts in the background. */
function rpcMethods(h: FakeRpcHarness): string[] {
    return h.requests.map((r) => r.method).filter((method) => method !== "skills/list");
}

function requestParams(h: FakeRpcHarness, method: string, nth = 0): unknown {
    return h.requests.filter((r) => r.method === method)[nth]?.params;
}

function makeStartCtx(overrides: Partial<SdkDriverStartContext> = {}): SdkDriverStartContext {
    return {
        sessionId: "sess-1",
        agentType: "codex",
        cwd: "/repo/project",
        env: {
            TASKFLOW_API_URL: "http://127.0.0.1:4123",
            TASKFLOW_API_TOKEN: "scoped-sdk-agent-token",
            TASKFLOW_SESSION_ID: "sess-1",
        },
        agentOptions: {
            type: "codex",
            model: "gpt-6.2",
            reasoningEffort: "high",
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
        },
        accountHomeDir: "/Users/test/.codex-work",
        systemPrompt: "Follow Taskflow instructions.",
        skillPath: "/tmp/skill.md",
        media: DISABLED_MEDIA_SINK,
        mcp: { url: "http://127.0.0.1:4123/api/mcp", authorization: "Bearer mcp-test" },
        htmlRenders: { take: () => null },
        ...overrides,
    };
}

function makeCallbacks() {
    const events: SdkStreamEvent[] = [];
    const nativeSessionIds: string[] = [];
    const childPids: Array<{ pid: number; startedAt?: string }> = [];
    let processExitCount = 0;
    const exits: Array<{ exitCode: number; error?: string }> = [];

    const callbacks: SdkDriverCallbacks = {
        onEvent: (event) => events.push(event),
        onNativeSessionId: (id) => nativeSessionIds.push(id),
        onChildPid: (pid, startedAt) => childPids.push({ pid, startedAt }),
        onProcessExit: () => {
            processExitCount += 1;
        },
        onExit: (exitCode, error) => exits.push({ exitCode, error }),
    };

    return {
        callbacks,
        events,
        nativeSessionIds,
        childPids,
        getProcessExitCount: () => processExitCount,
        exits,
    };
}

function lastOpenedRequest(events: SdkStreamEvent[]) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
        const evt = events[i];
        if (evt.type === "request.opened") return evt.request;
    }
    throw new Error("Expected a request.opened event");
}

describe("CodexAppServerDriver schema fixture & pure helpers", () => {
    test("codex-schemas.json carries generating CLI version metadata and validator rejects invalid shapes", () => {
        expect(codexSchemasFixture.metadata.codexVersion).toMatch(/^codex-cli\s+\d+\.\d+\.\d+/);
        expect(codexSchemasFixture.metadata.command).toBe(
            "codex app-server generate-json-schema --experimental",
        );

        // Negative checks ensuring our schema validator catches real mismatches.
        expect(
            validateAgainstSchema(
                { decision: "allow_once" },
                codexSchemasFixture.schemas["item/commandExecution/requestApproval"].response,
            ).length,
        ).toBeGreaterThan(0);

        expect(
            validateAgainstSchema(
                { answers: { q1: "plain-string-not-wrapped" } },
                codexSchemasFixture.schemas["item/tool/requestUserInput"].response,
            ).length,
        ).toBeGreaterThan(0);

        expect(
            validateAgainstSchema(
                { threadId: "t1", input: [{ type: "text", text: "hi" }], effort: "" },
                codexSchemasFixture.schemas["turn/start"],
            ).length,
        ).toBeGreaterThan(0);

        expect(
            validateAgainstSchema(
                {
                    threadId: "t1",
                    input: [{ type: "text", text: "hi" }],
                    sandboxPolicy: { type: "workspace-write" },
                },
                codexSchemasFixture.schemas["turn/start"],
            ).length,
        ).toBeGreaterThan(0);
    });

    test("codexApprovalsReviewer returns 'user' only for interactive policies without bypass", () => {
        expect(codexApprovalsReviewer({ approvalPolicy: "on-request" })).toBe("user");
        expect(codexApprovalsReviewer({ approvalPolicy: "untrusted" })).toBe("user");
        expect(codexApprovalsReviewer({ approvalPolicy: "never" })).toBeUndefined();
        expect(
            codexApprovalsReviewer({
                approvalPolicy: "on-request",
                dangerouslyBypassApprovalsAndSandbox: true,
            }),
        ).toBeUndefined();
        expect(codexApprovalsReviewer({})).toBeUndefined();
    });

    test("separate response encoders produce schema-valid payloads", () => {
        const cmdSchema =
            codexSchemasFixture.schemas["item/commandExecution/requestApproval"].response;
        const fileSchema = codexSchemasFixture.schemas["item/fileChange/requestApproval"].response;
        const permSchema = codexSchemasFixture.schemas["item/permissions/requestApproval"].response;
        const userInputSchema = codexSchemasFixture.schemas["item/tool/requestUserInput"].response;

        for (const decision of ["allow_once", "allow_session", "deny"] as const) {
            assertValidSchema(
                encodeCodexCommandApprovalResponse(decision),
                cmdSchema,
                `command ${decision}`,
            );
            assertValidSchema(
                encodeCodexFileChangeApprovalResponse(decision),
                fileSchema,
                `fileChange ${decision}`,
            );
            assertValidSchema(
                encodeCodexPermissionsApprovalResponse(decision, {
                    fileSystem: { read: ["/tmp"], write: ["/repo"] },
                    network: { enabled: true },
                }),
                permSchema,
                `permissions ${decision}`,
            );
        }

        expect(
            encodeCodexPermissionsApprovalResponse("allow_once", { network: { enabled: true } }),
        ).toEqual({
            permissions: { network: { enabled: true } },
            scope: "turn",
        });
        expect(
            encodeCodexPermissionsApprovalResponse("allow_session", {
                network: { enabled: true },
                ignoredField: "must-strip",
            }),
        ).toEqual({
            permissions: { network: { enabled: true } },
            scope: "session",
        });
        expect(
            encodeCodexPermissionsApprovalResponse("deny", { network: { enabled: true } }),
        ).toEqual({ permissions: {} });

        const encodedUserInput = encodeCodexUserInputResponse({ q1: "Option A", q2: ["x", "y"] }, [
            "q1",
            "q2",
            "q3",
        ]);
        assertValidSchema(encodedUserInput, userInputSchema, "userInput");
        expect(encodedUserInput).toEqual({
            answers: {
                q1: { answers: ["Option A"] },
                q2: { answers: ["x", "y"] },
                q3: { answers: [] },
            },
        });

        expect(sandboxModeToSandboxPolicy("read-only")).toEqual({ type: "readOnly" });
        expect(sandboxModeToSandboxPolicy("workspace-write")).toEqual({ type: "workspaceWrite" });
        expect(sandboxModeToSandboxPolicy("danger-full-access")).toEqual({
            type: "dangerFullAccess",
        });
    });
});

describe("CodexAppServerDriver lifecycle, streaming, approvals & config", () => {
    test("performs initialize -> initialized -> thread/start -> turn/start with streaming deltas and token usage", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return { userAgent: "codex/0.177.3" };
            if (method === "thread/start") {
                return {
                    thread: { id: "thr-100" },
                    model: "gpt-6.2",
                    cwd: "/repo/project",
                };
            }
            if (method === "turn/start") {
                return { turn: { id: "turn-1", status: "inProgress", items: [] } };
            }
            throw new Error(`Unexpected RPC method: ${method}`);
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin:/usr/bin",
            baseEnv: () => ({ HOME: "/Users/test", ELECTRON_RUN_AS_NODE: "1" }),
            clientVersion: "1.2.3",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Spawn args, omitted JSON-RPC header, and environment isolation.
        expect(h.spawnOptions.argv).toEqual([
            "/usr/local/bin/codex",
            "app-server",
            "-c",
            "thread_unload_delay_secs=0",
        ]);
        expect(h.spawnOptions.includeJsonRpcHeader).toBe(false);
        expect(h.spawnOptions.env?.CODEX_HOME).toBe("/Users/test/.codex-work");
        expect(h.spawnOptions.env?.HOME).toBe("/Users/test");
        expect(h.spawnOptions.env?.TASKFLOW_API_TOKEN).toBe("scoped-sdk-agent-token");
        expect(h.spawnOptions.env?.ELECTRON_RUN_AS_NODE).toBeUndefined();
        expect(cb.nativeSessionIds).toEqual(["thr-100"]);
        expect(cb.childPids[0]?.pid).toBe(4242);

        // Validate initialize, initialized, and thread/start against real Codex schemas.
        expect(h.requests[0]?.method).toBe("initialize");
        assertValidSchema(
            h.requests[0]?.params,
            codexSchemasFixture.schemas.initialize,
            "initialize",
        );
        expect(h.requests[0]?.params).toEqual({
            clientInfo: { name: "taskflow", version: "1.2.3" },
            capabilities: { experimentalApi: true, requiredHumanApproval: true },
        });
        expect(h.notifications).toEqual([{ method: "initialized", params: undefined }]);

        expect(h.requests[1]?.method).toBe("thread/start");
        assertValidSchema(
            h.requests[1]?.params,
            codexSchemasFixture.schemas["thread/start"],
            "thread/start",
        );
        expect(h.requests[1]?.params).toEqual({
            cwd: "/repo/project",
            model: "gpt-6.2",
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            developerInstructions: "Follow Taskflow instructions.",
            config: {
                "shell_environment_policy.set.TASKFLOW_API_TOKEN": "scoped-sdk-agent-token",
                "mcp_servers.taskflow.url": "http://127.0.0.1:4123/api/mcp",
                "mcp_servers.taskflow.http_headers": { Authorization: "Bearer mcp-test" },
                "mcp_servers.taskflow.tool_timeout_sec": 360,
            },
        });
        expect(h.spawnOptions.argv.join(" ")).not.toContain("scoped-sdk-agent-token");

        // Send a prompt and validate turn/start against schema.
        await handle.sendPrompt("Fix the build");
        expect(rpcMethods(h)).toEqual(["initialize", "thread/start", "turn/start"]);
        assertValidSchema(
            requestParams(h, "turn/start"),
            codexSchemasFixture.schemas["turn/start"],
            "turn/start",
        );
        expect(requestParams(h, "turn/start")).toEqual({
            threadId: "thr-100",
            input: [{ type: "text", text: "Fix the build" }],
            model: "gpt-6.2",
            effort: "high",
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            sandboxPolicy: { type: "workspaceWrite" },
        });

        // Stream notifications: reasoning, command execution, file change, plan, todo, assistant, token usage, turn completed.
        h.emitNotification("turn/started", {
            threadId: "thr-100",
            turn: { id: "turn-1", status: "inProgress", items: [], startedAt: 1700000000 },
        });
        h.emitNotification("item/started", {
            threadId: "thr-100",
            turnId: "turn-1",
            startedAtMs: 1700000001000,
            item: { type: "reasoning", id: "r-1", summary: [], content: [] },
        });
        h.emitNotification("item/reasoning/summaryTextDelta", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "r-1",
            summaryIndex: 0,
            delta: "Checking logs",
        });
        h.emitNotification("item/reasoning/summaryPartAdded", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "r-1",
            summaryIndex: 1,
        });
        h.emitNotification("item/reasoning/textDelta", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "r-1",
            contentIndex: 0,
            delta: "Found syntax error",
        });
        h.emitNotification("item/completed", {
            threadId: "thr-100",
            turnId: "turn-1",
            completedAtMs: 1700000002000,
            item: { type: "reasoning", id: "r-1", summary: [], content: [] },
        });

        h.emitNotification("item/started", {
            threadId: "thr-100",
            turnId: "turn-1",
            startedAtMs: 1700000002100,
            item: {
                type: "commandExecution",
                id: "cmd-1",
                command: "bun test",
                cwd: "/repo/project",
                commandActions: [],
                status: "inProgress",
            },
        });
        h.emitNotification("item/commandExecution/outputDelta", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "cmd-1",
            delta: "1 pass\n",
        });
        h.emitNotification("item/completed", {
            threadId: "thr-100",
            turnId: "turn-1",
            completedAtMs: 1700000002500,
            item: {
                type: "commandExecution",
                id: "cmd-1",
                command: "bun test",
                cwd: "/repo/project",
                commandActions: [],
                status: "completed",
                aggregatedOutput: "1 pass\n",
                exitCode: 0,
            },
        });

        h.emitNotification("item/completed", {
            threadId: "thr-100",
            turnId: "turn-1",
            completedAtMs: 1700000002800,
            item: {
                type: "fileChange",
                id: "fc-1",
                status: "completed",
                changes: [
                    {
                        path: "src/index.ts",
                        kind: { type: "update", move_path: null },
                        diff: "-const a = 1;\n+const a = 2;\n+const b = 3;",
                    },
                ],
            },
        });

        h.emitNotification("turn/plan/updated", {
            threadId: "thr-100",
            turnId: "turn-1",
            explanation: null,
            plan: [
                { step: "Inspect failure", status: "completed" },
                { step: "Patch code", status: "inProgress" },
            ],
        });

        h.emitNotification("item/plan/delta", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "plan-item-1",
            delta: "# Proposed plan\n1. Fix bug",
        });

        h.emitNotification("item/agentMessage/delta", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "msg-1",
            delta: "Build is ",
        });
        h.emitNotification("item/agentMessage/delta", {
            threadId: "thr-100",
            turnId: "turn-1",
            itemId: "msg-1",
            delta: "fixed.",
        });
        h.emitNotification("item/completed", {
            threadId: "thr-100",
            turnId: "turn-1",
            completedAtMs: 1700000003000,
            item: { type: "agentMessage", id: "msg-1", text: "Build is fixed." },
        });

        h.emitNotification("thread/tokenUsage/updated", {
            threadId: "thr-100",
            turnId: "turn-1",
            tokenUsage: {
                total: {
                    inputTokens: 1200,
                    cachedInputTokens: 300,
                    cacheWriteInputTokens: 50,
                    outputTokens: 450,
                    reasoningOutputTokens: 100,
                    totalTokens: 1650,
                },
                last: {
                    inputTokens: 1200,
                    cachedInputTokens: 300,
                    cacheWriteInputTokens: 50,
                    outputTokens: 450,
                    reasoningOutputTokens: 100,
                    totalTokens: 1650,
                },
                modelContextWindow: 200000,
            },
        });

        h.emitNotification("turn/completed", {
            threadId: "thr-100",
            turn: { id: "turn-1", status: "completed", items: [], completedAt: 1700000004 },
        });

        // Verify reasoning completed preserves accumulated streamed text when completed payload arrays are empty.
        const completedReasoning = cb.events.find(
            (e) => e.type === "item.upsert" && e.item.kind === "reasoning" && !e.item.streaming,
        );
        expect(completedReasoning).toMatchObject({
            type: "item.upsert",
            item: {
                id: "r-1",
                kind: "reasoning",
                text: "Checking logs\n\nFound syntax error",
                streaming: false,
            },
        });

        // Verify command output delta + completion.
        expect(cb.events).toContainEqual({
            type: "item.delta",
            turnId: "turn-1",
            itemId: "cmd-1",
            field: "output",
            delta: "1 pass\n",
        });

        // Verify file change additions/deletions.
        const fileChange = cb.events.find(
            (e) => e.type === "item.upsert" && e.item.kind === "file_change",
        );
        expect(fileChange).toMatchObject({
            type: "item.upsert",
            item: {
                path: "src/index.ts",
                operation: "edit",
                additions: 2,
                deletions: 1,
                status: "completed",
            },
        });

        // Verify todo list & plan delta.
        const todoUpsert = cb.events.find(
            (e) => e.type === "item.upsert" && e.item.kind === "todo_list",
        );
        expect(todoUpsert).toMatchObject({
            type: "item.upsert",
            item: {
                kind: "todo_list",
                items: [
                    { text: "Inspect failure", status: "completed" },
                    { text: "Patch code", status: "in_progress" },
                ],
            },
        });
        expect(cb.events).toContainEqual({
            type: "item.delta",
            turnId: "turn-1",
            itemId: "plan-item-1",
            field: "markdown",
            delta: "# Proposed plan\n1. Fix bug",
        });

        // Verify usage & turn completion.
        expect(cb.events).toContainEqual({
            type: "session.usage",
            usage: {
                inputTokens: 1200,
                outputTokens: 450,
                cacheReadTokens: 300,
                cacheWriteTokens: 50,
                contextTokens: 1650,
                contextWindowTokens: 200_000,
            },
        });
        expect(cb.events.find((e) => e.type === "turn.completed")).toMatchObject({
            type: "turn.completed",
            turnId: "turn-1",
            status: "completed",
        });

        await handle.close();
        expect(h.closeCalls.length).toBe(1);
    });

    test("a thread starts with the auto-compact limit from Settings", async () => {
        const rpcFactory = createFakeRpcFactory((method) =>
            method === "thread/start" ? { thread: { id: "thr-1" } } : {},
        );
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        await driver.start(makeStartCtx({ autoCompactTokens: 150_000 }), makeCallbacks().callbacks);
        expect(requestParams(rpcFactory.getHarness(), "thread/start")).toMatchObject({
            config: { model_auto_compact_token_limit: 150_000 },
        });
    });

    test("a start may be given more time than the driver's own limit", async () => {
        const rpcFactory = createFakeRpcFactory((method) =>
            method === "thread/start" ? { thread: { id: "thr-1" } } : {},
        );
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        await driver.start(
            { ...makeStartCtx(), startTimeoutMs: 60_000 },
            makeCallbacks().callbacks,
        );
        const limits = rpcFactory.getHarness().requests.map((r) => [r.method, r.opts?.timeoutMs]);
        expect(limits).toContainEqual(["initialize", 60_000]);
        expect(limits).toContainEqual(["thread/start", 60_000]);
    });

    test("handles all 4 interactive server requests with schema-validated encoders plus serverRequest/resolved", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-200" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // 1. Command execution approval (allow_session -> acceptForSession)
        h.sendServerRequest(10, "item/commandExecution/requestApproval", {
            threadId: "thr-200",
            turnId: "turn-1",
            itemId: "cmd-1",
            startedAtMs: 1700000000000,
            command: "rm -rf build",
            reason: "Clean build directory",
        });
        const cmdReqId = lastOpenedRequest(cb.events).requestId;
        expect(cmdReqId).not.toBe("10");
        await handle.respondRequest({ requestId: cmdReqId, decision: "allow_session" });

        // 2. File change approval (deny -> decline)
        h.sendServerRequest(11, "item/fileChange/requestApproval", {
            threadId: "thr-200",
            turnId: "turn-1",
            itemId: "fc-1",
            startedAtMs: 1700000000100,
            grantRoot: "/repo/outside",
            reason: "Write outside workspace",
        });
        const fcRequest = lastOpenedRequest(cb.events);
        // It covers the folder for the rest of the session, so no notification gets buttons for it.
        expect(fcRequest).toMatchObject({ requestKind: "permission" });
        const fcReqId = fcRequest.requestId;
        await handle.respondRequest({ requestId: fcReqId, decision: "deny" });

        // 3. Permissions grant approval (allow_once -> { permissions, scope: "turn" })
        const requestedPerms = {
            fileSystem: { read: ["/etc/hosts"], write: ["/tmp/out"] },
            network: { enabled: true },
        };
        h.sendServerRequest(12, "item/permissions/requestApproval", {
            threadId: "thr-200",
            turnId: "turn-1",
            itemId: "perm-1",
            startedAtMs: 1700000000200,
            cwd: "/repo/project",
            permissions: requestedPerms,
            reason: "Needs network access",
        });
        const permReqId = lastOpenedRequest(cb.events).requestId;
        await handle.respondRequest({ requestId: permReqId, decision: "allow_once" });

        // 4. User input request ({ answers: { [qId]: { answers: [...] } } })
        h.sendServerRequest("req-ui-1", "item/tool/requestUserInput", {
            threadId: "thr-200",
            turnId: "turn-1",
            itemId: "ui-1",
            isBlocking: true,
            questions: [
                {
                    id: "target_env",
                    header: "Environment",
                    question: "Which target?",
                    options: [
                        { label: "Staging", description: "Staging env" },
                        { label: "Prod", description: "Production env" },
                    ],
                },
            ],
        });
        const uiReqId = lastOpenedRequest(cb.events).requestId;
        await handle.respondRequest({
            requestId: uiReqId,
            answers: { target_env: "Staging" },
        });

        // 5. Server-resolved request via serverRequest/resolved notification
        h.sendServerRequest(14, "item/commandExecution/requestApproval", {
            threadId: "thr-200",
            turnId: "turn-1",
            itemId: "cmd-2",
            startedAtMs: 1700000000500,
            command: "echo hi",
        });
        const resolvedReqId = lastOpenedRequest(cb.events).requestId;
        const resolvedNotif = { threadId: "thr-200", requestId: 14 };
        assertValidSchema(
            resolvedNotif,
            codexSchemasFixture.schemas["serverRequest/resolved"],
            "serverRequest/resolved",
        );
        h.emitNotification("serverRequest/resolved", resolvedNotif);
        await expectRejects(
            handle.respondRequest({ requestId: resolvedReqId, decision: "allow_once" }),
            `Pending Codex request not found: ${resolvedReqId}`,
        );

        // 6. Unsupported server request gets JSON-RPC -32601 error
        h.sendServerRequest(15, "item/tool/call", { threadId: "thr-200", callId: "c1" });

        // Validate every reply against authoritative Codex schemas.
        expect(h.serverRequestReplies[0]).toEqual({
            id: 10,
            kind: "result",
            result: { decision: "acceptForSession" },
        });
        assertValidSchema(
            (h.serverRequestReplies[0] as { result: unknown }).result,
            codexSchemasFixture.schemas["item/commandExecution/requestApproval"].response,
            "command reply",
        );

        expect(h.serverRequestReplies[1]).toEqual({
            id: 11,
            kind: "result",
            result: { decision: "decline" },
        });
        assertValidSchema(
            (h.serverRequestReplies[1] as { result: unknown }).result,
            codexSchemasFixture.schemas["item/fileChange/requestApproval"].response,
            "fileChange reply",
        );

        expect(h.serverRequestReplies[2]).toEqual({
            id: 12,
            kind: "result",
            result: { permissions: requestedPerms, scope: "turn" },
        });
        assertValidSchema(
            (h.serverRequestReplies[2] as { result: unknown }).result,
            codexSchemasFixture.schemas["item/permissions/requestApproval"].response,
            "permissions reply",
        );

        expect(h.serverRequestReplies[3]).toEqual({
            id: "req-ui-1",
            kind: "result",
            result: { answers: { target_env: { answers: ["Staging"] } } },
        });
        assertValidSchema(
            (h.serverRequestReplies[3] as { result: unknown }).result,
            codexSchemasFixture.schemas["item/tool/requestUserInput"].response,
            "userInput reply",
        );

        expect(h.serverRequestReplies[4]).toMatchObject({
            id: 15,
            kind: "error",
            code: -32601,
        });

        expect(cb.events).toContainEqual({
            type: "request.resolved",
            requestId: resolvedReqId,
        });

        await handle.close();
    });

    test("applies CODEX_HOME, approvalsReviewer, and launch policy identically on thread/resume (with auto-unarchive) and turn/start", async () => {
        let resumeAttempts = 0;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/resume") {
                resumeAttempts += 1;
                if (resumeAttempts === 1) {
                    throw new JsonRpcError(-32004, "Thread is archived", { archived: true });
                }
                return { thread: { id: "thr-archived-1" } };
            }
            if (method === "thread/unarchive") return {};
            if (method === "turn/start") {
                return { turn: { id: "turn-resumed", status: "inProgress", items: [] } };
            }
            throw new Error(`Unexpected RPC method: ${method}`);
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                resumeNativeSessionId: "thr-archived-1",
                accountHomeDir: "/Users/test/.codex-alt",
                agentOptions: {
                    type: "codex",
                    model: "gpt-6.2",
                    reasoningEffort: "medium",
                    sandbox: "read-only",
                    approvalPolicy: "untrusted",
                },
            }),
            cb.callbacks,
        );

        const h = rpcFactory.getHarness();
        expect(h.spawnOptions.env?.CODEX_HOME).toBe("/Users/test/.codex-alt");

        expect(rpcMethods(h)).toEqual([
            "initialize",
            "thread/resume",
            "thread/unarchive",
            "thread/resume",
        ]);
        assertValidSchema(
            h.requests[1]?.params,
            codexSchemasFixture.schemas["thread/resume"],
            "thread/resume",
        );
        assertValidSchema(
            h.requests[2]?.params,
            codexSchemasFixture.schemas["thread/unarchive"],
            "thread/unarchive",
        );
        expect(h.requests[1]?.params).toEqual({
            threadId: "thr-archived-1",
            cwd: "/repo/project",
            excludeTurns: true,
            model: "gpt-6.2",
            sandbox: "read-only",
            approvalPolicy: "untrusted",
            approvalsReviewer: "user",
            developerInstructions: "Follow Taskflow instructions.",
            config: {
                "shell_environment_policy.set.TASKFLOW_API_TOKEN": "scoped-sdk-agent-token",
                "mcp_servers.taskflow.url": "http://127.0.0.1:4123/api/mcp",
                "mcp_servers.taskflow.http_headers": { Authorization: "Bearer mcp-test" },
                "mcp_servers.taskflow.tool_timeout_sec": 360,
            },
        });

        await handle.sendPrompt("Continue");
        assertValidSchema(
            requestParams(h, "turn/start"),
            codexSchemasFixture.schemas["turn/start"],
            "resumed turn/start",
        );
        expect(requestParams(h, "turn/start")).toEqual({
            threadId: "thr-archived-1",
            input: [{ type: "text", text: "Continue" }],
            model: "gpt-6.2",
            effort: "medium",
            approvalPolicy: "untrusted",
            approvalsReviewer: "user",
            sandboxPolicy: { type: "readOnly" },
        });

        await handle.close();
    });

    test("dangerouslyBypassApprovalsAndSandbox omits approvalsReviewer and applies danger-full-access/never across lifecycle", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-yolo" } };
            if (method === "turn/start")
                return { turn: { id: "turn-yolo", status: "inProgress", items: [] } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                agentOptions: {
                    type: "codex",
                    sandbox: "workspace-write",
                    approvalPolicy: "on-request",
                    dangerouslyBypassApprovalsAndSandbox: true,
                },
            }),
            cb.callbacks,
        );

        await handle.sendPrompt("Run freely");
        const h = rpcFactory.getHarness();

        expect(h.requests[1]?.params).toEqual({
            cwd: "/repo/project",
            sandbox: "danger-full-access",
            approvalPolicy: "never",
            developerInstructions: "Follow Taskflow instructions.",
            config: {
                "shell_environment_policy.set.TASKFLOW_API_TOKEN": "scoped-sdk-agent-token",
                "mcp_servers.taskflow.url": "http://127.0.0.1:4123/api/mcp",
                "mcp_servers.taskflow.http_headers": { Authorization: "Bearer mcp-test" },
                "mcp_servers.taskflow.tool_timeout_sec": 360,
            },
        });
        expect(requestParams(h, "turn/start")).toEqual({
            threadId: "thr-yolo",
            input: [{ type: "text", text: "Run freely" }],
            approvalPolicy: "never",
            sandboxPolicy: { type: "dangerFullAccess" },
        });
        assertValidSchema(
            h.requests[1]?.params,
            codexSchemasFixture.schemas["thread/start"],
            "yolo thread/start",
        );
        assertValidSchema(
            requestParams(h, "turn/start"),
            codexSchemasFixture.schemas["turn/start"],
            "yolo turn/start",
        );

        await handle.close();
    });

    test("setConfig updates reach next turn/start, emit session.config, and reject invalid patches atomically", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-cfg" } };
            if (method === "turn/start")
                return { turn: { id: "turn-cfg", status: "inProgress", items: [] } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Invalid patch must reject atomically without mutating model.
        await expectRejects(
            handle.setConfig?.({ model: "gpt-6.2-sol", sandbox: "bogus-sandbox" }) ??
                Promise.resolve(),
            "Unsupported Codex sandbox mode",
        );

        // Valid live update changes model, effort, approvalPolicy, and sandbox.
        await handle.setConfig?.({
            model: "gpt-6.2-sol",
            effort: "xhigh",
            approvalPolicy: "never",
            sandbox: "read-only",
        });

        expect(cb.events[cb.events.length - 1]).toEqual({
            type: "session.config",
            config: {
                model: "gpt-6.2-sol",
                effort: "xhigh",
                approvalPolicy: "never",
                sandbox: "read-only",
            },
        });

        await handle.sendPrompt("Next turn");
        const turnReq = h.requests[h.requests.length - 1];
        assertValidSchema(
            turnReq?.params,
            codexSchemasFixture.schemas["turn/start"],
            "updated turn/start",
        );
        expect(turnReq?.params).toEqual({
            threadId: "thr-cfg",
            input: [{ type: "text", text: "Next turn" }],
            model: "gpt-6.2-sol",
            effort: "xhigh",
            approvalPolicy: "never",
            sandboxPolicy: { type: "readOnly" },
        });

        // Finish turn, then reset model & effort back to thread defaults and switch back to interactive approval policy.
        h.emitNotification("turn/completed", {
            threadId: "thr-cfg",
            turn: { id: "turn-cfg", status: "completed", items: [] },
        });

        await handle.setConfig?.({
            model: "",
            effort: "",
            approvalPolicy: "on-request",
        });
        expect(cb.events[cb.events.length - 1]).toEqual({
            type: "session.config",
            config: {
                model: "gpt-6.2",
                effort: "high",
                approvalPolicy: "on-request",
                sandbox: "read-only",
            },
        });

        await handle.sendPrompt("Third turn");
        const turnReq2 = h.requests[h.requests.length - 1];
        assertValidSchema(
            turnReq2?.params,
            codexSchemasFixture.schemas["turn/start"],
            "restored default turn/start",
        );
        expect(turnReq2?.params).toEqual({
            threadId: "thr-cfg",
            input: [{ type: "text", text: "Third turn" }],
            model: "gpt-6.2",
            effort: "high",
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            sandboxPolicy: { type: "readOnly" },
        });

        await handle.close();
    });

    test("a send is settled only once turn/start is answered", async () => {
        const reply = deferred();
        const rpcFactory = createFakeRpcFactory(async (method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-slow" } };
            if (method === "turn/start") {
                await reply.promise;
                return { turn: { id: "turn-slow", status: "inProgress", items: [] } };
            }
            throw new Error(`Unexpected method: ${method}`);
        });
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        const handle = await driver.start(makeStartCtx(), makeCallbacks().callbacks);
        let settled = false;
        const send = handle.sendPrompt("Slow").then(() => (settled = true));
        await Bun.sleep(5);
        expect(rpcFactory.getHarness().requests.at(-1)?.method).toBe("turn/start");
        expect(settled).toBe(false);
        reply.resolve();
        await send;
        expect(settled).toBe(true);
        await handle.close();
    });

    test("supports graceful turn/interrupt with 10s timeout, force: true cleanup, and unexpected exit handling", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-int" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-int-1", status: "inProgress", items: [] } };
            }
            if (method === "turn/interrupt") return {};
            throw new Error(`Unexpected method: ${method}`);
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Long task");
        await handle.interrupt();

        const interruptCall = h.requests.find((r) => r.method === "turn/interrupt");
        expect(interruptCall).toBeDefined();
        assertValidSchema(
            interruptCall?.params,
            codexSchemasFixture.schemas["turn/interrupt"],
            "turn/interrupt",
        );
        expect(interruptCall?.params).toEqual({
            threadId: "thr-int",
            turnId: "turn-int-1",
        });
        expect(interruptCall?.opts?.timeoutMs).toBe(10_000);

        // Now force interrupt kills the process via rpc.close({ force: true }) and settles turn as interrupted.
        await handle.interrupt({ force: true });
        expect(h.closeCalls).toEqual([{ force: true }]);
        expect(cb.getProcessExitCount()).toBe(1);
        expect(cb.exits).toEqual([{ exitCode: 0, error: undefined }]);
        expect(cb.events.find((e) => e.type === "turn.completed")).toMatchObject({
            type: "turn.completed",
            turnId: "turn-int-1",
            status: "interrupted",
        });
    });

    test("propagates unexpected process crash via onProcessExit, settles open turn as failed, and invokes onExit", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-crash" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-crash", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Trigger crash");
        h.triggerProcessExit(139);
        h.triggerExit({
            exitCode: 139,
            stderrTail: "segfault",
            error: "exited with code 139\nsegfault",
        });

        expect(cb.getProcessExitCount()).toBe(1);
        expect(cb.exits).toEqual([{ exitCode: 139, error: "exited with code 139\nsegfault" }]);
        expect(cb.events.find((e) => e.type === "turn.completed")).toMatchObject({
            type: "turn.completed",
            turnId: "turn-crash",
            status: "failed",
            error: "exited with code 139\nsegfault",
        });
    });

    test("shows concrete permission grant scope independently of reason and restricts undisplayable scopes to deny", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-perm" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Displayable permission profile with reason + paths + network
        h.sendServerRequest(100, "item/permissions/requestApproval", {
            threadId: "thr-perm",
            turnId: "turn-1",
            itemId: "p-1",
            startedAtMs: 1700000000000,
            cwd: "/repo/project",
            reason: "Fetch package metadata",
            permissions: {
                fileSystem: {
                    read: ["/etc/hosts"],
                    write: ["/tmp/cache"],
                    entries: [
                        {
                            access: "write",
                            path: { type: "special", value: { kind: "tmpdir" } },
                        },
                    ],
                },
                network: { enabled: true },
            },
        });

        const opened1 = lastOpenedRequest(cb.events);
        expect(opened1.kind).toBe("approval");
        if (opened1.kind === "approval") {
            expect(opened1.options).toEqual(["allow_once", "allow_session", "deny"]);
            expect(opened1.filePath).toBeUndefined();
            expect(opened1.detail).toContain("Fetch package metadata");
            expect(opened1.detail).toContain("Read: /etc/hosts");
            expect(opened1.detail).toContain("Write: /tmp/cache");
            expect(opened1.detail).toContain("Filesystem write: special:tmpdir");
            expect(opened1.detail).toContain("Network: enabled");
        }

        // Undisplayable / unknown permission scope must restrict options to ["deny"]
        h.sendServerRequest(101, "item/permissions/requestApproval", {
            threadId: "thr-perm",
            turnId: "turn-1",
            itemId: "p-2",
            startedAtMs: 1700000000100,
            cwd: "/repo/project",
            reason: "Opaque capability",
            permissions: {
                unknownFutureCapability: { allowAll: true },
            },
        });

        const opened2 = lastOpenedRequest(cb.events);
        expect(opened2.kind).toBe("approval");
        if (opened2.kind === "approval") {
            expect(opened2.options).toEqual(["deny"]);
        }
        await expectRejects(
            handle.respondRequest({ requestId: opened2.requestId, decision: "allow_once" }),
            'Invalid decision "allow_once"',
        );
        await handle.respondRequest({ requestId: opened2.requestId, decision: "deny" });

        await handle.close();
    });

    test("preserves streamed assistant text, command output, reasoning, and plan markdown when closing mid-turn", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-stream" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-s1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Stream and close");
        h.emitNotification("item/agentMessage/delta", {
            threadId: "thr-stream",
            turnId: "turn-s1",
            itemId: "a-1",
            delta: "Partial ",
        });
        h.emitNotification("item/agentMessage/delta", {
            threadId: "thr-stream",
            turnId: "turn-s1",
            itemId: "a-1",
            delta: "reply",
        });
        h.emitNotification("item/started", {
            threadId: "thr-stream",
            turnId: "turn-s1",
            startedAtMs: 1700000000000,
            item: {
                type: "commandExecution",
                id: "c-1",
                command: "echo hi",
                cwd: "/repo/project",
                commandActions: [],
                status: "inProgress",
            },
        });
        h.emitNotification("item/commandExecution/outputDelta", {
            threadId: "thr-stream",
            turnId: "turn-s1",
            itemId: "c-1",
            delta: "line 1\nline 2\n",
        });

        await handle.close();

        const settledAssistant = [...cb.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "a-1");
        expect(settledAssistant).toMatchObject({
            type: "item.upsert",
            item: {
                id: "a-1",
                kind: "assistant_message",
                text: "Partial reply",
                streaming: false,
            },
        });

        const settledCmd = [...cb.events]
            .reverse()
            .find((e) => e.type === "item.upsert" && e.item.id === "c-1");
        expect(settledCmd).toMatchObject({
            type: "item.upsert",
            item: {
                id: "c-1",
                kind: "command_execution",
                output: "line 1\nline 2\n",
                status: "failed",
            },
        });
    });

    test("preserves thread configured sandbox_workspace_write restrictions across turns and sandbox switches", async () => {
        const configuredPolicy = {
            type: "workspaceWrite",
            writableRoots: ["/repo/project", "/shared/cache"],
            networkAccess: true,
            excludeSlashTmp: true,
            excludeTmpdirEnvVar: true,
        };
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") {
                return {
                    thread: { id: "thr-sbx" },
                    model: "gpt-6.2",
                    sandbox: configuredPolicy,
                };
            }
            if (method === "turn/start") {
                return { turn: { id: `turn-${Math.random()}`, status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Turn 1");
        const turn1Params = requestParams(h, "turn/start", 0) as Record<string, unknown>;
        assertValidSchema(
            turn1Params,
            codexSchemasFixture.schemas["turn/start"],
            "preserved sandbox",
        );
        expect(turn1Params.sandboxPolicy).toEqual(configuredPolicy);

        // Complete turn 1, switch to read-only, then back to workspace-write.
        const turn1Id = (cb.events.find((e) => e.type === "turn.started") as { turnId: string })
            .turnId;
        h.emitNotification("turn/completed", {
            threadId: "thr-sbx",
            turn: { id: turn1Id, status: "completed", items: [] },
        });

        await handle.setConfig?.({ sandbox: "read-only" });
        await handle.sendPrompt("Turn 2");
        const turn2Params = requestParams(h, "turn/start", 1) as Record<string, unknown>;
        expect(turn2Params.sandboxPolicy).toEqual({ type: "readOnly" });

        const turn2Id = (
            [...cb.events].reverse().find((e) => e.type === "turn.started") as { turnId: string }
        ).turnId;
        h.emitNotification("turn/completed", {
            threadId: "thr-sbx",
            turn: { id: turn2Id, status: "completed", items: [] },
        });

        await handle.setConfig?.({ sandbox: "workspace-write" });
        await handle.sendPrompt("Turn 3");
        const turn3Params = requestParams(h, "turn/start", 2) as Record<string, unknown>;
        expect(turn3Params.sandboxPolicy).toEqual(configuredPolicy);

        await handle.close();
    });

    test("rejects clearing effort after explicit turn override when thread default effort is unknown", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") {
                return { thread: { id: "thr-no-eff" }, model: "gpt-6.2", reasoningEffort: null };
            }
            if (method === "turn/start") {
                return { turn: { id: "turn-e1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                agentOptions: {
                    type: "codex",
                    sandbox: "workspace-write",
                    approvalPolicy: "on-request",
                },
            }),
            cb.callbacks,
        );
        const h = rpcFactory.getHarness();

        await handle.setConfig?.({ effort: "xhigh" });
        await handle.sendPrompt("Run with xhigh");
        h.emitNotification("turn/completed", {
            threadId: "thr-no-eff",
            turn: { id: "turn-e1", status: "completed", items: [] },
        });

        await expectRejects(
            handle.setConfig?.({ effort: "" }) ?? Promise.resolve(),
            "Cannot reset Codex reasoningEffort to default",
        );

        await handle.close();
    });

    test("drains queued prompts after a queued turn/start error and preserves cumulative session token totals", async () => {
        let turnStartCount = 0;
        const rpcFactory = createFakeRpcFactory((method, params) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-q" } };
            if (method === "turn/start") {
                turnStartCount += 1;
                if (turnStartCount === 2) {
                    throw new Error("Transient prompt rejection");
                }
                const text = (params as { input: Array<{ text: string }> }).input[0]?.text ?? "";
                return {
                    turn: { id: `turn-${turnStartCount}-${text}`, status: "inProgress", items: [] },
                };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("first");
        await handle.sendPrompt("second-fails");
        await handle.sendPrompt("third-succeeds");

        // Report cumulative total (200) vs per-turn last (30) before completing turn 1.
        h.emitNotification("thread/tokenUsage/updated", {
            threadId: "thr-q",
            turnId: "turn-1-first",
            tokenUsage: {
                total: {
                    inputTokens: 200,
                    cachedInputTokens: 50,
                    outputTokens: 80,
                    reasoningOutputTokens: 10,
                    totalTokens: 280,
                },
                last: {
                    inputTokens: 30,
                    cachedInputTokens: 5,
                    outputTokens: 12,
                    reasoningOutputTokens: 2,
                    totalTokens: 42,
                },
                modelContextWindow: 200000,
            },
        });

        h.emitNotification("turn/completed", {
            threadId: "thr-q",
            turn: { id: "turn-1-first", status: "completed", items: [] },
        });

        await Bun.sleep(20);

        // Verify session.usage was re-emitted AFTER turn.completed with cumulative totals (200), not last (30).
        const turn1CompletedIdx = cb.events.findIndex(
            (e) => e.type === "turn.completed" && e.turnId === "turn-1-first",
        );
        expect(turn1CompletedIdx).toBeGreaterThanOrEqual(0);
        expect(cb.events[turn1CompletedIdx]).toMatchObject({
            type: "turn.completed",
            usage: { inputTokens: 30, outputTokens: 12, cacheReadTokens: 5 },
        });
        expect(cb.events[turn1CompletedIdx + 1]).toEqual({
            type: "session.usage",
            usage: {
                inputTokens: 200,
                outputTokens: 80,
                cacheReadTokens: 50,
                contextTokens: 42,
                contextWindowTokens: 200_000,
            },
        });

        // Verify prompt 2 failed with an error item AND prompt 3 was drained automatically!
        const turnStartTexts = h.requests
            .filter((r) => r.method === "turn/start")
            .map((r) => (r.params as { input: Array<{ text: string }> }).input[0]?.text);
        expect(turnStartTexts).toEqual(["first", "second-fails", "third-succeeds"]);
        expect(
            cb.events.some(
                (e) =>
                    e.type === "item.upsert" &&
                    e.item.kind === "error" &&
                    e.item.message.includes("Transient prompt rejection"),
            ),
        ).toBe(true);

        await handle.close();
    });

    test("catches broken-pipe rejections when rejecting unsupported server requests", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-pipe" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        let unhandled: unknown = null;
        const onUnhandled = (reason: unknown) => {
            unhandled = reason;
        };
        process.on("unhandledRejection", onUnhandled);
        try {
            const cb = makeCallbacks();
            const handle = await driver.start(makeStartCtx(), cb.callbacks);
            const h = rpcFactory.getHarness();

            const brokenResponder: JsonRpcServerRequestResponder = {
                settled: false,
                respond: () => Promise.reject(new Error("EPIPE")),
                reject: () => Promise.reject(new Error("EPIPE")),
            };
            void h.spawnOptions.onServerRequest?.(
                { id: 999, method: "item/tool/call", params: { threadId: "thr-pipe" } },
                brokenResponder,
            );
            await Bun.sleep(20);
            expect(unhandled).toBeNull();
            await handle.close();
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    });

    test("displays full command approval scope (cwd, networkApprovalContext, additionalPermissions) and restricts undisplayable scopes to deny", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-cmd-scope" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // 1) Command with cwd + reason + additionalPermissions + networkApprovalContext
        h.sendServerRequest(201, "item/commandExecution/requestApproval", {
            threadId: "thr-cmd-scope",
            turnId: "turn-1",
            itemId: "cmd-scope-1",
            startedAtMs: 1700000000000,
            command: "curl https://api.example.com",
            cwd: "/repo/project/sub",
            reason: "Check remote health",
            networkApprovalContext: { host: "api.example.com", protocol: "https" },
            additionalPermissions: {
                fileSystem: { write: ["/tmp/health.log"] },
                network: { enabled: true },
            },
        });
        const req201 = lastOpenedRequest(cb.events);
        expect(req201.kind).toBe("approval");
        if (req201.kind === "approval") {
            expect(req201.options).toEqual(["allow_once", "allow_session", "deny"]);
            expect(req201.detail).toContain("Check remote health");
            expect(req201.detail).toContain("Working directory: /repo/project/sub");
            expect(req201.detail).toContain("Network access: https://api.example.com");
            expect(req201.detail).toContain("Write: /tmp/health.log");
            expect(req201.detail).toContain("Network: enabled");
        }

        // 2) Managed-network approval with omitted command and non-empty reason still shows host
        h.sendServerRequest(202, "item/commandExecution/requestApproval", {
            threadId: "thr-cmd-scope",
            turnId: "turn-1",
            itemId: "cmd-scope-2",
            startedAtMs: 1700000000100,
            reason: "Download registry index",
            networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" },
        });
        const req202 = lastOpenedRequest(cb.events);
        expect(req202.kind).toBe("approval");
        if (req202.kind === "approval") {
            expect(req202.options).toEqual(["allow_once", "allow_session", "deny"]);
            expect(req202.detail).toContain("Download registry index");
            expect(req202.detail).toContain("Network access: https://registry.npmjs.org");
        }

        // 3) Command approval with unrenderable additionalPermissions restricts options to deny
        h.sendServerRequest(203, "item/commandExecution/requestApproval", {
            threadId: "thr-cmd-scope",
            turnId: "turn-1",
            itemId: "cmd-scope-3",
            startedAtMs: 1700000000200,
            command: "echo test",
            additionalPermissions: { unknownCapability: true },
        });
        const req203 = lastOpenedRequest(cb.events);
        expect(req203.kind).toBe("approval");
        if (req203.kind === "approval") {
            expect(req203.options).toEqual(["deny"]);
        }
        await expectRejects(
            handle.respondRequest({ requestId: req203.requestId, decision: "allow_once" }),
            'Invalid decision "allow_once"',
        );

        await handle.close();
    });

    test("preserves isSecret on user_input questions and omits secret answers from request.resolved events", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-sec" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        h.sendServerRequest("ui-secret", "item/tool/requestUserInput", {
            threadId: "thr-sec",
            turnId: "turn-1",
            itemId: "ui-1",
            isBlocking: true,
            questions: [
                {
                    id: "api_key",
                    header: "Credentials",
                    question: "Enter API key",
                    isSecret: true,
                    options: null,
                },
                {
                    id: "region",
                    header: "Region",
                    question: "Pick region",
                    isSecret: false,
                    options: [{ label: "us-east-1", description: "Virginia" }],
                },
            ],
        });

        const opened = lastOpenedRequest(cb.events);
        expect(opened.kind).toBe("user_input");
        if (opened.kind === "user_input") {
            expect(opened.questions[0]?.isSecret).toBe(true);
            expect(opened.questions[1]?.isSecret).toBeUndefined();
        }

        await handle.respondRequest({
            requestId: opened.requestId,
            answers: { api_key: "sk-super-secret", region: "us-east-1" },
        });

        // Codex receives the full answer including secret.
        expect(h.serverRequestReplies[0]).toEqual({
            id: "ui-secret",
            kind: "result",
            result: {
                answers: {
                    api_key: { answers: ["sk-super-secret"] },
                    region: { answers: ["us-east-1"] },
                },
            },
        });

        // Taskflow event omits the secret answer completely while keeping non-secret answers.
        const resolved = cb.events.find(
            (e) => e.type === "request.resolved" && e.requestId === opened.requestId,
        );
        expect(resolved).toEqual({
            type: "request.resolved",
            requestId: opened.requestId,
            answers: { region: "us-east-1" },
        });
        expect(JSON.stringify(resolved)).not.toContain("sk-super-secret");

        await handle.close();
    });

    test("recovers unused Codex sessions (resumeHasPriorTurns === false) via thread/start when rollout is missing, but fails if prior turns existed", async () => {
        const makeDriver = () => {
            const rpcFactory = createFakeRpcFactory((method) => {
                if (method === "initialize") return {};
                if (method === "thread/resume") {
                    throw new JsonRpcError(-32004, "no rollout found for thread thr-unused");
                }
                if (method === "thread/start") {
                    return { thread: { id: "thr-recovered-fresh" }, model: "gpt-6.2" };
                }
                throw new Error(`Unexpected method: ${method}`);
            });
            const driver = new CodexAppServerDriver({
                createRpcClient: rpcFactory.createRpcClient,
                resolveExecutable: () => "/usr/local/bin/codex",
                buildPath: () => "/usr/local/bin",
            });
            return { driver, rpcFactory };
        };

        // Case 1: Confirmed unused session recovers cleanly via thread/start and publishes new native ID.
        const unused = makeDriver();
        const cb1 = makeCallbacks();
        const handle1 = await unused.driver.start(
            makeStartCtx({
                resumeNativeSessionId: "thr-unused",
                resumeHasPriorTurns: false,
            }),
            cb1.callbacks,
        );
        expect(rpcMethods(unused.rpcFactory.getHarness())).toEqual([
            "initialize",
            "thread/resume",
            "thread/start",
        ]);
        expect(cb1.nativeSessionIds).toEqual(["thr-recovered-fresh"]);
        await handle1.close();

        // Case 2: Session with prior turns must NOT silently start a blank thread.
        const used = makeDriver();
        const cb2 = makeCallbacks();
        await expectRejects(
            used.driver.start(
                makeStartCtx({
                    resumeNativeSessionId: "thr-used",
                    resumeHasPriorTurns: true,
                }),
                cb2.callbacks,
            ),
            "no rollout found",
        );
    });

    test("blocks resetting effort while a turn/start carrying an explicit effort override is still in flight", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") {
                return {
                    thread: { id: "thr-inflight-eff" },
                    model: "gpt-6.2",
                    reasoningEffort: null,
                };
            }
            if (method === "turn/start") {
                return new Promise((resolve) => {
                    resolveTurnStart = resolve;
                });
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                agentOptions: {
                    type: "codex",
                    sandbox: "workspace-write",
                    approvalPolicy: "on-request",
                },
            }),
            cb.callbacks,
        );

        await handle.setConfig?.({ effort: "xhigh" });
        const promptPromise = handle.sendPrompt("In-flight turn");

        // While turn/start is still awaiting its reply, resetting effort must reject.
        await expectRejects(
            handle.setConfig?.({ effort: "" }) ?? Promise.resolve(),
            "Cannot reset Codex reasoningEffort to default",
        );

        resolveTurnStart({ turn: { id: "turn-inflight-1", status: "inProgress", items: [] } });
        await promptPromise;
        await handle.close();
    });

    test("honors interrupt() while turn/start is in flight and times out cleanly if turn never starts", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-int-start" } };
            if (method === "turn/start") {
                return new Promise((resolve) => {
                    resolveTurnStart = resolve;
                });
            }
            if (method === "turn/interrupt") return {};
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
            interruptTimeoutMs: 80,
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // 1) Interrupt arrives before turn/start resolves -> forwards turn/interrupt once turnId arrives.
        const send1 = handle.sendPrompt("Slow start");
        const int1 = handle.interrupt();
        await Bun.sleep(15);
        resolveTurnStart({ turn: { id: "turn-slow-1", status: "inProgress", items: [] } });
        await Promise.all([send1, int1]);

        expect(h.requests.find((r) => r.method === "turn/interrupt")?.params).toEqual({
            threadId: "thr-int-start",
            turnId: "turn-slow-1",
        });

        // Finish turn 1, then test timeout when turn/start hangs past interruptTimeoutMs.
        h.emitNotification("turn/completed", {
            threadId: "thr-int-start",
            turn: { id: "turn-slow-1", status: "interrupted", items: [] },
        });

        const send2 = handle.sendPrompt("Stalled start");
        await expectRejects(
            handle.interrupt(),
            "Codex interrupt timed out after 80ms while turn was starting",
        );

        resolveTurnStart({ turn: { id: "turn-slow-2", status: "inProgress", items: [] } });
        await send2;
        await handle.close();
    });

    test("links file-change approvals to patch item paths and restricts unscoped approvals to deny", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-fc" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // 1) Patch item started -> fileChange approval with no reason or grantRoot shows affected files
        h.emitNotification("item/started", {
            threadId: "thr-fc",
            turnId: "turn-1",
            startedAtMs: 1700000000000,
            item: {
                type: "fileChange",
                id: "fc-patch-1",
                status: "inProgress",
                changes: [
                    { path: "src/app.ts", kind: { type: "update", move_path: null }, diff: "+x" },
                    { path: "src/new.ts", kind: { type: "add" }, diff: "+y" },
                ],
            },
        });
        h.sendServerRequest(301, "item/fileChange/requestApproval", {
            threadId: "thr-fc",
            turnId: "turn-1",
            itemId: "fc-patch-1",
            startedAtMs: 1700000000050,
        });
        const fcWithScope = lastOpenedRequest(cb.events);
        expect(fcWithScope.kind).toBe("approval");
        if (fcWithScope.kind === "approval") {
            expect(fcWithScope.options).toEqual(["allow_once", "allow_session", "deny"]);
            expect(fcWithScope.requestKind).toBe("file_change");
            expect(fcWithScope.detail).toContain("- edit src/app.ts");
            expect(fcWithScope.detail).toContain("- create src/new.ts");
        }
        await handle.respondRequest({ requestId: fcWithScope.requestId, decision: "allow_once" });

        // 2) Approval referencing an unknown itemId with no grantRoot -> deny only
        h.sendServerRequest(302, "item/fileChange/requestApproval", {
            threadId: "thr-fc",
            turnId: "turn-1",
            itemId: "fc-missing-item",
            startedAtMs: 1700000000100,
        });
        const fcNoScope = lastOpenedRequest(cb.events);
        expect(fcNoScope.kind).toBe("approval");
        if (fcNoScope.kind === "approval") {
            expect(fcNoScope.options).toEqual(["deny"]);
        }
        await expectRejects(
            handle.respondRequest({ requestId: fcNoScope.requestId, decision: "allow_once" }),
            'Invalid decision "allow_once"',
        );
        await handle.respondRequest({ requestId: fcNoScope.requestId, decision: "deny" });

        await handle.close();
    });

    test("reads account sandbox_workspace_write config when switching from read-only to workspace-write", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") {
                return {
                    thread: { id: "thr-ro-switch" },
                    model: "gpt-6.2",
                    sandbox: { type: "readOnly", networkAccess: false },
                };
            }
            if (method === "config/read") {
                return {
                    config: {
                        sandbox_workspace_write: {
                            writable_roots: ["/repo/project", "/opt/tools"],
                            network_access: false,
                            exclude_slash_tmp: true,
                            exclude_tmpdir_env_var: true,
                        },
                    },
                };
            }
            if (method === "turn/start") {
                return { turn: { id: "turn-ww-1", status: "inProgress", items: [] } };
            }
            throw new Error(`Unexpected method: ${method}`);
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                agentOptions: {
                    type: "codex",
                    sandbox: "read-only",
                    approvalPolicy: "on-request",
                },
            }),
            cb.callbacks,
        );
        const h = rpcFactory.getHarness();

        await handle.setConfig?.({ sandbox: "workspace-write" });
        const configReadCall = h.requests.find((r) => r.method === "config/read");
        expect(configReadCall).toBeDefined();
        assertValidSchema(
            configReadCall?.params,
            codexSchemasFixture.schemas["config/read"],
            "config/read",
        );

        await handle.sendPrompt("Write with preserved exclusions");
        const turnStartCall = h.requests.find((r) => r.method === "turn/start");
        assertValidSchema(
            turnStartCall?.params,
            codexSchemasFixture.schemas["turn/start"],
            "switched workspaceWrite turn/start",
        );
        expect(turnStartCall).toBeDefined();
        expect(
            (turnStartCall?.params as Record<string, unknown> | undefined)?.sandboxPolicy,
        ).toEqual({
            type: "workspaceWrite",
            writableRoots: ["/repo/project", "/opt/tools"],
            networkAccess: false,
            excludeSlashTmp: true,
            excludeTmpdirEnvVar: true,
        });

        await handle.close();
    });

    test("generates unique approval request IDs across resumes and replaces stale inherited model/effort on resume", async () => {
        const startSession = async (resume: boolean) => {
            const rpcFactory = createFakeRpcFactory((method) => {
                if (method === "initialize") return {};
                if (method === "thread/start") {
                    return { thread: { id: "thr-uniq" }, model: "gpt-6.2", reasoningEffort: null };
                }
                if (method === "thread/resume") {
                    return {
                        thread: { id: "thr-uniq" },
                        model: "gpt-6.2-default",
                        reasoningEffort: null,
                        approvalPolicy: "on-request",
                        sandbox: { type: "workspaceWrite" },
                    };
                }
                return {};
            });
            const driver = new CodexAppServerDriver({
                createRpcClient: rpcFactory.createRpcClient,
                resolveExecutable: () => "/usr/local/bin/codex",
                buildPath: () => "/usr/local/bin",
            });
            const cb = makeCallbacks();
            const handle = await driver.start(
                makeStartCtx({
                    ...(resume ? { resumeNativeSessionId: "thr-uniq" } : {}),
                    agentOptions: {
                        type: "codex",
                        sandbox: "workspace-write",
                        approvalPolicy: "on-request",
                    },
                }),
                cb.callbacks,
            );
            const h = rpcFactory.getHarness();
            h.sendServerRequest(1, "item/commandExecution/requestApproval", {
                threadId: "thr-uniq",
                turnId: "turn-1",
                itemId: "c1",
                startedAtMs: 1700000000000,
                command: "echo hi",
            });
            return { handle, cb, reqId: lastOpenedRequest(cb.events).requestId };
        };

        const first = await startSession(false);
        const resumed = await startSession(true);

        // Same connection-local RPC ID `1` must produce distinct Taskflow request IDs.
        expect(resumed.reqId).not.toBe(first.reqId);
        // Stale requestId from before resume must be rejected on resumed handle.
        await expectRejects(
            resumed.handle.respondRequest({ requestId: first.reqId, decision: "allow_once" }),
            `Pending Codex request not found: ${first.reqId}`,
        );

        // Resumed session startup config must explicitly publish effective model and clear stale effort.
        const resumeConfigEvent = resumed.cb.events.find((e) => e.type === "session.config");
        expect(resumeConfigEvent).toEqual({
            type: "session.config",
            config: {
                model: "gpt-6.2-default",
                effort: "",
                approvalPolicy: "on-request",
                sandbox: "workspace-write",
            },
        });

        await first.handle.close();
        await resumed.handle.close();
    });

    test("serializes concurrent setConfig updates so sandbox config/read never overwrites an approvalPolicy change", async () => {
        let resolveConfigRead!: (value: unknown) => void;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") {
                return {
                    thread: { id: "thr-cfg-race" },
                    model: "gpt-6.2",
                    sandbox: { type: "readOnly" },
                };
            }
            if (method === "config/read") {
                return new Promise((resolve) => {
                    resolveConfigRead = resolve;
                });
            }
            if (method === "turn/start") {
                return { turn: { id: "turn-race-1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                agentOptions: {
                    type: "codex",
                    sandbox: "read-only",
                    approvalPolicy: "never",
                },
            }),
            cb.callbacks,
        );
        const h = rpcFactory.getHarness();

        const sandboxSwitch = handle.setConfig?.({ sandbox: "workspace-write" });
        const approvalSwitch = handle.setConfig?.({ approvalPolicy: "on-request" });
        await Bun.sleep(10);

        resolveConfigRead({
            config: {
                sandbox_workspace_write: {
                    exclude_slash_tmp: true,
                },
            },
        });
        await Promise.all([sandboxSwitch, approvalSwitch]);

        await handle.sendPrompt("Verify serialized config");
        const turnParams = h.requests.find((r) => r.method === "turn/start")?.params as
            Record<string, unknown> | undefined;
        expect(turnParams).toMatchObject({
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            sandboxPolicy: { type: "workspaceWrite", excludeSlashTmp: true },
        });

        await handle.close();
    });

    test("rejects a second concurrent respondRequest while the first approval write is still in flight", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-dup-resp" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        let releaseWrite!: () => void;
        let writtenPayload: unknown = null;
        let settled = false;
        const slowResponder: JsonRpcServerRequestResponder = {
            get settled() {
                return settled;
            },
            respond(result: unknown) {
                if (settled) return Promise.resolve();
                settled = true;
                writtenPayload = result;
                return new Promise<void>((resolve) => {
                    releaseWrite = resolve;
                });
            },
            reject: () => Promise.resolve(),
        };

        void h.spawnOptions.onServerRequest?.(
            {
                id: 55,
                method: "item/commandExecution/requestApproval",
                params: {
                    threadId: "thr-dup-resp",
                    turnId: "turn-1",
                    itemId: "cmd-dup",
                    startedAtMs: 1700000000000,
                    command: "ls -la",
                },
            },
            slowResponder,
        );

        const reqId = lastOpenedRequest(cb.events).requestId;
        const firstReply = handle.respondRequest({ requestId: reqId, decision: "allow_once" });
        // Second concurrent response must reject immediately instead of emitting a conflicting decision.
        await expectRejects(
            handle.respondRequest({ requestId: reqId, decision: "deny" }),
            `Pending Codex request not found: ${reqId}`,
        );

        releaseWrite();
        await firstReply;

        expect(writtenPayload).toEqual({ decision: "accept" });
        const resolvedEvents = cb.events.filter(
            (e) => e.type === "request.resolved" && e.requestId === reqId,
        );
        expect(resolvedEvents).toEqual([
            { type: "request.resolved", requestId: reqId, decision: "allow_once" },
        ]);

        await handle.close();
    });

    test("shows both source and destination for rename patch approvals and restricts incomplete renames to deny", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-rename" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // 1) Complete rename with both source and destination
        h.emitNotification("item/started", {
            threadId: "thr-rename",
            turnId: "turn-1",
            startedAtMs: 1700000000000,
            item: {
                type: "fileChange",
                id: "fc-ren-1",
                status: "inProgress",
                changes: [
                    {
                        path: "src/old.ts",
                        kind: { type: "update", move_path: "src/new.ts" },
                        diff: "",
                    },
                ],
            },
        });
        h.sendServerRequest(401, "item/fileChange/requestApproval", {
            threadId: "thr-rename",
            turnId: "turn-1",
            itemId: "fc-ren-1",
            startedAtMs: 1700000000050,
        });
        const renOk = lastOpenedRequest(cb.events);
        expect(renOk.kind).toBe("approval");
        if (renOk.kind === "approval") {
            expect(renOk.options).toEqual(["allow_once", "allow_session", "deny"]);
            expect(renOk.detail).toContain("- rename src/old.ts -> src/new.ts");
            expect(renOk.filePath).toBeUndefined();
        }

        // 2) Rename missing destination path (empty move_path) -> restrict to deny
        h.emitNotification("item/started", {
            threadId: "thr-rename",
            turnId: "turn-1",
            startedAtMs: 1700000000100,
            item: {
                type: "fileChange",
                id: "fc-ren-bad",
                status: "inProgress",
                changes: [
                    {
                        path: "src/old.ts",
                        kind: { type: "update", move_path: "   " },
                        diff: "",
                    },
                ],
            },
        });
        h.sendServerRequest(402, "item/fileChange/requestApproval", {
            threadId: "thr-rename",
            turnId: "turn-1",
            itemId: "fc-ren-bad",
            startedAtMs: 1700000000150,
        });
        const renBad = lastOpenedRequest(cb.events);
        expect(renBad.kind).toBe("approval");
        if (renBad.kind === "approval") {
            expect(renBad.options).toEqual(["deny"]);
        }

        await handle.close();
    });

    test("rechecks effort reset after config/read pause when a prompt sent during the pause applied an explicit effort override", async () => {
        let resolveConfigRead!: (value: unknown) => void;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") {
                return {
                    thread: { id: "thr-reset-race" },
                    model: "gpt-6.2",
                    reasoningEffort: null,
                    sandbox: { type: "readOnly" },
                };
            }
            if (method === "config/read") {
                return new Promise((resolve) => {
                    resolveConfigRead = resolve;
                });
            }
            if (method === "turn/start") {
                return { turn: { id: "turn-rr-1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({
                agentOptions: {
                    type: "codex",
                    sandbox: "read-only",
                    approvalPolicy: "on-request",
                },
            }),
            cb.callbacks,
        );

        // Set explicit effort before any turn runs.
        await handle.setConfig?.({ effort: "xhigh" });

        // Begin a combined reset + workspace-write switch that pauses at config/read.
        const resetAndSwitch =
            handle.setConfig?.({ effort: "", sandbox: "workspace-write" }) ?? Promise.resolve();
        const resetAssertion = expectRejects(
            resetAndSwitch,
            "Cannot reset Codex reasoningEffort to default",
        );
        await Bun.sleep(10);

        // While paused at config/read, a prompt runs using the still-active "xhigh" effort.
        await handle.sendPrompt("Applies xhigh during config/read");

        // Unblock config/read -> reset must now be rejected instead of desyncing from Codex!
        resolveConfigRead({ config: { sandbox_workspace_write: null } });
        await resetAssertion;

        await handle.close();
    });

    test("prevents overlapping turn/start calls when a fast turn completes before its turn/start RPC reply resolves", async () => {
        const turnResolvers: Array<(value: unknown) => void> = [];
        let activeStarts = 0;
        let maxConcurrentStarts = 0;

        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-overlap" } };
            if (method === "turn/start") {
                activeStarts += 1;
                maxConcurrentStarts = Math.max(maxConcurrentStarts, activeStarts);
                return new Promise((resolve) => {
                    turnResolvers.push((val) => {
                        activeStarts -= 1;
                        resolve(val);
                    });
                });
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Start prompt 1 and queue prompt 2 before turn 1's RPC reply resolves.
        const p1 = handle.sendPrompt("prompt-1");
        await handle.sendPrompt("prompt-2");

        // Fast turn 1 starts AND completes via notifications before turn/start #1 resolves.
        h.emitNotification("turn/started", {
            threadId: "thr-overlap",
            turn: { id: "turn-fast-1", status: "inProgress", items: [] },
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-overlap",
            turn: { id: "turn-fast-1", status: "completed", items: [] },
        });

        // Prompt 2 must NOT dispatch until turn/start #1 finishes.
        await Bun.sleep(10);
        expect(turnResolvers.length).toBe(1);

        // Now turn/start #1 resolves -> prompt 2 begins dispatching.
        turnResolvers[0]({ turn: { id: "turn-fast-1", status: "completed", items: [] } });
        await p1;
        await Bun.sleep(10);
        expect(turnResolvers.length).toBe(2);

        // While turn/start #2 is in flight, prompt 3 must queue instead of overlapping!
        await handle.sendPrompt("prompt-3");
        await Bun.sleep(10);
        expect(turnResolvers.length).toBe(2);
        expect(maxConcurrentStarts).toBe(1);

        // Finish turn 2 -> prompt 3 dispatches cleanly.
        turnResolvers[1]({ turn: { id: "turn-fast-2", status: "inProgress", items: [] } });
        await Bun.sleep(10);
        h.emitNotification("turn/completed", {
            threadId: "thr-overlap",
            turn: { id: "turn-fast-2", status: "completed", items: [] },
        });
        await Bun.sleep(10);
        expect(turnResolvers.length).toBe(3);
        turnResolvers[2]({ turn: { id: "turn-fast-3", status: "inProgress", items: [] } });
        expect(maxConcurrentStarts).toBe(1);

        await handle.close();
    });

    test("settles still-streaming replies and running commands when turn/completed arrives without item/completed", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-settle" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-settle-1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Interrupt mid-stream");
        h.emitNotification("item/agentMessage/delta", {
            threadId: "thr-settle",
            turnId: "turn-settle-1",
            itemId: "partial-msg",
            delta: "Halfway through...",
        });
        h.emitNotification("item/started", {
            threadId: "thr-settle",
            turnId: "turn-settle-1",
            startedAtMs: 1700000000000,
            item: {
                type: "commandExecution",
                id: "partial-cmd",
                command: "sleep 60",
                cwd: "/repo/project",
                commandActions: [],
                status: "inProgress",
            },
        });
        h.emitNotification("item/commandExecution/outputDelta", {
            threadId: "thr-settle",
            turnId: "turn-settle-1",
            itemId: "partial-cmd",
            delta: "working...",
        });

        // Turn completes as interrupted WITHOUT per-item item/completed notifications.
        h.emitNotification("turn/completed", {
            threadId: "thr-settle",
            turn: { id: "turn-settle-1", status: "interrupted", items: [] },
        });

        const completedIdx = cb.events.findIndex(
            (e) => e.type === "turn.completed" && e.turnId === "turn-settle-1",
        );
        expect(completedIdx).toBeGreaterThan(0);

        const settledMsgIdx = cb.events.findIndex(
            (e) =>
                e.type === "item.upsert" &&
                e.item.id === "partial-msg" &&
                e.item.kind === "assistant_message" &&
                !e.item.streaming,
        );
        const settledCmdIdx = cb.events.findIndex(
            (e) =>
                e.type === "item.upsert" &&
                e.item.id === "partial-cmd" &&
                e.item.kind === "command_execution" &&
                e.item.status === "failed",
        );

        expect(settledMsgIdx).toBeGreaterThanOrEqual(0);
        expect(settledMsgIdx).toBeLessThan(completedIdx);
        expect(cb.events[settledMsgIdx]).toMatchObject({
            type: "item.upsert",
            item: { id: "partial-msg", text: "Halfway through...", streaming: false },
        });

        expect(settledCmdIdx).toBeGreaterThanOrEqual(0);
        expect(settledCmdIdx).toBeLessThan(completedIdx);
        expect(cb.events[settledCmdIdx]).toMatchObject({
            type: "item.upsert",
            item: { id: "partial-cmd", output: "working...", status: "failed" },
        });

        await handle.close();
    });

    test("aggregates multi-response turn token usage from cumulative total deltas while keeping session totals separate", async () => {
        let turnNum = 0;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-multi-usage" } };
            if (method === "turn/start") {
                turnNum += 1;
                return { turn: { id: `turn-mu-${turnNum}`, status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Turn 1: two model responses (100/20 + 150/30 = 250/50)
        await handle.sendPrompt("Turn 1");
        h.emitNotification("thread/tokenUsage/updated", {
            threadId: "thr-multi-usage",
            turnId: "turn-mu-1",
            tokenUsage: {
                total: {
                    inputTokens: 100,
                    cachedInputTokens: 10,
                    outputTokens: 20,
                    reasoningOutputTokens: 0,
                    totalTokens: 120,
                },
                last: {
                    inputTokens: 100,
                    cachedInputTokens: 10,
                    outputTokens: 20,
                    reasoningOutputTokens: 0,
                    totalTokens: 120,
                },
            },
        });
        h.emitNotification("thread/tokenUsage/updated", {
            threadId: "thr-multi-usage",
            turnId: "turn-mu-1",
            tokenUsage: {
                total: {
                    inputTokens: 250,
                    cachedInputTokens: 35,
                    outputTokens: 50,
                    reasoningOutputTokens: 0,
                    totalTokens: 300,
                },
                last: {
                    inputTokens: 150,
                    cachedInputTokens: 25,
                    outputTokens: 30,
                    reasoningOutputTokens: 0,
                    totalTokens: 180,
                },
            },
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-multi-usage",
            turn: { id: "turn-mu-1", status: "completed", items: [] },
        });

        // Turn 2: two model responses (60/15 + 90/25 = 150/40; session total = 400/90)
        await handle.sendPrompt("Turn 2");
        h.emitNotification("thread/tokenUsage/updated", {
            threadId: "thr-multi-usage",
            turnId: "turn-mu-2",
            tokenUsage: {
                total: {
                    inputTokens: 310,
                    cachedInputTokens: 40,
                    outputTokens: 65,
                    reasoningOutputTokens: 0,
                    totalTokens: 375,
                },
                last: {
                    inputTokens: 60,
                    cachedInputTokens: 5,
                    outputTokens: 15,
                    reasoningOutputTokens: 0,
                    totalTokens: 75,
                },
            },
        });
        h.emitNotification("thread/tokenUsage/updated", {
            threadId: "thr-multi-usage",
            turnId: "turn-mu-2",
            tokenUsage: {
                total: {
                    inputTokens: 400,
                    cachedInputTokens: 55,
                    outputTokens: 90,
                    reasoningOutputTokens: 0,
                    totalTokens: 490,
                },
                last: {
                    inputTokens: 90,
                    cachedInputTokens: 15,
                    outputTokens: 25,
                    reasoningOutputTokens: 0,
                    totalTokens: 115,
                },
            },
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-multi-usage",
            turn: { id: "turn-mu-2", status: "completed", items: [] },
        });

        const turn1Done = cb.events.find(
            (e) => e.type === "turn.completed" && e.turnId === "turn-mu-1",
        );
        expect(turn1Done).toMatchObject({
            type: "turn.completed",
            usage: { inputTokens: 250, outputTokens: 50, cacheReadTokens: 35 },
        });

        const turn2DoneIdx = cb.events.findIndex(
            (e) => e.type === "turn.completed" && e.turnId === "turn-mu-2",
        );
        expect(cb.events[turn2DoneIdx]).toMatchObject({
            type: "turn.completed",
            usage: { inputTokens: 150, outputTokens: 40, cacheReadTokens: 20 },
        });
        expect(cb.events[turn2DoneIdx + 1]).toEqual({
            type: "session.usage",
            usage: {
                inputTokens: 400,
                outputTokens: 90,
                cacheReadTokens: 55,
                contextTokens: 115,
            },
        });

        await handle.close();
    });

    test("counts raw content lines for created and deleted Codex file changes and unified diff lines for edits", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-fc-lines" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        h.emitNotification("item/completed", {
            threadId: "thr-fc-lines",
            turnId: "turn-1",
            completedAtMs: 1700000000000,
            item: {
                type: "fileChange",
                id: "fc-counts",
                status: "completed",
                changes: [
                    {
                        path: "src/created.ts",
                        kind: { type: "add" },
                        diff: "export const a = 1;\nexport const b = 2;\n",
                    },
                    {
                        path: "src/deleted.ts",
                        kind: { type: "delete" },
                        diff: "line1\nline2\nline3",
                    },
                    {
                        path: "src/edited.ts",
                        kind: { type: "update", move_path: null },
                        diff: "--- a/src/edited.ts\n+++ b/src/edited.ts\n@@ -1 +1,2 @@\n-old\n+new1\n+new2",
                    },
                    {
                        path: "docs/guide.md",
                        kind: { type: "update", move_path: null },
                        diff: "--- a/docs/guide.md\n+++ b/docs/guide.md\n@@ -1,2 +1,2 @@\n title\n----\n++++",
                    },
                    {
                        path: "docs/comments.sql",
                        kind: { type: "update", move_path: null },
                        diff: "--- a/docs/comments.sql\n+++ b/docs/comments.sql\n@@ -1 +1 @@\n--- old comment\n+++ new comment",
                    },
                ],
            },
        });

        const fileItems = cb.events
            .filter((e) => e.type === "item.upsert" && e.item.kind === "file_change")
            .map((e) => (e.type === "item.upsert" ? e.item : null));

        expect(fileItems).toMatchObject([
            { path: "src/created.ts", operation: "create", additions: 2, deletions: 0 },
            { path: "src/deleted.ts", operation: "delete", additions: 0, deletions: 3 },
            { path: "src/edited.ts", operation: "edit", additions: 2, deletions: 1 },
            { path: "docs/guide.md", operation: "edit", additions: 1, deletions: 1 },
            { path: "docs/comments.sql", operation: "edit", additions: 1, deletions: 1 },
        ]);

        await handle.close();
    });

    test("leaves CODEX_HOME unset for the built-in default home so Codex can initialize ~/.codex, while setting it for custom accounts or mismatched resumes", async () => {
        const defaultHome = join(homedir(), ".codex");

        // 1) Built-in default home with unset baseEnv.CODEX_HOME -> CODEX_HOME stays unset.
        const rpc1 = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-def-home" } };
            return {};
        });
        const driver1 = new CodexAppServerDriver({
            createRpcClient: rpc1.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
            baseEnv: () => ({ HOME: homedir() }),
        });
        const h1 = await driver1.start(
            makeStartCtx({ accountHomeDir: defaultHome }),
            makeCallbacks().callbacks,
        );
        expect(rpc1.getHarness().spawnOptions.env?.CODEX_HOME).toBeUndefined();
        await h1.close();

        // 2) Resume originally started with ~/.codex while baseEnv.CODEX_HOME now points elsewhere -> pins CODEX_HOME to ~/.codex.
        const rpc2 = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/resume") return { thread: { id: "thr-res-home" } };
            return {};
        });
        const driver2 = new CodexAppServerDriver({
            createRpcClient: rpc2.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
            baseEnv: () => ({ HOME: homedir(), CODEX_HOME: "/other/codex-env" }),
        });
        const h2 = await driver2.start(
            makeStartCtx({
                resumeNativeSessionId: "thr-res-home",
                accountHomeDir: defaultHome,
            }),
            makeCallbacks().callbacks,
        );
        expect(rpc2.getHarness().spawnOptions.env?.CODEX_HOME).toBe(defaultHome);
        await h2.close();
    });

    test("clears pending approval via request.resolved when responder write fails with broken pipe", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-epipe-resp" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        let settled = false;
        const failingResponder: JsonRpcServerRequestResponder = {
            get settled() {
                return settled;
            },
            respond() {
                settled = true;
                return Promise.reject(new Error("EPIPE: broken stdin"));
            },
            reject: () => Promise.resolve(),
        };

        void h.spawnOptions.onServerRequest?.(
            {
                id: 88,
                method: "item/commandExecution/requestApproval",
                params: {
                    threadId: "thr-epipe-resp",
                    turnId: "turn-1",
                    itemId: "cmd-epipe",
                    startedAtMs: 1700000000000,
                    command: "echo broken",
                },
            },
            failingResponder,
        );

        const reqId = lastOpenedRequest(cb.events).requestId;
        await expectRejects(
            handle.respondRequest({ requestId: reqId, decision: "allow_once" }),
            "EPIPE: broken stdin",
        );

        // Even though the write failed after settling, the driver emits request.resolved so the UI never strands the card.
        expect(cb.events).toContainEqual({
            type: "request.resolved",
            requestId: reqId,
            decision: "deny",
        });

        await handle.close();
    });

    test("snapshots live descendants on startup and during command/MCP tool execution, and stops timers on close", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-capture" } };
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Startup snapshot catches MCP servers spawned at thread initialization.
        const afterStart = h.captureDescendantsCalls();
        expect(afterStart).toBeGreaterThanOrEqual(1);

        // Starting a commandExecution item triggers an immediate capture + follow-up timer.
        h.emitNotification("item/started", {
            threadId: "thr-capture",
            turnId: "turn-1",
            item: {
                type: "commandExecution",
                id: "cmd-cap-1",
                command: "sleep 10",
                status: "inProgress",
            },
        });
        const afterCmdStart = h.captureDescendantsCalls();
        expect(afterCmdStart).toBeGreaterThan(afterStart);

        // Starting an mcpToolCall also triggers a capture.
        h.emitNotification("item/started", {
            threadId: "thr-capture",
            turnId: "turn-1",
            item: {
                type: "mcpToolCall",
                id: "mcp-cap-1",
                server: "fs",
                tool: "run",
                status: "inProgress",
            },
        });
        const afterMcpStart = h.captureDescendantsCalls();
        expect(afterMcpStart).toBeGreaterThan(afterCmdStart);

        // Completing items and closing cancels all capture timers.
        h.emitNotification("item/completed", {
            threadId: "thr-capture",
            turnId: "turn-1",
            item: {
                type: "commandExecution",
                id: "cmd-cap-1",
                command: "sleep 10",
                status: "completed",
            },
        });
        h.emitNotification("item/completed", {
            threadId: "thr-capture",
            turnId: "turn-1",
            item: {
                type: "mcpToolCall",
                id: "mcp-cap-1",
                server: "fs",
                tool: "run",
                status: "completed",
            },
        });

        await handle.close();
        const afterClose = h.captureDescendantsCalls();
        await Bun.sleep(200);
        expect(h.captureDescendantsCalls()).toBe(afterClose);
    });

    test("marks unfinished turns failed on transport error even when child exits with code 0", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-err-exit0" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-err-0", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Run something");
        h.triggerExit({
            exitCode: 0,
            stderrTail: "",
            error: "JSON-RPC stdout frame exceeded 64 bytes",
        });

        const turnCompleted = cb.events.find(
            (e) => e.type === "turn.completed" && e.turnId === "turn-err-0",
        );
        expect(turnCompleted).toMatchObject({
            type: "turn.completed",
            turnId: "turn-err-0",
            status: "failed",
            error: "JSON-RPC stdout frame exceeded 64 bytes",
        });
        expect(cb.exits).toEqual([
            { exitCode: 0, error: "JSON-RPC stdout frame exceeded 64 bytes" },
        ]);
        await handle.close();
    });

    test("pauses descendant polling while waiting for approval and resumes once approved", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-approval-pause" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-ap-1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Run a command");
        // Pre-execution command item starts, then immediately pauses for user approval.
        h.emitNotification("item/started", {
            threadId: "thr-approval-pause",
            turnId: "turn-ap-1",
            item: {
                type: "commandExecution",
                id: "cmd-await-approval",
                command: "echo hi",
                status: "inProgress",
            },
        });
        h.sendServerRequest(701, "item/commandExecution/requestApproval", {
            threadId: "thr-approval-pause",
            turnId: "turn-ap-1",
            itemId: "cmd-await-approval",
            command: "echo hi",
        });

        const countWhenPaused = h.captureDescendantsCalls();
        // Wait longer than both the 150ms follow-up and 500ms interval -> zero extra scans while paused.
        await Bun.sleep(650);
        expect(h.captureDescendantsCalls()).toBe(countWhenPaused);

        // Once user approves, descendant capture resumes immediately.
        const reqId = lastOpenedRequest(cb.events).requestId;
        await handle.respondRequest({ requestId: reqId, decision: "allow_once" });
        expect(h.captureDescendantsCalls()).toBeGreaterThan(countWhenPaused);

        await handle.close();
    });

    test("evicts completed item and turn caches once items and turns complete", async () => {
        let turnNum = 0;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-evict" } };
            if (method === "turn/start") {
                turnNum += 1;
                return { turn: { id: `turn-ev-${turnNum}`, status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        // Complete a fileChange item and turn 1 -> its tracked file scope must be evicted.
        await handle.sendPrompt("Turn 1");
        h.emitNotification("item/started", {
            threadId: "thr-evict",
            turnId: "turn-ev-1",
            item: {
                type: "fileChange",
                id: "fc-ev-1",
                status: "inProgress",
                changes: [{ path: "src/a.ts", kind: { type: "update" }, diff: "+a\n" }],
            },
        });
        h.emitNotification("item/completed", {
            threadId: "thr-evict",
            turnId: "turn-ev-1",
            item: {
                type: "fileChange",
                id: "fc-ev-1",
                status: "completed",
                changes: [{ path: "src/a.ts", kind: { type: "update" }, diff: "+a\n" }],
            },
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-evict",
            turn: { id: "turn-ev-1", status: "completed", items: [] },
        });

        // A stale approval referencing the already-completed fileChange item must not find evicted cache state.
        h.sendServerRequest(801, "item/fileChange/requestApproval", {
            threadId: "thr-evict",
            turnId: "turn-ev-1",
            itemId: "fc-ev-1",
        });
        const staleApproval = lastOpenedRequest(cb.events);
        expect(staleApproval.kind).toBe("approval");
        if (staleApproval.kind === "approval") {
            expect(staleApproval.options).toEqual(["deny"]);
        }

        await handle.close();
    });

    test("does not duplicate user_message when turn/start reply, native userMessage, and turn/completed arrive before dispatchTurn resumes", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-fast-dedup" } };
            if (method === "turn/start") {
                return new Promise((resolve) => {
                    resolveTurnStart = resolve;
                });
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        const sendPromise = handle.sendPrompt("Hello fast turn");
        await Bun.sleep(5);

        // Simulate turn/start reply + native userMessage + turn/completed processed in one stdout chunk
        // before dispatchTurn() resumes from `await rpc.request("turn/start", ...)`.
        resolveTurnStart({ turn: { id: "turn-fast-dedup", status: "inProgress", items: [] } });
        h.emitNotification("item/started", {
            threadId: "thr-fast-dedup",
            turnId: "turn-fast-dedup",
            item: {
                type: "userMessage",
                id: "native-user-1",
                content: [{ type: "text", text: "Hello fast turn" }],
            },
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-fast-dedup",
            turn: { id: "turn-fast-dedup", status: "completed", items: [] },
        });

        await sendPromise;

        const userUpserts = cb.events.filter(
            (e) => e.type === "item.upsert" && e.item.kind === "user_message",
        );
        expect(userUpserts.length).toBe(1);
        expect(userUpserts[0]).toMatchObject({
            type: "item.upsert",
            item: {
                id: "native-user-1",
                turnId: "turn-fast-dedup",
                kind: "user_message",
                text: "Hello fast turn",
            },
        });

        await handle.close();
    });

    test("does not poll descendants after approving a humanCommand checkpoint when no tool item starts", async () => {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-human-cmd" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-hc-1", status: "inProgress", items: [] } };
            }
            return {};
        });

        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });

        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();

        await handle.sendPrompt("Approve checkpoint");
        // humanCommand approval does not start a commandExecution item.
        h.sendServerRequest(901, "item/commandExecution/requestApproval", {
            threadId: "thr-human-cmd",
            turnId: "turn-hc-1",
            itemId: "checkpoint-item-1",
            kind: "humanCommand",
            command: "git status",
        });
        const firstReqId = lastOpenedRequest(cb.events).requestId;
        await handle.respondRequest({ requestId: firstReqId, decision: "allow_once" });

        // Later in the same turn, another approval opens -> must NOT poll while unattended.
        h.sendServerRequest(902, "item/tool/requestUserInput", {
            threadId: "thr-human-cmd",
            turnId: "turn-hc-1",
            itemId: "q-item-2",
            questions: [{ id: "q1", question: "Continue?" }],
        });

        const countWhileWaiting = h.captureDescendantsCalls();
        await Bun.sleep(650);
        expect(h.captureDescendantsCalls()).toBe(countWhileWaiting);

        await handle.close();
    });

    test("hasPriorSdkTurns ignores session-level error items and counts only native turn events or turn-scoped items", () => {
        const sessionOnlyRecords = [
            JSON.stringify({
                seq: 1,
                timestamp: "2026-12-12T10:00:00.000Z",
                event: { type: "session.config", config: { model: "gpt-6.2" } },
            }),
            JSON.stringify({
                seq: 2,
                timestamp: "2026-12-12T10:00:01.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "err-1",
                        turnId: "session",
                        createdAt: "2026-12-12T10:00:01.000Z",
                        kind: "error",
                        message: "turn/start rejected",
                    },
                },
            }),
            JSON.stringify({
                seq: 3,
                timestamp: "2026-12-12T10:00:01.000Z",
                event: { type: "session.status", status: "error", error: "turn/start rejected" },
            }),
        ];
        expect(hasPriorSdkTurns(sessionOnlyRecords)).toBe(false);

        const withNativeTurnItem = [
            ...sessionOnlyRecords,
            JSON.stringify({
                seq: 4,
                timestamp: "2026-12-12T10:00:02.000Z",
                event: {
                    type: "item.upsert",
                    item: {
                        id: "msg-1",
                        turnId: "turn-1",
                        createdAt: "2026-12-12T10:00:02.000Z",
                        kind: "user_message",
                        text: "hello",
                    },
                },
            }),
        ];
        expect(hasPriorSdkTurns(withNativeTurnItem)).toBe(true);

        const withTurnStarted = [
            JSON.stringify({
                seq: 1,
                timestamp: "2026-12-12T10:00:02.000Z",
                event: {
                    type: "turn.started",
                    turnId: "turn-1",
                    startedAt: "2026-12-12T10:00:02.000Z",
                },
            }),
        ];
        expect(hasPriorSdkTurns(withTurnStarted)).toBe(true);
    });
});

describe("CodexAppServerDriver tool-output images", () => {
    const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const tmpDirs: string[] = [];

    afterEach(async () => {
        await Promise.all(
            tmpDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
        );
    });

    function pngBase64(size = 64): string {
        const bytes = Buffer.alloc(size, 7);
        bytes.set(PNG_SIGNATURE);
        return bytes.toString("base64");
    }

    async function startWithMedia(
        overrides: Partial<SdkDriverStartContext> = {},
        storeOverride?: MediaStore,
    ): Promise<{
        store: MediaStore;
        cb: ReturnType<typeof makeCallbacks>;
        handle: Awaited<ReturnType<CodexAppServerDriver["start"]>>;
        h: FakeRpcHarness;
    }> {
        const dir = mkdtempSync(join(tmpdir(), "codex-media-"));
        tmpDirs.push(dir);
        const store = storeOverride ?? createMediaStore(dir, "test");
        if (!storeOverride) await store.init();
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-img" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-img-1", status: "inProgress", items: [] } };
            }
            return {};
        });
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        const cb = makeCallbacks();
        const handle = await driver.start(
            makeStartCtx({ media: createToolImageSink(store, "sess-1"), ...overrides }),
            cb.callbacks,
        );
        await handle.sendPrompt("Show me a picture");
        return { store, cb, handle, h: rpcFactory.getHarness() };
    }

    function upsertsFor(events: SdkStreamEvent[], id: string): SdkTurnItem[] {
        const items: SdkTurnItem[] = [];
        for (const event of events) {
            if (event.type === "item.upsert" && event.item.id === id) items.push(event.item);
        }
        return items;
    }

    function mcpItem(status: string, result: unknown): Record<string, unknown> {
        return {
            type: "mcpToolCall",
            id: "mcp-img-1",
            server: "shots",
            tool: "screenshot",
            arguments: {},
            status,
            result,
            error: null,
        };
    }

    for (const dynamic of [false, true])
        test(`inline preview adopts staged PNG at quota (dynamic=${dynamic})`, async () => {
            const dir = mkdtempSync(join(tmpdir(), "codex-preview-quota-"));
            tmpDirs.push(dir);
            const store = createMediaStore(dir, "test");
            await store.init();
            const fixture = await inlinePreviewFixture(store);
            const { cb, handle, h } = await startWithMedia({ media: fixture.media }, store);
            const complete = (
                id: string,
                overrides: Record<string, unknown> = {},
                completed = true,
            ) => {
                h.emitNotification(completed ? "item/completed" : "item/started", {
                    threadId: "thr-img",
                    turnId: "turn-img-1",
                    item: {
                        type: dynamic ? "dynamicToolCall" : "mcpToolCall",
                        id,
                        server: "taskflow",
                        namespace: "taskflow",
                        tool: "html_preview",
                        status: "completed",
                        result: fixture.result,
                        contentItems: fixture.result.content.map((block) =>
                            block.type === "text"
                                ? { type: "inputText", text: block.text }
                                : {
                                      type: "inputImage",
                                      imageUrl: `data:image/png;base64,${block.data}`,
                                  },
                        ),
                        ...overrides,
                    },
                });
            };
            try {
                for (const [i, overrides] of [
                    { server: "other", namespace: "other" },
                    { status: "failed" },
                    { error: { message: "failed" }, success: false },
                    { result: { ...fixture.result, isError: true }, success: false },
                ].entries()) {
                    complete(`rejected-${i}`, overrides);
                    expect(upsertsFor(cb.events, `rejected-${i}`).at(-1)).not.toHaveProperty(
                        "outputImages",
                    );
                }
                complete("running", { status: "inProgress" }, false);
                expect(upsertsFor(cb.events, "running").at(-1)).not.toHaveProperty("outputImages");
                const wrongContent = fixture.result.content.map((block) =>
                    block.type === "image" ? { ...block, data: pngBase64(65) } : block,
                );
                complete("wrong-digest", {
                    result: { content: wrongContent },
                    contentItems: wrongContent.map((block) =>
                        block.type === "text"
                            ? { type: "inputText", text: block.text }
                            : {
                                  type: "inputImage",
                                  imageUrl: "data:image/png;base64," + block.data,
                              },
                    ),
                });
                expect(upsertsFor(cb.events, "wrong-digest").at(-1)).not.toHaveProperty(
                    "outputImages",
                );
                complete("preview");
                expect(upsertsFor(cb.events, "preview").at(-1)).toMatchObject({
                    status: "completed",
                    outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 64 }],
                });
                expect(cb.events.some((e) => e.type === "turn.completed")).toBe(false);
                complete("preview");
                complete("preview", { result: null, contentItems: [] });
                expect(upsertsFor(cb.events, "preview").at(-1)).toHaveProperty("outputImages");
                await fixture.checkGet("preview");
            } finally {
                fixture.dispose();
                await handle.close();
            }
        });

    test("render recovery survives reverse and repeated completed notifications", async () => {
        const cases = renderCases();
        const { cb, handle, h } = await startWithMedia({ htmlRenders: cases.htmlRenders });
        for (const tool of ["html_render", "html_preview", "request_secret"]) {
            h.sendServerRequest(tool, "mcpServer/elicitation/request", {
                serverName: "taskflow",
                mode: "form",
                _meta: { codex_approval_kind: "mcp_tool_call", tool_name: tool },
                requestedSchema: {
                    properties: { decision: { type: "string", enum: ["approve", "deny"] } },
                    required: ["decision"],
                },
            });
            await Bun.sleep(0);
            expect(h.serverRequestReplies.at(-1)).toMatchObject({
                kind: "result",
                result: { action: "accept", content: { decision: "approve" } },
            });
        }
        for (const tool of ["html_render", "request_secret"]) {
            h.sendServerRequest(`other-${tool}`, "mcpServer/elicitation/request", {
                serverName: "other",
                mode: "form",
                _meta: { codex_approval_kind: "mcp_tool_call", tool_name: tool },
                requestedSchema: {},
            });
            await Bun.sleep(0);
            expect(h.serverRequestReplies.at(-1)).toMatchObject({ kind: "error", code: -32601 });
        }
        await checkRenderUpserts(
            cases,
            async (id, input, output, failed) => {
                h.emitNotification("item/completed", {
                    threadId: "thr-img",
                    turnId: "turn-img-1",
                    item: {
                        type: "mcpToolCall",
                        id,
                        server: "taskflow",
                        tool: "html_render",
                        arguments: input,
                        status: failed ? "failed" : "completed",
                        result: { content: [{ type: "text", text: output }] },
                        error: failed ? { message: output } : null,
                    },
                });
            },
            (id) => upsertsFor(cb.events, id).at(-1),
        );
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: {
                type: "mcpToolCall",
                id: "b",
                server: "taskflow",
                tool: "html_render",
                arguments: cases.inputs[1],
                status: "completed",
                result: { content: [{ type: "image", mimeType: "image/png", data: pngBase64() }] },
            },
        });
        expect(upsertsFor(cb.events, "b").at(-1)).toMatchObject({ htmlRender: cases.renders[1] });
        await handle.close();
    });

    test("a summary completion uses the render ID in the MCP result's structured content", async () => {
        const ledger = createHtmlRenderLedger();
        const input = { path: "/tmp/report.html", title: "Report", height: 120 };
        const renders = ["v1", "v2"].map((v) => ({ renderId: v, title: "Report", height: 120 }));
        for (const render of renders)
            ledger.record(
                "session",
                { html: render.renderId, snapshotHash: render.renderId, ...input },
                render,
            );
        const { cb, handle, h } = await startWithMedia({
            htmlRenders: { take: (query) => ledger.take("session", query) },
        });
        try {
            h.emitNotification("item/completed", {
                threadId: "thr-img",
                turnId: "turn-img-1",
                item: {
                    type: "mcpToolCall",
                    id: "summary-render",
                    server: "taskflow",
                    tool: "html_render",
                    arguments: input,
                    status: "completed",
                    result: {
                        content: [{ type: "text", text: "Shown" }],
                        structuredContent: { htmlRender: renders[1] },
                    },
                },
            });
            expect(upsertsFor(cb.events, "summary-render").at(-1)).toMatchObject({
                htmlRender: renders[1],
            });
        } finally {
            await handle.close();
        }
    });

    test("text-only tool completions do not evict retained image and render references", async () => {
        const cases = renderCases();
        const { cb, handle, h } = await startWithMedia({ htmlRenders: cases.htmlRenders });
        const complete = (item: Record<string, unknown>) =>
            h.emitNotification("item/completed", {
                threadId: "thr-img",
                turnId: "turn-img-1",
                item,
            });
        try {
            complete(
                mcpItem("completed", {
                    content: [{ type: "image", mimeType: "image/png", data: pngBase64() }],
                }),
            );
            const render = {
                type: "mcpToolCall",
                id: "retained-render",
                server: "taskflow",
                tool: "html_render",
                arguments: cases.inputs[0],
                status: "completed",
                result: { content: [{ type: "text", text: "Shown" }] },
            };
            complete(render);
            for (let n = 0; n < 64; n++) {
                complete({
                    type: "mcpToolCall",
                    id: `text-mcp-${n}`,
                    server: "other",
                    tool: "text",
                    status: "completed",
                    result: { content: [{ type: "text", text: "Done" }] },
                });
                complete({
                    type: "dynamicToolCall",
                    id: `text-dynamic-${n}`,
                    tool: "text",
                    status: "completed",
                    contentItems: [{ type: "inputText", text: "Done" }],
                });
            }
            complete(mcpItem("completed", null));
            complete({ ...render, result: null });
            expect(upsertsFor(cb.events, "mcp-img-1").at(-1)).toMatchObject({
                outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 64 }],
            });
            expect(upsertsFor(cb.events, "retained-render").at(-1)).toMatchObject({
                htmlRender: cases.renders[0],
            });
        } finally {
            await handle.close();
        }
    });

    test("an MCP result image is stored and carried on the completed tool_call and every later upsert", async () => {
        const { store, cb, handle, h } = await startWithMedia();
        const data = pngBase64();
        h.emitNotification("item/started", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: mcpItem("inProgress", null),
        });
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: mcpItem("completed", {
                content: [
                    { type: "text", text: "captured" },
                    { type: "image", mimeType: "image/png", data },
                ],
            }),
        });

        const upserts = upsertsFor(cb.events, "mcp-img-1");
        const completed = upserts[upserts.length - 1];
        expect(completed).toMatchObject({
            kind: "tool_call",
            status: "completed",
            output: "captured",
            outputImages: [
                { index: 0, mimeType: "image/png", sizeBytes: Buffer.from(data, "base64").length },
            ],
        });
        expect(await toolOutputImageLookup(store)("sess-1", "mcp-img-1", 0)).not.toBeNull();

        // A later re-emit of the completed item, without the result, still carries the image.
        const before = cb.events.length;
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: mcpItem("completed", null),
        });
        const later = cb.events
            .slice(before)
            .filter((e) => e.type === "item.upsert" && e.item.id === "mcp-img-1");
        expect(later.length).toBe(1);
        expect(later[0]?.type === "item.upsert" ? later[0].item : null).toMatchObject({
            outputImages: [{ index: 0, mimeType: "image/png" }],
        });

        await handle.close();
    });

    test("a running MCP item's images survive an update without them and the settle on turn completion", async () => {
        const { cb, handle, h } = await startWithMedia();
        const image = { type: "image", mimeType: "image/png", data: pngBase64() };
        h.emitNotification("item/started", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: mcpItem("inProgress", { content: [image] }),
        });
        h.emitNotification("item/started", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: mcpItem("inProgress", null),
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-img",
            turn: { id: "turn-img-1", status: "completed", items: [] },
        });

        const upserts = upsertsFor(cb.events, "mcp-img-1");
        expect(upserts.length).toBe(3);
        for (const item of upserts) {
            expect(item).toMatchObject({ outputImages: [{ index: 0, mimeType: "image/png" }] });
        }
        expect(upserts[2]).toMatchObject({ status: "completed" });

        await handle.close();
    });

    test("a dynamicToolCall inputImage data URL becomes outputImages; a non-data URL stores nothing", async () => {
        const { store, cb, handle, h } = await startWithMedia();
        const data = pngBase64(80);
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: {
                type: "dynamicToolCall",
                id: "dyn-img-1",
                tool: "render",
                arguments: {},
                status: "completed",
                contentItems: [
                    { type: "inputText", text: "rendered" },
                    { type: "inputImage", imageUrl: "https://example.com/a.png" },
                    { type: "inputImage", imageUrl: "/tmp/a.png" },
                    { type: "inputImage", imageUrl: `data:image/png;base64,${data}` },
                ],
            },
        });
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: {
                type: "dynamicToolCall",
                id: "dyn-img-2",
                tool: "render",
                arguments: {},
                status: "completed",
                contentItems: [
                    { type: "inputImage", imageUrl: "https://example.com/b.png" },
                    { type: "inputImage", imageUrl: `data:image/png,${data}` },
                ],
            },
        });

        const [first] = upsertsFor(cb.events, "dyn-img-1");
        expect(first).toMatchObject({
            kind: "tool_call",
            output: "rendered",
            outputImages: [{ index: 0, mimeType: "image/png", sizeBytes: 80 }],
        });
        expect(await toolOutputImageLookup(store)("sess-1", "dyn-img-1", 0)).not.toBeNull();

        const [second] = upsertsFor(cb.events, "dyn-img-2");
        expect(second.kind).toBe("tool_call");
        expect("outputImages" in second).toBe(false);
        expect(await toolOutputImageLookup(store)("sess-1", "dyn-img-2", 0)).toBeNull();

        await handle.close();
    });

    test("imageView stays a file_read and stores nothing", async () => {
        const { store, cb, handle, h } = await startWithMedia();
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: { type: "imageView", id: "view-1", path: "/repo/project/a.png" },
        });

        const [item] = upsertsFor(cb.events, "view-1");
        expect(item).toMatchObject({ kind: "file_read", path: "/repo/project/a.png" });
        expect("outputImages" in item).toBe(false);
        expect(await toolOutputImageLookup(store)("sess-1", "view-1", 0)).toBeNull();

        await handle.close();
    });

    test("a tool completion followed at once by turn completion publishes the images first", async () => {
        const { cb, handle, h } = await startWithMedia();
        h.emitNotification("item/completed", {
            threadId: "thr-img",
            turnId: "turn-img-1",
            item: mcpItem("completed", {
                content: [{ type: "image", mimeType: "image/png", data: pngBase64() }],
            }),
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-img",
            turn: { id: "turn-img-1", status: "completed", items: [] },
        });

        const toolIdx = cb.events.findIndex(
            (e) =>
                e.type === "item.upsert" &&
                e.item.id === "mcp-img-1" &&
                e.item.kind === "tool_call" &&
                (e.item.outputImages?.length ?? 0) === 1,
        );
        const turnIdx = cb.events.findIndex(
            (e) => e.type === "turn.completed" && e.turnId === "turn-img-1",
        );
        expect(toolIdx).toBeGreaterThanOrEqual(0);
        expect(toolIdx).toBeLessThan(turnIdx);

        await handle.close();
    });
});

describe("CodexAppServerDriver generated images", () => {
    // `ImageGenerationThreadItem` from `codex app-server generate-json-schema` (codex-cli 0.179.0),
    // trimmed to the fields the driver reads; fixtures below are validated against it.
    const IMAGE_GENERATION_ITEM_SCHEMA: JsonSchema = {
        type: "object",
        required: ["id", "status", "type"],
        properties: {
            type: { enum: ["imageGeneration"] },
            id: { type: "string" },
            status: { type: "string" },
            revisedPrompt: { type: ["string", "null"] },
            failure: {
                anyOf: [
                    {
                        type: "object",
                        required: ["type", "limitId"],
                        properties: {
                            type: { enum: ["usageLimitExceeded"] },
                            limitId: { type: "string" },
                            resetsAt: { type: ["integer", "null"] },
                        },
                    },
                    { type: "null" },
                ],
            },
            savedPath: { anyOf: [{ type: "string" }, { type: "null" }] },
            generationId: { type: ["string", "null"] },
            result: { type: "string" },
        },
    };

    function imageItem(
        id: string,
        savedPath: string | null,
        overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
        const item = {
            type: "imageGeneration",
            id,
            status: "completed",
            revisedPrompt: "a red fox",
            failure: null,
            savedPath,
            generationId: `gen-${id}`,
            result: "",
            ...overrides,
        };
        assertValidSchema(item, IMAGE_GENERATION_ITEM_SCHEMA, `imageGeneration ${id}`);
        return item;
    }

    async function startTurn(): Promise<{
        cb: ReturnType<typeof makeCallbacks>;
        handle: Awaited<ReturnType<CodexAppServerDriver["start"]>>;
        image: (item: Record<string, unknown>) => void;
        answer: (id: string, text: string, phase?: string) => void;
        completeTurn: () => void;
    }> {
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-gen" } };
            if (method === "turn/start") {
                return { turn: { id: "turn-gen-1", status: "inProgress", items: [] } };
            }
            return {};
        });
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        await handle.sendPrompt("Draw a fox");
        const h = rpcFactory.getHarness();
        return {
            cb,
            handle,
            image(item) {
                h.emitNotification("item/started", {
                    threadId: "thr-gen",
                    turnId: "turn-gen-1",
                    item: { ...item, status: "inProgress", savedPath: null },
                });
                h.emitNotification("item/completed", {
                    threadId: "thr-gen",
                    turnId: "turn-gen-1",
                    item,
                });
            },
            answer(id, text, phase = "final_answer") {
                h.emitNotification("item/completed", {
                    threadId: "thr-gen",
                    turnId: "turn-gen-1",
                    item: { type: "agentMessage", id, text, phase },
                });
            },
            completeTurn() {
                h.emitNotification("turn/completed", {
                    threadId: "thr-gen",
                    turn: { id: "turn-gen-1", status: "completed", items: [] },
                });
            },
        };
    }

    function assistantUpserts(events: SdkStreamEvent[]): SdkTurnItem[] {
        const items: SdkTurnItem[] = [];
        for (const event of events) {
            if (event.type === "item.upsert" && event.item.kind === "assistant_message") {
                items.push(event.item);
            }
        }
        return items;
    }

    function indexOfTurnCompleted(events: SdkStreamEvent[]): number {
        return events.findIndex((e) => e.type === "turn.completed" && e.turnId === "turn-gen-1");
    }

    test("an image before the answer rides on the completed answer; text untouched", async () => {
        const t = await startTurn();
        t.image(imageItem("ig-1", "/Users/me/.codex/generated_images/fox.png"));
        expect(assistantUpserts(t.cb.events)).toEqual([]);
        t.answer("msg-1", "Here is your fox.");
        t.completeTurn();

        const upserts = assistantUpserts(t.cb.events);
        expect(upserts.length).toBe(1);
        expect(upserts[0]).toMatchObject({
            id: "msg-1",
            text: "Here is your fox.",
            streaming: false,
            generatedImages: [{ path: "/Users/me/.codex/generated_images/fox.png" }],
        });
        await t.handle.close();
    });

    test("an image after the answer re-emits that same answer; a duplicate path adds nothing", async () => {
        const t = await startTurn();
        t.answer("msg-1", "Drawing it now.");
        t.image(imageItem("ig-1", "/tmp/fox.png"));
        t.image(imageItem("ig-2", "/tmp/fox.png"));
        t.image(imageItem("ig-3", "/tmp/fox-2.png"));

        const upserts = assistantUpserts(t.cb.events);
        expect(upserts.map((item) => item.id)).toEqual(["msg-1", "msg-1", "msg-1"]);
        expect("generatedImages" in upserts[0]).toBe(false);
        expect(upserts[1]).toMatchObject({
            phase: "final_answer",
            generatedImages: [{ path: "/tmp/fox.png" }],
        });
        expect(upserts[2]).toMatchObject({
            text: "Drawing it now.",
            generatedImages: [{ path: "/tmp/fox.png" }, { path: "/tmp/fox-2.png" }],
        });
        await t.handle.close();
    });

    test("a failed generation adds nothing", async () => {
        const t = await startTurn();
        t.image(
            imageItem("ig-limit", null, {
                status: "failed",
                failure: { type: "usageLimitExceeded", limitId: "images", resetsAt: null },
            }),
        );
        t.image(imageItem("ig-nopath", null));
        t.image(imageItem("ig-failed-with-path", "/tmp/x.png", { status: "failed" }));
        t.answer("msg-1", "Sorry, that failed.");
        t.completeTurn();

        const upserts = assistantUpserts(t.cb.events);
        expect(upserts.length).toBe(1);
        expect("generatedImages" in upserts[0]).toBe(false);
        await t.handle.close();
    });

    test("images with no answer settle as one standalone item before turn.completed", async () => {
        const t = await startTurn();
        t.image(imageItem("ig-1", "/tmp/a.png"));
        t.image(imageItem("ig-2", "/tmp/b.png"));
        t.answer("msg-c", "Generating...", "commentary");
        expect(assistantUpserts(t.cb.events).length).toBe(1);
        t.completeTurn();

        const upserts = assistantUpserts(t.cb.events);
        const standalone = upserts.find((item) => item.id === "turn-gen-1:generated-images");
        expect(standalone).toMatchObject({
            turnId: "turn-gen-1",
            kind: "assistant_message",
            text: "",
            streaming: false,
            generatedImages: [{ path: "/tmp/a.png" }, { path: "/tmp/b.png" }],
        });
        const standaloneIdx = t.cb.events.findIndex(
            (e) => e.type === "item.upsert" && e.item.id === "turn-gen-1:generated-images",
        );
        expect(standaloneIdx).toBeLessThan(indexOfTurnCompleted(t.cb.events));
        const commentary = upserts.find((item) => item.id === "msg-c");
        expect(commentary !== undefined && "generatedImages" in commentary).toBe(false);
        expect(commentary?.kind === "assistant_message" && commentary.phase).toBe("commentary");
        await t.handle.close();
    });

    test("turn/completed then a successful generation with no answer emits the standalone item", async () => {
        const t = await startTurn();
        t.completeTurn();
        t.image(imageItem("ig-late", "/tmp/late.png"));
        t.image(imageItem("ig-late-2", "/tmp/late-2.png"));

        const standalone = assistantUpserts(t.cb.events).filter(
            (item) => item.id === "turn-gen-1:generated-images",
        );
        expect(standalone.length).toBe(2);
        expect(standalone[0].createdAt).toBe(standalone[1].createdAt);
        expect(standalone[1]).toMatchObject({
            text: "",
            generatedImages: [{ path: "/tmp/late.png" }, { path: "/tmp/late-2.png" }],
        });
        await t.handle.close();
    });

    test("a late image after a settled turn with an answer updates that answer", async () => {
        const t = await startTurn();
        t.answer("msg-1", "Done.");
        t.completeTurn();
        t.image(imageItem("ig-late", "/tmp/late.png"));

        const upserts = assistantUpserts(t.cb.events);
        expect(upserts.map((item) => item.id)).toEqual(["msg-1", "msg-1"]);
        expect(upserts[1]).toMatchObject({
            text: "Done.",
            generatedImages: [{ path: "/tmp/late.png" }],
        });
        expect(upserts.some((item) => item.id === "turn-gen-1:generated-images")).toBe(false);
        await t.handle.close();
    });

    test("at most 8 generated images are kept", async () => {
        const t = await startTurn();
        t.answer("msg-1", "Many foxes.");
        for (let i = 0; i < 10; i += 1) t.image(imageItem(`ig-${i}`, `/tmp/fox-${i}.png`));

        const last = assistantUpserts(t.cb.events).at(-1);
        expect(last?.kind === "assistant_message" && last.generatedImages?.length).toBe(8);
        await t.handle.close();
    });

    test("a partial answer never takes the images; settlement uses the standalone item", async () => {
        const t = await startTurn();
        t.image(imageItem("ig-1", "/tmp/a.png"));
        t.answer("msg-p", "Halfway there", "partial_answer");
        t.completeTurn();

        const upserts = assistantUpserts(t.cb.events);
        const partial = upserts.filter((item) => item.id === "msg-p");
        expect(partial.length).toBe(1);
        expect("generatedImages" in partial[0]).toBe(false);
        expect(upserts.find((item) => item.id === "turn-gen-1:generated-images")).toMatchObject({
            generatedImages: [{ path: "/tmp/a.png" }],
        });
        await t.handle.close();
    });

    test("an empty final answer leaves the images on the earlier text answer", async () => {
        const t = await startTurn();
        t.image(imageItem("ig-1", "/tmp/a.png"));
        t.answer("msg-1", "Here it is.");
        t.answer("msg-2", "");
        t.completeTurn();

        const upserts = assistantUpserts(t.cb.events);
        expect(upserts.map((item) => item.id)).toEqual(["msg-1", "msg-2"]);
        expect(upserts[0]).toMatchObject({ generatedImages: [{ path: "/tmp/a.png" }] });
        expect("generatedImages" in upserts[1]).toBe(false);
        expect(upserts.some((item) => item.id === "turn-gen-1:generated-images")).toBe(false);
        await t.handle.close();
    });

    test("a late image for a settled turn evicted from the image cache is ignored", async () => {
        let turnCount = 0;
        const rpcFactory = createFakeRpcFactory((method) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-gen" } };
            if (method === "turn/start") {
                turnCount += 1;
                return { turn: { id: `turn-${turnCount}`, status: "inProgress", items: [] } };
            }
            return {};
        });
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        const h = rpcFactory.getHarness();
        const completeTurn = (turnId: string) =>
            h.emitNotification("turn/completed", {
                threadId: "thr-gen",
                turn: { id: turnId, status: "completed", items: [] },
            });
        const image = (turnId: string, id: string, path: string) =>
            h.emitNotification("item/completed", {
                threadId: "thr-gen",
                turnId,
                item: imageItem(id, path),
            });

        await handle.sendPrompt("Draw");
        image("turn-1", "ig-1", "/tmp/first.png");
        completeTurn("turn-1");
        for (let i = 2; i <= 18; i += 1) {
            await handle.sendPrompt(`Turn ${i}`);
            completeTurn(`turn-${i}`);
        }
        const before = cb.events.length;
        image("turn-1", "ig-late", "/tmp/late.png");
        expect(
            cb.events
                .slice(before)
                .some((e) => e.type === "item.upsert" && e.item.id === "turn-1:generated-images"),
        ).toBe(false);
        await handle.close();
    });

    test("a later answer takes the images from an earlier one", async () => {
        const t = await startTurn();
        t.image(imageItem("ig-1", "/tmp/a.png"));
        t.answer("msg-1", "First.");
        t.answer("msg-2", "Second.");

        const upserts = assistantUpserts(t.cb.events);
        expect(upserts.map((item) => item.id)).toEqual(["msg-1", "msg-1", "msg-2"]);
        expect(upserts[0]).toMatchObject({ generatedImages: [{ path: "/tmp/a.png" }] });
        expect("generatedImages" in upserts[1]).toBe(false);
        expect(upserts[2]).toMatchObject({ generatedImages: [{ path: "/tmp/a.png" }] });
        await t.handle.close();
    });
});

describe("CodexAppServerDriver prompt images", () => {
    const IMAGE: SdkPromptImage = {
        id: "att-1",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        width: 10,
        height: 20,
        file: "/store/sess-1/att-1.png",
    };
    const ATTACHMENT = {
        id: "att-1",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        width: 10,
        height: 20,
    };

    async function start(
        turnStart: (params: unknown) => unknown = () => ({
            turn: { id: "turn-pi-1", status: "inProgress", items: [] },
        }),
    ): Promise<{
        cb: ReturnType<typeof makeCallbacks>;
        handle: Awaited<ReturnType<CodexAppServerDriver["start"]>>;
        h: FakeRpcHarness;
    }> {
        const rpcFactory = createFakeRpcFactory((method, params) => {
            if (method === "initialize") return {};
            if (method === "thread/start") return { thread: { id: "thr-pi" } };
            if (method === "turn/start") return turnStart(params);
            return {};
        });
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
        });
        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(), cb.callbacks);
        return { cb, handle, h: rpcFactory.getHarness() };
    }

    function userItems(events: SdkStreamEvent[]): SdkTurnItem[] {
        const items: SdkTurnItem[] = [];
        for (const event of events) {
            if (event.type === "item.upsert" && event.item.kind === "user_message") {
                items.push(event.item);
            }
        }
        return items;
    }

    function turnStartInputs(h: FakeRpcHarness): unknown[] {
        return h.requests
            .filter((r) => r.method === "turn/start")
            .map((r) => (r.params as { input?: unknown }).input);
    }

    test("handle declares image input", async () => {
        const { handle } = await start();
        expect(handle.imageInput).toBe(true);
        await handle.close();
    });

    test("one prompt with one image sends a localImage entry and yields one user item with attachments", async () => {
        const { cb, handle, h } = await start();
        await handle.sendPrompt("Look at this", [IMAGE]);
        const turnStart = h.requests.find((r) => r.method === "turn/start");
        assertValidSchema(
            turnStart?.params,
            codexSchemasFixture.schemas["turn/start"],
            "turn/start with image",
        );
        expect(turnStartInputs(h)).toEqual([
            [
                { type: "text", text: "Look at this" },
                { type: "localImage", path: "/store/sess-1/att-1.png" },
            ],
        ]);

        // The native echo replaces the fallback item and keeps the attachments.
        h.emitNotification("item/started", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: {
                type: "userMessage",
                id: "native-user-pi",
                content: [
                    { type: "text", text: "Look at this", text_elements: [] },
                    { type: "localImage", path: "/store/sess-1/att-1.png" },
                ],
            },
        });

        const items = userItems(cb.events);
        expect(new Set(items.map((i) => i.id)).size).toBe(1);
        for (const item of items) {
            expect(item).toMatchObject({ text: "Look at this", attachments: [ATTACHMENT] });
            expect(JSON.stringify(item)).not.toContain("/store/sess-1");
        }
        await handle.close();
    });

    test("an image-only prompt sends no text entry", async () => {
        const { cb, handle, h } = await start();
        await handle.sendPrompt("", [IMAGE]);
        expect(turnStartInputs(h)).toEqual([
            [{ type: "localImage", path: "/store/sess-1/att-1.png" }],
        ]);
        const items = userItems(cb.events);
        expect(items.length).toBe(1);
        expect(items[0]).toMatchObject({ text: "", attachments: [ATTACHMENT] });
        await handle.close();
    });

    test("a userMessage notification before the turn/start reply yields one user item with attachments", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const { cb, handle, h } = await start(
            () =>
                new Promise((resolve) => {
                    resolveTurnStart = resolve;
                }),
        );
        const sending = handle.sendPrompt("Early echo", [IMAGE]);
        await Bun.sleep(5);
        h.emitNotification("turn/started", {
            threadId: "thr-pi",
            turn: { id: "turn-pi-1", status: "inProgress", items: [] },
        });
        h.emitNotification("item/started", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: {
                type: "userMessage",
                id: "native-early",
                content: [
                    { type: "text", text: "Early echo", text_elements: [] },
                    { type: "localImage", path: "/store/sess-1/att-1.png" },
                ],
            },
        });
        resolveTurnStart({ turn: { id: "turn-pi-1", status: "inProgress", items: [] } });
        await sending;
        h.emitNotification("item/completed", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: {
                type: "userMessage",
                id: "native-early",
                content: [
                    { type: "text", text: "Early echo", text_elements: [] },
                    { type: "localImage", path: "/store/sess-1/att-1.png" },
                ],
            },
        });

        const items = userItems(cb.events);
        expect(items.length).toBeGreaterThan(0);
        expect(new Set(items.map((i) => i.id))).toEqual(new Set(["native-early"]));
        for (const item of items) {
            expect(item).toMatchObject({ attachments: [ATTACHMENT] });
        }
        await handle.close();
    });

    test("an echo without the image entry before the reply still ends with attachments", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const { cb, handle, h } = await start(
            () =>
                new Promise((resolve) => {
                    resolveTurnStart = resolve;
                }),
        );
        const sending = handle.sendPrompt("Rewritten path", [IMAGE]);
        await Bun.sleep(5);
        h.emitNotification("item/started", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: {
                type: "userMessage",
                id: "native-other",
                content: [
                    { type: "text", text: "Rewritten path", text_elements: [] },
                    { type: "localImage", path: "/private/store/sess-1/att-1.png" },
                ],
            },
        });
        resolveTurnStart({ turn: { id: "turn-pi-1", status: "inProgress", items: [] } });
        await sending;

        const items = userItems(cb.events);
        expect(new Set(items.map((i) => i.id))).toEqual(new Set(["native-other"]));
        expect(items[items.length - 1]).toMatchObject({ attachments: [ATTACHMENT] });
        await handle.close();
    });

    const IMAGE_2: SdkPromptImage = {
        ...IMAGE,
        id: "att-2",
        name: "two.png",
        file: "/store/sess-1/att-2.png",
    };
    const ATTACHMENT_2 = { ...ATTACHMENT, id: "att-2", name: "two.png" };

    test("an early echo matching one of two images still ends with both attachments", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const { cb, handle, h } = await start(
            () =>
                new Promise((resolve) => {
                    resolveTurnStart = resolve;
                }),
        );
        const sending = handle.sendPrompt("Two images", [IMAGE, IMAGE_2]);
        await Bun.sleep(5);
        const echo = {
            type: "userMessage",
            id: "native-two",
            content: [
                { type: "text", text: "Two images", text_elements: [] },
                { type: "localImage", path: "/store/sess-1/att-1.png" },
                { type: "localImage", path: "/private/store/sess-1/att-2.png" },
            ],
        };
        h.emitNotification("item/started", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: echo,
        });
        resolveTurnStart({ turn: { id: "turn-pi-1", status: "inProgress", items: [] } });
        await sending;
        const afterReply = userItems(cb.events);
        expect(afterReply[afterReply.length - 1]).toMatchObject({
            attachments: [ATTACHMENT, ATTACHMENT_2],
        });
        h.emitNotification("item/completed", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: echo,
        });

        const items = userItems(cb.events);
        expect(new Set(items.map((i) => i.id))).toEqual(new Set(["native-two"]));
        expect(items[items.length - 1]).toMatchObject({
            attachments: [ATTACHMENT, ATTACHMENT_2],
        });
        await handle.close();
    });

    test("an unmatched early echo whose turn completes before the reply still ends with attachments", async () => {
        let resolveTurnStart!: (value: unknown) => void;
        const { cb, handle, h } = await start(
            () =>
                new Promise((resolve) => {
                    resolveTurnStart = resolve;
                }),
        );
        const sending = handle.sendPrompt("Fast turn", [IMAGE]);
        await Bun.sleep(5);
        h.emitNotification("turn/started", {
            threadId: "thr-pi",
            turn: { id: "turn-pi-1", status: "inProgress", items: [] },
        });
        h.emitNotification("item/started", {
            threadId: "thr-pi",
            turnId: "turn-pi-1",
            item: {
                type: "userMessage",
                id: "native-fast",
                content: [
                    { type: "text", text: "Fast turn", text_elements: [] },
                    { type: "localImage", path: "/private/store/sess-1/att-1.png" },
                ],
            },
        });
        h.emitNotification("turn/completed", {
            threadId: "thr-pi",
            turn: { id: "turn-pi-1", status: "completed", items: [] },
        });
        resolveTurnStart({ turn: { id: "turn-pi-1", status: "inProgress", items: [] } });
        await sending;

        const items = userItems(cb.events);
        expect(new Set(items.map((i) => i.id))).toEqual(new Set(["native-fast"]));
        expect(items[items.length - 1]).toMatchObject({
            text: "Fast turn",
            attachments: [ATTACHMENT],
        });
        await handle.close();
    });

    test("a queued prompt keeps its images", async () => {
        let turnCount = 0;
        const { cb, handle, h } = await start(() => {
            turnCount += 1;
            return { turn: { id: `turn-q-${turnCount}`, status: "inProgress", items: [] } };
        });
        await handle.sendPrompt("first");
        await handle.sendPrompt("second", [IMAGE]);
        expect(turnStartInputs(h).length).toBe(1);

        h.emitNotification("turn/completed", {
            threadId: "thr-pi",
            turn: { id: "turn-q-1", status: "completed", items: [] },
        });
        await Bun.sleep(10);
        expect(turnStartInputs(h)).toEqual([
            [{ type: "text", text: "first" }],
            [
                { type: "text", text: "second" },
                { type: "localImage", path: "/store/sess-1/att-1.png" },
            ],
        ]);
        const second = userItems(cb.events).filter((i) => i.turnId === "turn-q-2");
        expect(second.length).toBe(1);
        expect(second[0]).toMatchObject({ text: "second", attachments: [ATTACHMENT] });
        await handle.close();
    });

    test("a plain text prompt is unchanged", async () => {
        const { cb, handle, h } = await start();
        await handle.sendPrompt("just text");
        expect(turnStartInputs(h)).toEqual([[{ type: "text", text: "just text" }]]);
        const items = userItems(cb.events);
        expect(items.length).toBe(1);
        expect("attachments" in items[0]).toBe(false);
        await handle.close();
    });
});

describe("CodexAppServerDriver commands", () => {
    const THREAD = "thr-cmd";
    const UNSLOP = skill("unslop", "/skills/unslop/SKILL.md", { description: "Cut AI tells" });
    const COMPACT = {
        name: "compact",
        description: "Summarize the conversation to free up context",
        kind: "command",
    } as const;
    const REVIEW = {
        name: "review",
        description: "Review uncommitted changes",
        argumentHint: "[instructions]",
        kind: "command",
    } as const;

    function skill(
        name: string,
        path: string,
        extra: Record<string, unknown> = {},
    ): Record<string, unknown> {
        return {
            name,
            path,
            description: `${name} description`,
            enabled: true,
            scope: "user",
            pluginId: null,
            ...extra,
        };
    }

    function skillsReply(...skills: Array<Record<string, unknown>>): unknown {
        return { data: [{ cwd: "/repo/project", skills, errors: [] }] };
    }

    async function startSession(
        opts: {
            skillsList?: () => unknown;
            onRequest?: (method: string, params: unknown) => unknown;
            startCtx?: Partial<SdkDriverStartContext>;
            initTimeoutMs?: number;
            interruptTimeoutMs?: number;
            closeError?: Error;
        } = {},
    ) {
        let turnCount = 0;
        const rpcFactory = createFakeRpcFactory(
            (method, params) => {
                const answer = opts.onRequest?.(method, params);
                if (answer !== undefined) return answer;
                if (method === "thread/start") return { thread: { id: THREAD } };
                if (method === "turn/start") {
                    turnCount += 1;
                    return { turn: { id: `turn-${turnCount}`, status: "inProgress", items: [] } };
                }
                return {};
            },
            { skillsList: opts.skillsList, closeError: opts.closeError },
        );
        const driver = new CodexAppServerDriver({
            createRpcClient: rpcFactory.createRpcClient,
            resolveExecutable: () => "/usr/local/bin/codex",
            buildPath: () => "/usr/local/bin",
            initTimeoutMs: opts.initTimeoutMs,
            interruptTimeoutMs: opts.interruptTimeoutMs,
        });
        const cb = makeCallbacks();
        const handle = await driver.start(makeStartCtx(opts.startCtx), cb.callbacks);
        return { cb, handle, h: rpcFactory.getHarness() };
    }

    describe("list", () => {
        test("compact and review come first, then enabled skills with their shortest description", async () => {
            const { handle, h } = await startSession({
                skillsList: () =>
                    skillsReply(
                        skill("a", "/a", {
                            interface: { shortDescription: "from interface" },
                            shortDescription: "legacy",
                        }),
                        skill("b", "/b", { shortDescription: "legacy" }),
                        skill("off", "/off", { enabled: false }),
                        skill("review", "/review"),
                        UNSLOP,
                        skill("unslop", "/other/unslop"),
                    ),
            });
            expect(await handle.listCommands?.()).toEqual([
                COMPACT,
                REVIEW,
                { name: "a", description: "from interface", kind: "skill" },
                { name: "b", description: "legacy", kind: "skill" },
                { name: "unslop", description: "Cut AI tells", kind: "skill" },
            ]);
            const listed = h.requests.filter((r) => r.method === "skills/list");
            expect(listed.length).toBe(1);
            expect(listed[0]?.params).toEqual({ cwds: ["/repo/project"] });
            expect(listed[0]?.opts?.timeoutMs).toBeGreaterThan(9_000);
            expect(listed[0]?.opts?.timeoutMs).toBeLessThanOrEqual(10_000);
            assertValidSchema(
                listed[0]?.params,
                codexSchemasFixture.schemas["skills/list"],
                "skills/list",
            );
            await handle.close();
        });

        test("a skill whose name can't be typed as one command is left out", async () => {
            const { handle } = await startSession({
                skillsList: () =>
                    skillsReply(skill("two words", "/w"), skill("a/b", "/ab"), UNSLOP),
            });
            const names = (await handle.listCommands?.())?.map((c) => c.name);
            expect(names).toEqual(["compact", "review", "unslop"]);
            await handle.close();
        });

        test("a failed lookup still lists compact and review, and the next request asks again", async () => {
            let fail = true;
            const { handle } = await startSession({
                skillsList: () => {
                    if (fail) throw new Error("no skills today");
                    return skillsReply(UNSLOP);
                },
            });
            expect(await handle.listCommands?.()).toEqual([COMPACT, REVIEW]);
            fail = false;
            expect((await handle.listCommands?.())?.map((c) => c.name)).toEqual([
                "compact",
                "review",
                "unslop",
            ]);
            await handle.close();
        });

        test("skills/changed drops the list, and a failed refresh never falls back to it", async () => {
            let reply: () => unknown = () => skillsReply(UNSLOP);
            const { handle, h } = await startSession({ skillsList: () => reply() });
            expect((await handle.listCommands?.())?.length).toBe(3);

            reply = () => skillsReply(skill("fresh", "/fresh"));
            h.emitNotification("skills/changed", {});
            expect((await handle.listCommands?.())?.map((c) => c.name)).toEqual([
                "compact",
                "review",
                "fresh",
            ]);

            reply = () => {
                throw new Error("gone");
            };
            h.emitNotification("skills/changed", {});
            expect(await handle.listCommands?.()).toEqual([COMPACT, REVIEW]);
            await handle.close();
        });

        test("skills/changed during a lookup: the old reply is never listed", async () => {
            const lookups: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
            const { handle, h } = await startSession({
                skillsList: () => {
                    const lookup = Promise.withResolvers<unknown>();
                    lookups.push(lookup);
                    return lookup.promise;
                },
            });
            const listed = handle.listCommands?.();
            h.emitNotification("skills/changed", {});
            lookups[0]?.resolve(skillsReply(skill("stale", "/stale")));
            await Bun.sleep(1);
            expect(lookups.length).toBe(2);
            lookups[1]?.resolve(skillsReply(UNSLOP));
            expect((await listed)?.map((c) => c.name)).toEqual(["compact", "review", "unslop"]);
            await handle.close();
        });

        test("skills/changed during a lookup that then fails: the new list is still loaded", async () => {
            const first = Promise.withResolvers<unknown>();
            let calls = 0;
            const { handle, h } = await startSession({
                skillsList: () => {
                    calls += 1;
                    return calls === 1 ? first.promise : skillsReply(UNSLOP);
                },
            });
            const listed = handle.listCommands?.();
            h.emitNotification("skills/changed", {});
            first.reject(new Error("rescan interrupted"));
            expect((await listed)?.map((c) => c.name)).toEqual(["compact", "review", "unslop"]);
            await handle.close();
        });

        test("a pending lookup holds up neither the start nor an ordinary prompt", async () => {
            const { handle, h } = await startSession({ skillsList: () => new Promise(() => {}) });
            await handle.sendPrompt("hello");
            expect(rpcMethods(h)).toEqual(["initialize", "thread/start", "turn/start"]);
            await handle.close();
        });
    });

    function userItems(events: SdkStreamEvent[]) {
        return events.flatMap((e) =>
            e.type === "item.upsert" && e.item.kind === "user_message" ? [e.item] : [],
        );
    }

    async function caught(promise: Promise<unknown> | undefined): Promise<unknown> {
        try {
            await promise;
        } catch (err) {
            return err;
        }
        throw new Error("Expected a rejection");
    }

    describe("skills", () => {
        const IMAGE: SdkPromptImage = {
            id: "att-1",
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 1,
            file: "/store/att-1.png",
        };

        function echo(h: FakeRpcHarness, id: string, text: string, method = "item/started") {
            h.emitNotification(method, {
                threadId: THREAD,
                turnId: "turn-1",
                item: { type: "userMessage", id, content: [{ type: "text", text }] },
            });
        }

        test("validatePrompt refuses what can't run and passes what isn't known yet", async () => {
            const lookup = Promise.withResolvers<unknown>();
            const { handle } = await startSession({ skillsList: () => lookup.promise });
            expect(() => handle.validatePrompt?.("/nope")).not.toThrow();
            expect(() => handle.validatePrompt?.("/review", [IMAGE])).toThrow(
                new SdkDefinitivePreDeliveryError("/review can't take images"),
            );
            lookup.resolve(skillsReply(UNSLOP));
            await handle.listCommands?.();
            expect(() => handle.validatePrompt?.("/unslop x", [IMAGE])).not.toThrow();
            expect(() => handle.validatePrompt?.("/nope")).toThrow(
                new SdkDefinitivePreDeliveryError("Codex has no /nope command in SDK chat."),
            );
            await handle.close();
        });

        test("a skill goes out as a skill entry, its mention, then images", async () => {
            const { cb, handle, h } = await startSession({ skillsList: () => skillsReply(UNSLOP) });
            await handle.sendPrompt("/unslop fix this", [IMAGE]);
            const params = requestParams(h, "turn/start");
            expect(params).toMatchObject({
                input: [
                    { type: "skill", name: "unslop", path: "/skills/unslop/SKILL.md" },
                    { type: "text", text: "$unslop fix this" },
                    { type: "localImage", path: "/store/att-1.png" },
                ],
            });
            assertValidSchema(params, codexSchemasFixture.schemas["turn/start"], "skill turn");

            echo(h, "native-1", "$unslop fix this");
            echo(h, "native-1", "$unslop fix this", "item/completed");
            const items = userItems(cb.events);
            expect(new Set(items.map((i) => i.id)).size).toBe(1);
            expect(new Set(items.map((i) => i.text))).toEqual(new Set(["/unslop fix this"]));
            await handle.close();
        });

        test("an echo before the turn/start reply also shows what was typed", async () => {
            const reply = Promise.withResolvers<unknown>();
            const { cb, handle, h } = await startSession({
                skillsList: () => skillsReply(UNSLOP),
                onRequest: (method) => (method === "turn/start" ? reply.promise : undefined),
            });
            await handle.listCommands?.();
            const sent = handle.sendPrompt("/unslop");
            await Bun.sleep(1);
            echo(h, "native-1", "$unslop");
            reply.resolve({ turn: { id: "turn-1", status: "inProgress", items: [] } });
            await sent;
            echo(h, "native-1", "$unslop", "item/completed");
            const items = userItems(cb.events);
            expect(new Set(items.map((i) => i.id)).size).toBe(1);
            expect(new Set(items.map((i) => i.text))).toEqual(new Set(["/unslop"]));
            await handle.close();
        });

        test("a late echo with a steer pending: both messages keep their own text", async () => {
            const steer = Promise.withResolvers<unknown>();
            const { cb, handle, h } = await startSession({
                skillsList: () => skillsReply(UNSLOP),
                onRequest: (method) => (method === "turn/steer" ? steer.promise : undefined),
            });
            await handle.sendPrompt("/unslop fix this");
            const steered = handle.steerPrompt?.("and that");
            echo(h, "native-1", "$unslop fix this");
            echo(h, "native-2", "and that");
            steer.resolve({});
            await steered;
            const textById = new Map(userItems(cb.events).map((i) => [i.id, i.text]));
            expect([...textById.values()].sort()).toEqual(["/unslop fix this", "and that"]);
            await handle.close();
        });

        test("a steer waits until Codex repeats it", async () => {
            const { cb, handle, h } = await startSession();
            await handle.sendPrompt("fix this");
            echo(h, "native-1", "fix this");
            await handle.steerPrompt?.("and that");
            const steers = () => userItems(cb.events).filter((i) => i.text === "and that");
            expect(steers().map((i) => i.steer)).toEqual(["waiting"]);
            echo(h, "native-2", "and that");
            expect(steers().map((i) => i.steer)).toEqual(["waiting", "sent"]);
            expect(new Set(steers().map((i) => i.id)).size).toBe(1);
            expect(userItems(cb.events).find((i) => i.text === "fix this")?.steer).toBeUndefined();
            await handle.close();
        });

        test("a steer whose turn ended before Codex answered was not read", async () => {
            const reply = Promise.withResolvers<unknown>();
            const { cb, handle, h } = await startSession({
                onRequest: (method) => (method === "turn/steer" ? reply.promise : undefined),
            });
            await handle.sendPrompt("fix this");
            const steered = handle.steerPrompt?.("and that");
            reply.resolve({});
            h.emitNotification("turn/completed", {
                threadId: THREAD,
                turn: { id: "turn-1", status: "interrupted", items: [] },
            });
            await steered;
            const steers = userItems(cb.events).filter((i) => i.text === "and that");
            expect(steers.map((i) => i.steer)).toEqual(["unread"]);
            await handle.close();
        });

        test("an unloaded list is asked for once more, and the skill runs", async () => {
            let calls = 0;
            const { handle, h } = await startSession({
                skillsList: () => {
                    calls += 1;
                    if (calls === 1) throw new Error("not yet");
                    return skillsReply(UNSLOP);
                },
            });
            await Bun.sleep(1);
            await handle.sendPrompt("/unslop");
            expect(calls).toBe(2);
            expect(requestParams(h, "turn/start")).toMatchObject({
                input: [{ type: "skill" }, { type: "text", text: "$unslop" }],
            });
            await handle.close();
        });

        test("a send that joined a failing startup lookup still gets its own try", async () => {
            const first = Promise.withResolvers<unknown>();
            let calls = 0;
            const { handle, h } = await startSession({
                skillsList: () => {
                    calls += 1;
                    return calls === 1 ? first.promise : skillsReply(UNSLOP);
                },
            });
            const sent = handle.sendPrompt("/unslop");
            first.reject(new Error("not yet"));
            await sent;
            expect(calls).toBe(2);
            expect(rpcMethods(h).at(-1)).toBe("turn/start");
            await handle.close();
        });

        test("a list that still can't load refuses the prompt without sending it", async () => {
            const { handle, h } = await startSession({
                skillsList: () => {
                    throw new Error("broken");
                },
            });
            await Bun.sleep(1);
            const err = await caught(handle.sendPrompt("/unslop"));
            expect(err).toBeInstanceOf(SdkDefinitivePreDeliveryError);
            expect((err as Error).message).toBe("Couldn't load Codex skills");
            expect(rpcMethods(h)).not.toContain("turn/start");

            // The session is still usable.
            await handle.sendPrompt("hello");
            expect(rpcMethods(h)).toContain("turn/start");
            await handle.close();
        });

        test("skills/changed while a skill waits: the old path is never used", async () => {
            const lookups: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
            const { handle, h } = await startSession({
                skillsList: () => {
                    const lookup = Promise.withResolvers<unknown>();
                    lookups.push(lookup);
                    return lookup.promise;
                },
            });
            const sent = handle.sendPrompt("/unslop");
            h.emitNotification("skills/changed", {});
            lookups[0]?.resolve(skillsReply(skill("unslop", "/old")));
            await Bun.sleep(1);
            expect(rpcMethods(h)).not.toContain("turn/start");
            lookups[1]?.resolve(skillsReply(skill("unslop", "/new")));
            await sent;
            expect(requestParams(h, "turn/start")).toMatchObject({
                input: [{ type: "skill", name: "unslop", path: "/new" }, {}],
            });
            await handle.close();
        });

        test("a change that lands just after the lookup: the refreshed list is used", async () => {
            for (let ticks = 0; ticks < 20; ticks += 1) {
                const lookups: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
                const { handle, h } = await startSession({
                    skillsList: () => {
                        const lookup = Promise.withResolvers<unknown>();
                        lookups.push(lookup);
                        return lookup.promise;
                    },
                });
                let listSettled = false;
                const listed = handle.listCommands?.().finally(() => {
                    listSettled = true;
                });
                const sent = handle.sendPrompt("/unslop");
                lookups[0]?.resolve(skillsReply(skill("unslop", "/old", { description: "old" })));
                for (let i = 0; i < ticks; i += 1) await Promise.resolve();
                const sentBeforeChange = rpcMethods(h).includes("turn/start");
                h.emitNotification("skills/changed", {});
                // A list already built may take a few ticks more to reach its caller.
                for (let i = 0; i < 5; i += 1) await Promise.resolve();
                const listedBeforeChange = listSettled;
                await Bun.sleep(1);
                lookups[1]?.resolve(skillsReply(skill("unslop", "/new", { description: "new" })));
                await sent;
                expect((await listed)?.at(-1)).toMatchObject({
                    name: "unslop",
                    description: listedBeforeChange ? "old" : "new",
                });
                expect(h.requests.filter((r) => r.method === "turn/start").length).toBe(1);
                expect(requestParams(h, "turn/start")).toMatchObject({
                    input: [{ path: sentBeforeChange ? "/old" : "/new" }, {}],
                });
                await handle.close();
            }
        });

        test("text led by a root directory is a skill only if one has that name", async () => {
            let reply: () => unknown = () => skillsReply(skill("run", "/run-skill"));
            const { handle, h } = await startSession({ skillsList: () => reply() });
            await handle.sendPrompt("/run the tests");
            expect(requestParams(h, "turn/start", 0)).toMatchObject({
                input: [{ type: "skill", name: "run" }, { text: "$run the tests" }],
            });
            turnCompleted(h, "turn-1");
            await handle.sendPrompt("/tmp is full");
            turnCompleted(h, "turn-2");
            h.emitNotification("skills/changed", {});
            reply = () => {
                throw new Error("broken");
            };
            await handle.sendPrompt("/tmp is still full");
            turnCompleted(h, "turn-3");
            // It was a skill when last seen, so it isn't quietly sent as text.
            expect((await caught(handle.sendPrompt("/run the tests"))) as Error).toEqual(
                new SdkDefinitivePreDeliveryError("Couldn't load Codex skills"),
            );
            const inputs = h.requests
                .filter((r) => r.method === "turn/start")
                .map((r) => (r.params as { input: unknown }).input);
            expect(inputs.slice(1)).toEqual([
                [{ type: "text", text: "/tmp is full" }],
                [{ type: "text", text: "/tmp is still full" }],
            ]);
            await handle.close();
        });

        test("closing while a skill waits for the list sends nothing", async () => {
            const lookup = Promise.withResolvers<unknown>();
            const { handle, h } = await startSession({ skillsList: () => lookup.promise });
            const sent = caught(handle.sendPrompt("/unslop"));
            await handle.close();
            lookup.resolve(skillsReply(UNSLOP));
            expect(await sent).toBeInstanceOf(SdkDefinitivePreDeliveryError);
            expect(rpcMethods(h)).not.toContain("turn/start");
        });
    });

    function notify(h: FakeRpcHarness, method: string, params: Record<string, unknown>) {
        h.emitNotification(method, { threadId: THREAD, ...params });
    }

    function turnStarted(h: FakeRpcHarness, id: string, rootTurnId: string | null = id) {
        notify(h, "turn/started", { turn: { id, rootTurnId, status: "inProgress", items: [] } });
    }

    function turnCompleted(h: FakeRpcHarness, id: string, status = "completed") {
        notify(h, "turn/completed", { turn: { id, status, items: [] } });
    }

    function itemEvent(
        h: FakeRpcHarness,
        phase: "started" | "completed",
        turnId: string,
        item: Record<string, unknown>,
    ) {
        notify(h, `item/${phase}`, { turnId, item });
    }

    function tokenUsage(h: FakeRpcHarness, turnId: string, total: number, last: number) {
        const count = (inputTokens: number) => ({
            inputTokens,
            cachedInputTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: inputTokens,
        });
        notify(h, "thread/tokenUsage/updated", {
            turnId,
            tokenUsage: { total: count(total), last: count(last), modelContextWindow: 200_000 },
        });
    }

    function assistantTexts(events: SdkStreamEvent[]): string[] {
        return events.flatMap((e) =>
            e.type === "item.upsert" && e.item.kind === "assistant_message" ? [e.item.text] : [],
        );
    }

    /** The final text of each assistant row, by item id. */
    function assistantRows(events: SdkStreamEvent[]): string[] {
        const rows = new Map<string, string>();
        for (const e of events) {
            if (e.type === "item.upsert" && e.item.kind === "assistant_message") {
                rows.set(e.item.id, e.item.text);
            }
        }
        return [...rows.values()];
    }

    function ofType<T extends SdkStreamEvent["type"]>(events: SdkStreamEvent[], type: T) {
        return events.filter((e): e is Extract<SdkStreamEvent, { type: T }> => e.type === type);
    }

    /** Whether `promise` has settled by now, one macrotask later. */
    async function isSettled(promise: Promise<unknown>): Promise<boolean> {
        let settled = false;
        const mark = () => {
            settled = true;
        };
        promise.then(mark, mark);
        await Bun.sleep(1);
        return settled;
    }

    describe("compact", () => {
        const COMPACTION = { type: "contextCompaction", id: "item-compact" };

        /** The recorded order of a compact, from `turn/started` on. */
        function playCompact(
            h: FakeRpcHarness,
            opts: { status?: string; tokens?: boolean; turnId?: string } = {},
        ) {
            const turnId = opts.turnId ?? "T";
            turnStarted(h, turnId);
            itemEvent(h, "started", turnId, COMPACTION);
            if (opts.tokens !== false) tokenUsage(h, turnId, 5_000, 1_200);
            itemEvent(h, "completed", turnId, COMPACTION);
            turnCompleted(h, turnId, opts.status);
        }

        /** Sends `/compact` and waits until Codex has the request; `sent` is still pending. */
        async function requestCompact({
            handle,
            h,
        }: Pick<Awaited<ReturnType<typeof startSession>>, "handle" | "h">) {
            const sent = handle.sendPrompt("/compact");
            expect(await isSettled(sent)).toBe(false);
            expect(rpcMethods(h).at(-1)).toBe("thread/compact/start");
            return { sent };
        }

        test("resolves once the turn has started, and shows the typed text and the outcome", async () => {
            const { cb, handle, h } = await startSession();
            const sent = handle.sendPrompt("/compact");
            expect(await isSettled(sent)).toBe(false);
            const params = requestParams(h, "thread/compact/start");
            expect(params).toEqual({ threadId: THREAD });
            assertValidSchema(
                params,
                codexSchemasFixture.schemas["thread/compact/start"],
                "thread/compact/start",
            );

            turnStarted(h, "T");
            await sent;
            expect(ofType(cb.events, "turn.started").map((e) => e.turnId)).toEqual(["T"]);
            expect(userItems(cb.events)).toMatchObject([{ turnId: "T", text: "/compact" }]);
            expect(assistantTexts(cb.events)).toEqual([]);

            itemEvent(h, "started", "T", COMPACTION);
            itemEvent(h, "completed", "T", COMPACTION);
            expect(assistantTexts(cb.events)).toEqual([]);
            turnCompleted(h, "T");
            expect(assistantTexts(cb.events)).toEqual(["Conversation compacted"]);
            const types = cb.events.map((e) => e.type);
            expect(types.lastIndexOf("item.upsert")).toBeLessThan(types.indexOf("turn.completed"));
            expect(ofType(cb.events, "turn.completed")).toMatchObject([
                { turnId: "T", status: "completed" },
            ]);

            await handle.sendPrompt("next");
            expect(rpcMethods(h).at(-1)).toBe("turn/start");
            await handle.close();
        });

        test("the chat's current settings reach the thread before the compact", async () => {
            const { handle, h } = await startSession();
            const switched = handle.setConfig?.({ model: "gpt-6.2-mini", sandbox: "read-only" });
            const { sent } = await requestCompact({ handle, h });
            await switched;
            expect(rpcMethods(h).slice(-2)).toEqual([
                "thread/settings/update",
                "thread/compact/start",
            ]);
            expect(requestParams(h, "thread/settings/update")).toMatchObject({
                threadId: THREAD,
                model: "gpt-6.2-mini",
                effort: "high",
                sandboxPolicy: { type: "readOnly" },
            });
            playCompact(h);
            await sent;
            await handle.close();
        });

        test("a failed settings update doesn't stop the compact", async () => {
            for (const failure of [new JsonRpcError(-32601, "no"), new Error("timed out")]) {
                const { cb, handle, h } = await startSession({
                    onRequest: (method) => {
                        if (method === "thread/settings/update") throw failure;
                        return undefined;
                    },
                });
                const { sent } = await requestCompact({ handle, h });
                expect(rpcMethods(h)).toContain("thread/settings/update");
                playCompact(h);
                await sent;
                expect(assistantTexts(cb.events)).toEqual(["Conversation compacted"]);
                await handle.close();
            }
        });

        test("a session that ends during the settings update never sends the compact", async () => {
            const update = Promise.withResolvers<unknown>();
            const { handle, h } = await startSession({
                onRequest: (method) =>
                    method === "thread/settings/update" ? update.promise : undefined,
            });
            const sent = caught(handle.sendPrompt("/compact"));
            expect(await isSettled(sent)).toBe(false);
            expect(rpcMethods(h).at(-1)).toBe("thread/settings/update");
            const closing = handle.close();
            update.reject(new Error("closed"));
            expect(await sent).toBeInstanceOf(SdkDefinitivePreDeliveryError);
            await closing;
            expect(rpcMethods(h)).not.toContain("thread/compact/start");
        });

        test("the reply and the whole turn may arrive in one read", async () => {
            const reply = Promise.withResolvers<unknown>();
            const { cb, handle, h } = await startSession({
                onRequest: (method) =>
                    method === "thread/compact/start" ? reply.promise : undefined,
            });
            const { sent } = await requestCompact({ handle, h });
            reply.resolve({});
            playCompact(h);
            await sent;
            expect(userItems(cb.events).length).toBe(1);
            expect(assistantTexts(cb.events)).toEqual(["Conversation compacted"]);
            expect(ofType(cb.events, "turn.completed").length).toBe(1);
            await handle.sendPrompt("next");
            expect(rpcMethods(h).at(-1)).toBe("turn/start");
            await handle.close();
        });

        test("nothing claims success after a failed or interrupted compact", async () => {
            for (const status of ["failed", "interrupted"]) {
                const { cb, handle, h } = await startSession();
                const { sent } = await requestCompact({ handle, h });
                playCompact(h, { status, tokens: false });
                await sent;
                expect(assistantTexts(cb.events)).toEqual([]);
                expect(ofType(cb.events, "turn.completed")).toMatchObject([{ status }]);
                expect(ofType(cb.events, "session.usage")).toEqual([]);
                await handle.close();
            }
        });

        test("Codex compacting on its own during a turn stays invisible", async () => {
            const { cb, handle, h } = await startSession();
            await handle.sendPrompt("long work");
            itemEvent(h, "started", "turn-1", COMPACTION);
            itemEvent(h, "completed", "turn-1", COMPACTION);
            turnCompleted(h, "turn-1");
            expect(assistantTexts(cb.events)).toEqual([]);
            await handle.close();
        });

        test("the context size after a compact is published, or 0 when Codex reports none", async () => {
            const { cb, handle, h } = await startSession();
            await handle.sendPrompt("work");
            tokenUsage(h, "turn-1", 4_000, 4_000);
            turnCompleted(h, "turn-1");

            const first = await requestCompact({ handle, h });
            playCompact(h);
            await first.sent;
            expect(ofType(cb.events, "session.usage").at(-1)?.usage).toMatchObject({
                inputTokens: 5_000,
                contextTokens: 1_200,
                contextWindowTokens: 200_000,
            });

            const second = await requestCompact({ handle, h });
            playCompact(h, { turnId: "T2", tokens: false });
            await second.sent;
            expect(ofType(cb.events, "session.usage").at(-1)?.usage).toMatchObject({
                inputTokens: 5_000,
                contextTokens: 0,
                contextWindowTokens: 200_000,
            });
            await handle.close();
        });

        test("a refusal is definitive, a transport failure is not", async () => {
            for (const [failure, definitive] of [
                [new JsonRpcError(-32600, "nothing to compact"), true],
                [new Error("broken pipe"), false],
            ] as const) {
                const { cb, handle, h } = await startSession({
                    onRequest: (method) => {
                        if (method === "thread/compact/start") throw failure;
                        return undefined;
                    },
                });
                const err = await caught(handle.sendPrompt("/compact"));
                expect(err instanceof SdkDefinitivePreDeliveryError).toBe(definitive);
                expect((err as Error).message).toBe(failure.message);
                expect(cb.events.some((e) => e.type === "turn.started")).toBe(false);
                await handle.sendPrompt("next");
                expect(rpcMethods(h).at(-1)).toBe("turn/start");
                await handle.close();
            }
        });

        test("Stop during a slow start interrupts once the turn has an id, or times out", async () => {
            const { handle, h } = await startSession({ interruptTimeoutMs: 40 });
            const sent = handle.sendPrompt("/compact");
            await expectRejects(
                handle.interrupt(),
                "Codex interrupt timed out after 40ms while turn was starting",
            );
            const stopped = handle.interrupt();
            turnStarted(h, "T");
            await Promise.all([sent, stopped]);
            expect(requestParams(h, "turn/interrupt")).toEqual({ threadId: THREAD, turnId: "T" });
            await handle.close();
        });

        test("exit, close and force stop settle a compact that never started", async () => {
            const endings: Array<
                (s: Awaited<ReturnType<typeof startSession>>) => Promise<void> | undefined
            > = [
                ({ h }) => {
                    h.triggerExit({ exitCode: 1, stderrTail: "", error: "crashed" });
                    return undefined;
                },
                ({ handle }) => handle.close(),
                ({ handle }) => handle.interrupt({ force: true }),
            ];
            for (const end of endings) {
                const session = await startSession();
                const sent = caught(session.handle.sendPrompt("/compact"));
                expect(await isSettled(sent)).toBe(false);
                await end(session);
                const err = await sent;
                expect(err).toBeInstanceOf(Error);
                expect(err).not.toBeInstanceOf(SdkDefinitivePreDeliveryError);
            }
        });

        test("a force stop that fails still settles a compact that never started", async () => {
            const { handle } = await startSession({ closeError: new Error("kill failed") });
            const sent = caught(handle.sendPrompt("/compact"));
            expect(await isSettled(sent)).toBe(false);
            await expectRejects(handle.interrupt({ force: true }), "kill failed");
            expect(await isSettled(sent)).toBe(true);
            expect(await sent).not.toBeInstanceOf(SdkDefinitivePreDeliveryError);
        });
    });

    describe("review", () => {
        const WORKSPACE = {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
            excludeSlashTmp: false,
            excludeTmpdirEnvVar: false,
        };
        const READ_ONLY = { type: "readOnly", networkAccess: false };
        const REPORTED = {
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            sandboxPolicy: WORKSPACE,
        };
        const PROMPT = "Review the current code changes";
        const REVIEW_REPLY = { turn: { id: "R", status: "inProgress", items: [] } };

        function settingsUpdated(h: FakeRpcHarness, settings: Record<string, unknown>) {
            notify(h, "thread/settings/updated", { threadSettings: { ...REPORTED, ...settings } });
        }

        /** A session on Codex's own terms: full settings from `thread/start`, and `R` for a review. */
        async function startReviewSession(
            opts: Omit<NonNullable<Parameters<typeof startSession>[0]>, "skillsList"> & {
                thread?: Record<string, unknown>;
            } = {},
        ) {
            return startSession({
                ...opts,
                onRequest: (method, params) => {
                    const answer = opts.onRequest?.(method, params);
                    if (answer !== undefined) return answer;
                    if (method === "thread/start" || method === "thread/resume") {
                        const { sandboxPolicy, ...rest } = REPORTED;
                        return {
                            thread: { id: THREAD },
                            ...rest,
                            sandbox: sandboxPolicy,
                            ...opts.thread,
                        };
                    }
                    return method === "review/start" ? REVIEW_REPLY : undefined;
                },
            });
        }

        function entered(h: FakeRpcHarness) {
            const item = { type: "enteredReviewMode", id: "enter", review: "changes" };
            itemEvent(h, "started", "R", item);
            itemEvent(h, "completed", "R", item);
        }

        /** Everything between the start of a review and its completion, in the recorded order. */
        function playReviewWork(h: FakeRpcHarness, finalText = "Looks good") {
            const prompt = {
                type: "userMessage",
                id: "codex-prompt",
                content: [{ type: "text", text: PROMPT }],
            };
            itemEvent(h, "started", "R", prompt);
            itemEvent(h, "completed", "R", prompt);
            itemEvent(h, "started", "R", { type: "agentMessage", id: "raw", text: "" });
            notify(h, "item/agentMessage/delta", {
                turnId: "R",
                itemId: "raw",
                delta: '{"findings":[]}',
            });
            const exited = { type: "exitedReviewMode", id: "exit", review: finalText };
            itemEvent(h, "started", "R", exited);
            itemEvent(h, "completed", "R", exited);
            const answer = { type: "agentMessage", id: "answer", text: finalText };
            itemEvent(h, "started", "R", answer);
            itemEvent(h, "completed", "R", answer);
        }

        describe("access", () => {
            test("the chat's settings are applied before the review starts", async () => {
                const { handle, h } = await startReviewSession();
                await handle.sendPrompt("/review");
                expect(rpcMethods(h).slice(-2)).toEqual(["thread/settings/update", "review/start"]);
                const params = requestParams(h, "thread/settings/update");
                expect(params).toEqual({
                    threadId: THREAD,
                    model: "gpt-6.2",
                    effort: "high",
                    approvalPolicy: "on-request",
                    approvalsReviewer: "user",
                    sandboxPolicy: WORKSPACE,
                });
                assertValidSchema(
                    params,
                    codexSchemasFixture.schemas["thread/settings/update"],
                    "thread/settings/update",
                );
                await handle.close();
            });

            test("a narrower sandbox chosen before /review is sent, one chosen after it applies later", async () => {
                const { cb, handle, h } = await startReviewSession({
                    onRequest: (method) => (method === "review/start" ? REVIEW_REPLY : undefined),
                });
                const before = handle.setConfig?.({ sandbox: "read-only" });
                const sent = handle.sendPrompt("/review");
                const after = handle.setConfig?.({ sandbox: "danger-full-access" });
                await before;
                await Bun.sleep(1);
                expect(requestParams(h, "thread/settings/update")).toMatchObject({
                    sandboxPolicy: { type: "readOnly" },
                });
                expect(rpcMethods(h)).not.toContain("review/start");
                expect(ofType(cb.events, "session.config").at(-1)?.config.sandbox).toBe(
                    "read-only",
                );
                settingsUpdated(h, { sandboxPolicy: READ_ONLY });
                await Promise.all([sent, after]);
                expect(rpcMethods(h).at(-1)).toBe("review/start");
                expect(ofType(cb.events, "session.config").at(-1)?.config.sandbox).toBe(
                    "danger-full-access",
                );
                await handle.close();
            });

            test("a setting change is not held up by the review's reply", async () => {
                const { handle, h } = await startReviewSession({
                    onRequest: (method) =>
                        method === "review/start" ? new Promise(() => {}) : undefined,
                });
                const sent = handle.sendPrompt("/review");
                await handle.setConfig?.({ approvalPolicy: "never" });
                expect(rpcMethods(h).at(-1)).toBe("review/start");
                entered(h);
                await sent;
                await handle.close();
            });

            test("an inherited on-request policy is sent, with the user as reviewer", async () => {
                const { handle, h } = await startReviewSession({
                    startCtx: { agentOptions: { type: "codex" }, resumeNativeSessionId: THREAD },
                    thread: { approvalsReviewer: "auto_review" },
                });
                const sent = handle.sendPrompt("/review");
                await Bun.sleep(1);
                expect(requestParams(h, "thread/settings/update")).toMatchObject({
                    approvalPolicy: "on-request",
                    approvalsReviewer: "user",
                });
                expect(rpcMethods(h)).not.toContain("review/start");
                settingsUpdated(h, {});
                await sent;
                expect(rpcMethods(h).at(-1)).toBe("review/start");
                await handle.close();
            });

            test("the sandbox may be reported before the update's reply", async () => {
                const reply = Promise.withResolvers<unknown>();
                const { handle, h } = await startReviewSession({
                    thread: { sandbox: { type: "dangerFullAccess" } },
                    onRequest: (method) =>
                        method === "thread/settings/update" ? reply.promise : undefined,
                });
                await handle.setConfig?.({ sandbox: "read-only" });
                const sent = handle.sendPrompt("/review");
                await Bun.sleep(1);
                settingsUpdated(h, { sandboxPolicy: READ_ONLY });
                expect(await isSettled(sent)).toBe(false);
                expect(rpcMethods(h)).not.toContain("review/start");
                reply.resolve({});
                await sent;
                await handle.close();
            });

            test("a bare report that says the same needs no notification", async () => {
                const { handle, h } = await startReviewSession({
                    thread: { sandbox: { type: "workspaceWrite" } },
                });
                await handle.sendPrompt("/review");
                expect(rpcMethods(h).at(-1)).toBe("review/start");
                await handle.close();
            });

            test("settings Codex reports differently, or never, refuse the review", async () => {
                const cases: Array<[Record<string, unknown> | null, string]> = [
                    [{ sandboxPolicy: { type: "readOnly", networkAccess: true } }, "read-only"],
                    [
                        { sandboxPolicy: { ...WORKSPACE, writableRoots: ["/elsewhere"] } },
                        "workspace-write",
                    ],
                    [{ sandboxPolicy: READ_ONLY, approvalPolicy: "never" }, "read-only"],
                    [{ sandboxPolicy: READ_ONLY, approvalsReviewer: "auto_review" }, "read-only"],
                    [null, "read-only"],
                ];
                for (const [report, sandbox] of cases) {
                    const { cb, handle, h } = await startReviewSession({
                        initTimeoutMs: 30,
                        thread: { sandbox: { type: "dangerFullAccess" } },
                        onRequest: (method) =>
                            method === "config/read" ? { config: {} } : undefined,
                    });
                    await handle.setConfig?.({ sandbox });
                    const refused = caught(handle.sendPrompt("/review"));
                    await Bun.sleep(1);
                    if (report) settingsUpdated(h, report);
                    expect(await refused).toBeInstanceOf(SdkDefinitivePreDeliveryError);
                    expect(rpcMethods(h)).not.toContain("review/start");
                    expect(cb.events.some((e) => e.type === "turn.started")).toBe(false);
                    await handle.close();
                }
            });

            test("a settings update that fails refuses the review and leaves the session usable", async () => {
                for (const failure of [
                    new JsonRpcError(-32601, "unknown method"),
                    new Error('JSON-RPC request "thread/settings/update" timed out after 20000ms'),
                ]) {
                    const { handle, h } = await startReviewSession({
                        onRequest: (method) => {
                            if (method === "thread/settings/update") throw failure;
                            return undefined;
                        },
                    });
                    const err = await caught(handle.sendPrompt("/review"));
                    expect(err).toBeInstanceOf(SdkDefinitivePreDeliveryError);
                    expect(rpcMethods(h)).not.toContain("review/start");
                    await handle.setConfig?.({ sandbox: "read-only" });
                    await handle.sendPrompt("hello");
                    expect(requestParams(h, "turn/start")).toMatchObject({
                        sandboxPolicy: { type: "readOnly" },
                    });
                    await handle.close();
                }
            });

            test("an effort the thread took, or may have taken, can't be reset after a refused review", async () => {
                for (const [failing, failure] of [
                    ["review/start", new JsonRpcError(-32600, "not a repository")],
                    ["thread/settings/update", new Error("timed out")],
                ] as const) {
                    const { handle } = await startReviewSession({
                        startCtx: { agentOptions: { type: "codex" } },
                        onRequest: (method) => {
                            if (method === failing) throw failure;
                            return undefined;
                        },
                    });
                    await handle.setConfig?.({ effort: "low" });
                    expect(await caught(handle.sendPrompt("/review"))).toBeInstanceOf(
                        SdkDefinitivePreDeliveryError,
                    );
                    const err = await caught(handle.setConfig?.({ effort: "" }));
                    expect((err as Error).message).toContain("Cannot reset Codex reasoningEffort");
                    await handle.close();
                }
            });
        });

        describe("turn", () => {
            test("reviews uncommitted changes, or follows the typed instructions", async () => {
                for (const [text, target] of [
                    ["/review", { type: "uncommittedChanges" }],
                    ["/review focus on auth", { type: "custom", instructions: "focus on auth" }],
                ] as const) {
                    const { handle, h } = await startReviewSession();
                    await handle.sendPrompt(text);
                    const params = requestParams(h, "review/start");
                    expect(params).toEqual({ threadId: THREAD, target });
                    assertValidSchema(
                        params,
                        codexSchemasFixture.schemas["review/start"],
                        "review/start",
                    );
                    await handle.close();
                }
            });

            /** One turn `R`, the typed text, the final answer once, and nothing of Codex's own. */
            async function expectOneCleanTurn(
                { cb, handle, h }: Awaited<ReturnType<typeof startReviewSession>>,
                text: string,
            ) {
                expect(ofType(cb.events, "turn.started").map((e) => e.turnId)).toEqual(["R"]);
                expect(ofType(cb.events, "turn.completed").map((e) => e.turnId)).toEqual(["R"]);
                expect(userItems(cb.events)).toMatchObject([{ turnId: "R", text }]);
                expect(assistantRows(cb.events)).toEqual(["Looks good"]);
                expect(ofType(cb.events, "item.delta")).toEqual([]);
                await handle.sendPrompt("next");
                expect(rpcMethods(h).at(-1)).toBe("turn/start");
                await handle.close();
            }

            test("the reply first, then the review", async () => {
                const session = await startReviewSession();
                const { handle, h } = session;
                await handle.sendPrompt("/review focus on auth");
                entered(h);
                turnStarted(h, "X", "R");
                playReviewWork(h);
                turnCompleted(h, "R");
                await expectOneCleanTurn(session, "/review focus on auth");
            });

            test("items, turn/started, or the whole review before the reply", async () => {
                const scripts: Array<(h: FakeRpcHarness, reply: () => void) => void> = [
                    (h, reply) => {
                        entered(h);
                        reply();
                        turnStarted(h, "X", "R");
                        playReviewWork(h);
                        turnCompleted(h, "R");
                    },
                    (h, reply) => {
                        turnStarted(h, "X", "R");
                        reply();
                        entered(h);
                        playReviewWork(h);
                        turnCompleted(h, "R");
                    },
                    (h, reply) => {
                        entered(h);
                        turnStarted(h, "X", "R");
                        playReviewWork(h);
                        turnCompleted(h, "R");
                        reply();
                    },
                ];
                for (const script of scripts) {
                    const reply = Promise.withResolvers<unknown>();
                    const session = await startReviewSession({
                        onRequest: (method) =>
                            method === "review/start" ? reply.promise : undefined,
                    });
                    const sent = session.handle.sendPrompt("/review");
                    await Bun.sleep(1);
                    script(session.h, () => reply.resolve(REVIEW_REPLY));
                    await sent;
                    await Bun.sleep(1);
                    await expectOneCleanTurn(session, "/review");
                }
            });

            test("the review's first item alone starts the turn; a reply that never comes is not missed", async () => {
                const session = await startReviewSession({
                    onRequest: (method) =>
                        method === "review/start" ? new Promise(() => {}) : undefined,
                });
                const { cb, handle, h } = session;
                const sent = handle.sendPrompt("/review");
                await Bun.sleep(1);
                entered(h);
                expect(ofType(cb.events, "turn.started").length).toBe(1);
                expect(userItems(cb.events)).toMatchObject([{ text: "/review" }]);
                await sent;
                turnStarted(h, "X", "R");
                playReviewWork(h);
                turnCompleted(h, "R");
                await expectOneCleanTurn(session, "/review");
            });

            test("turn/started without a root id waits for the reply to name the turn", async () => {
                const reply = Promise.withResolvers<unknown>();
                const session = await startReviewSession({
                    onRequest: (method) => (method === "review/start" ? reply.promise : undefined),
                });
                const { cb, handle, h } = session;
                const sent = handle.sendPrompt("/review");
                await Bun.sleep(1);
                turnStarted(h, "X", null);
                expect(ofType(cb.events, "turn.started")).toEqual([]);
                reply.resolve(REVIEW_REPLY);
                await sent;
                await handle.interrupt();
                expect(requestParams(h, "turn/interrupt")).toMatchObject({ turnId: "X" });
                playReviewWork(h);
                turnCompleted(h, "R");
                await expectOneCleanTurn(session, "/review");
            });

            test("an approval request during a review opens on the review's turn", async () => {
                const { cb, handle, h } = await startReviewSession();
                await handle.sendPrompt("/review");
                turnStarted(h, "X", "R");
                h.sendServerRequest(7, "item/commandExecution/requestApproval", {
                    threadId: THREAD,
                    turnId: "X",
                    itemId: "cmd-1",
                    command: "git diff",
                });
                expect(lastOpenedRequest(cb.events)).toMatchObject({ turnId: "R" });
                await handle.close();
            });

            test("force stop settles the review as interrupted", async () => {
                const { cb, handle, h } = await startReviewSession();
                await handle.sendPrompt("/review");
                turnStarted(h, "X", "R");
                await handle.interrupt({ force: true });
                expect(ofType(cb.events, "turn.completed")).toMatchObject([
                    { turnId: "R", status: "interrupted" },
                ]);
            });
        });

        describe("delivery", () => {
            test("a refusal is definitive; a lost reply is not; evidence of the review is success", async () => {
                const reply = () => Promise.withResolvers<unknown>();
                const start = async (gate: ReturnType<typeof reply>) =>
                    startReviewSession({
                        onRequest: (method) =>
                            method === "review/start" ? gate.promise : undefined,
                    });

                for (const [failure, definitive] of [
                    [new JsonRpcError(-32600, "not a repository"), true],
                    [new Error("timed out"), false],
                ] as const) {
                    const gate = reply();
                    const { handle } = await start(gate);
                    const sent = caught(handle.sendPrompt("/review"));
                    gate.reject(failure);
                    expect((await sent) instanceof SdkDefinitivePreDeliveryError).toBe(definitive);
                    await handle.close();
                }

                const gate = reply();
                const { handle, h } = await start(gate);
                const sent = handle.sendPrompt("/review");
                await Bun.sleep(1);
                gate.reject(new Error("timed out"));
                entered(h);
                await sent;
                await handle.close();
            });

            describe("a review Codex hasn't answered in time", () => {
                async function startUnanswered() {
                    const reply = Promise.withResolvers<unknown>();
                    const session = await startReviewSession({
                        initTimeoutMs: 20,
                        onRequest: (method) =>
                            method === "review/start" ? reply.promise : undefined,
                    });
                    const err = await caught(session.handle.sendPrompt("/review"));
                    expect(err).not.toBeInstanceOf(SdkDefinitivePreDeliveryError);
                    expect((err as Error).message).toContain("timed out after 20ms");
                    return { ...session, reply };
                }

                test("holds back other prompts, and is still recognised when it starts", async () => {
                    const { cb, handle, h } = await startUnanswered();
                    for (const text of ["hello", "/compact", "/review"]) {
                        const err = await caught(handle.sendPrompt(text));
                        expect(err).toBeInstanceOf(SdkDefinitivePreDeliveryError);
                        expect((err as Error).message).toBe(
                            "Codex hasn't answered the last /review yet",
                        );
                    }
                    expect(handle.steeringPaused?.()).toBe(false);
                    expect(rpcMethods(h).at(-1)).toBe("review/start");

                    turnStarted(h, "X", "R");
                    playReviewWork(h);
                    turnCompleted(h, "R");
                    expect(ofType(cb.events, "turn.started").map((e) => e.turnId)).toEqual(["R"]);
                    expect(ofType(cb.events, "turn.completed").map((e) => e.turnId)).toEqual(["R"]);
                    expect(userItems(cb.events)).toMatchObject([{ text: "/review" }]);
                    await handle.sendPrompt("next");
                    expect(rpcMethods(h).at(-1)).toBe("turn/start");
                    await handle.close();
                });

                test("Stop still reaches it, whether pressed before or after the deadline", async () => {
                    const reply = Promise.withResolvers<unknown>();
                    const { handle, h } = await startReviewSession({
                        initTimeoutMs: 20,
                        onRequest: (method) =>
                            method === "review/start" ? reply.promise : undefined,
                    });
                    const sent = caught(handle.sendPrompt("/review"));
                    const before = handle.interrupt();
                    await sent;
                    const after = handle.interrupt();
                    expect(await isSettled(Promise.race([before, after]))).toBe(false);
                    turnStarted(h, "X", "R");
                    await Promise.all([before, after]);
                    const stops = h.requests.filter((r) => r.method === "turn/interrupt");
                    expect(stops.map((r) => r.params)).toEqual([
                        { threadId: THREAD, turnId: "X" },
                        { threadId: THREAD, turnId: "X" },
                    ]);
                    await handle.close();
                });

                test("Stop has nothing to do once it is refused", async () => {
                    const { handle, h, reply } = await startUnanswered();
                    const stopped = handle.interrupt();
                    expect(await isSettled(stopped)).toBe(false);
                    reply.reject(new JsonRpcError(-32600, "not a repository"));
                    await stopped;
                    expect(rpcMethods(h)).not.toContain("turn/interrupt");
                    await handle.close();
                });

                test("a late reply starts its turn, a late refusal frees the session", async () => {
                    const accepted = await startUnanswered();
                    accepted.reply.resolve(REVIEW_REPLY);
                    await Bun.sleep(1);
                    expect(ofType(accepted.cb.events, "turn.started").length).toBe(1);
                    await accepted.handle.close();

                    const refused = await startUnanswered();
                    refused.reply.reject(new JsonRpcError(-32600, "not a repository"));
                    await Bun.sleep(1);
                    await refused.handle.sendPrompt("next");
                    expect(rpcMethods(refused.h).at(-1)).toBe("turn/start");
                    await refused.handle.close();
                });
            });

            test("exit, close and force stop settle a review that never started", async () => {
                const endings: Array<
                    (s: Awaited<ReturnType<typeof startSession>>) => Promise<void> | undefined
                > = [
                    ({ h }) => {
                        h.triggerExit({ exitCode: 1, stderrTail: "", error: "crashed" });
                        return undefined;
                    },
                    ({ handle }) => handle.close(),
                    ({ handle }) => handle.interrupt({ force: true }),
                ];
                for (const stage of ["thread/settings/update", "review/start"]) {
                    for (const end of endings) {
                        const session = await startReviewSession({
                            // Settings accepted but never reported, or a review never answered.
                            thread:
                                stage === "review/start"
                                    ? {}
                                    : {
                                          sandbox: { type: "dangerFullAccess" },
                                          approvalPolicy: "never",
                                      },
                            onRequest: (method) =>
                                method === "review/start" ? new Promise(() => {}) : undefined,
                        });
                        if (stage !== "review/start") {
                            await session.handle.setConfig?.({ sandbox: "read-only" });
                        }
                        const sent = caught(session.handle.sendPrompt("/review"));
                        expect(await isSettled(sent)).toBe(false);
                        expect(rpcMethods(session.h).at(-1)).toBe(stage);
                        await end(session);
                        expect((await sent) instanceof SdkDefinitivePreDeliveryError).toBe(
                            stage !== "review/start",
                        );
                    }
                }
            });
        });

        describe("stop", () => {
            test("interrupts with the id only turn/started carries", async () => {
                const { handle, h } = await startReviewSession();
                await handle.sendPrompt("/review");
                turnStarted(h, "X", "R");
                await handle.interrupt();
                expect(requestParams(h, "turn/interrupt")).toEqual({
                    threadId: THREAD,
                    turnId: "X",
                });
                await handle.close();
            });

            test("pressed before that id is known, it waits for it", async () => {
                const reply = Promise.withResolvers<unknown>();
                const { cb, handle, h } = await startReviewSession({
                    onRequest: (method) => (method === "review/start" ? reply.promise : undefined),
                });
                const sent = handle.sendPrompt("/review");
                const early = handle.interrupt();
                await Bun.sleep(1);
                reply.resolve(REVIEW_REPLY);
                await sent;
                const late = handle.interrupt();
                await Bun.sleep(1);
                expect(rpcMethods(h)).not.toContain("turn/interrupt");
                turnStarted(h, "X", "R");
                await Promise.all([early, late]);
                const stops = h.requests.filter((r) => r.method === "turn/interrupt");
                expect(stops.map((r) => r.params)).toEqual([
                    { threadId: THREAD, turnId: "X" },
                    { threadId: THREAD, turnId: "X" },
                ]);

                const text =
                    "Review was interrupted. Please re-run /review and wait for it to complete.";
                playReviewWork(h, text);
                turnCompleted(h, "R", "interrupted");
                expect(assistantRows(cb.events)).toEqual([text]);
                expect(ofType(cb.events, "turn.completed")).toMatchObject([
                    { turnId: "R", status: "interrupted" },
                ]);
                await handle.sendPrompt("next");
                expect(rpcMethods(h).at(-1)).toBe("turn/start");
                await handle.close();
            });

            test("it sends nothing when the review ends while it waits", async () => {
                const endings: Array<
                    (s: Awaited<ReturnType<typeof startSession>>) => Promise<void> | undefined
                > = [
                    ({ h }) => {
                        turnCompleted(h, "R");
                        return undefined;
                    },
                    ({ h }) => {
                        h.triggerExit({ exitCode: 1, stderrTail: "", error: "crashed" });
                        return undefined;
                    },
                    ({ handle }) => handle.interrupt({ force: true }),
                ];
                for (const end of endings) {
                    const session = await startReviewSession();
                    await session.handle.sendPrompt("/review");
                    const stopped = session.handle.interrupt();
                    expect(await isSettled(stopped)).toBe(false);
                    await end(session);
                    await stopped;
                    expect(rpcMethods(session.h)).not.toContain("turn/interrupt");
                    await session.handle.close();
                }
            });

            test("it fails when that id never comes", async () => {
                const { handle } = await startReviewSession({ interruptTimeoutMs: 30 });
                await handle.sendPrompt("/review");
                await expectRejects(
                    handle.interrupt(),
                    "Codex interrupt timed out after 30ms while turn was starting",
                );
                await handle.close();
            });
        });

        test("steering is paused from the dispatch of a review or compact until it completes", async () => {
            const { cb, handle, h } = await startReviewSession();
            const pausedAt: Array<[string, boolean | undefined]> = [];
            const record = cb.callbacks.onEvent;
            cb.callbacks.onEvent = (event) => {
                record(event);
                if (event.type === "turn.started" || event.type === "turn.completed") {
                    pausedAt.push([event.type, handle.steeringPaused?.()]);
                }
            };
            expect(handle.steeringPaused?.()).toBe(false);
            const review = handle.sendPrompt("/review");
            expect(handle.steeringPaused?.()).toBe(true);
            await review;
            turnCompleted(h, "R");
            const compact = handle.sendPrompt("/compact");
            expect(handle.steeringPaused?.()).toBe(true);
            turnStarted(h, "T");
            await compact;
            turnCompleted(h, "T");
            await handle.sendPrompt("hello");
            expect(pausedAt).toEqual([
                ["turn.started", true],
                ["turn.completed", false],
                ["turn.started", true],
                ["turn.completed", false],
                ["turn.started", false],
            ]);
            await handle.close();
        });

        test("a refused review does not leave steering paused", async () => {
            const { handle } = await startReviewSession({
                onRequest: (method) => {
                    if (method === "thread/settings/update") throw new JsonRpcError(-1, "no");
                    return undefined;
                },
            });
            await caught(handle.sendPrompt("/review"));
            expect(handle.steeringPaused?.()).toBe(false);
            await handle.close();
        });
    });
});

test("a subagent's approvals reach the owner of the chat", async () => {
    const rpcFactory = createFakeRpcFactory((method) =>
        method === "thread/start" ? { thread: { id: "thr-main" } } : {},
    );
    const driver = new CodexAppServerDriver({
        createRpcClient: rpcFactory.createRpcClient,
        resolveExecutable: () => "/usr/local/bin/codex",
        buildPath: () => "/usr/local/bin",
    });
    const cb = makeCallbacks();
    const handle = await driver.start(makeStartCtx(), cb.callbacks);
    const h = rpcFactory.getHarness();
    const child = { threadId: "thr-child", turnId: "child-turn" };

    h.sendServerRequest(1, "item/commandExecution/requestApproval", {
        ...child,
        itemId: "cmd-1",
        startedAtMs: 1700000000000,
        command: "bun install",
    });
    const command = lastOpenedRequest(cb.events);
    expect(command).toMatchObject({
        command: "bun install",
        detail: "Requested by a subagent",
        options: ["allow_once", "allow_session", "deny"],
    });
    expect(command.turnId).not.toBe("child-turn");
    await handle.respondRequest({ requestId: command.requestId, decision: "allow_once" });

    // The files of a change are known only from the subagent's own item.
    const before = cb.events.length;
    h.emitNotification("item/started", {
        ...child,
        item: {
            id: "fc-1",
            type: "fileChange",
            status: "inProgress",
            changes: [{ path: "/repo/a.ts", kind: { type: "add" }, diff: "x" }],
        },
    });
    expect(cb.events.length).toBe(before);
    h.sendServerRequest(2, "item/fileChange/requestApproval", {
        ...child,
        itemId: "fc-1",
        startedAtMs: 1700000000000,
    });
    const files = lastOpenedRequest(cb.events);
    expect(files).toMatchObject({
        filePath: "/repo/a.ts",
        options: ["allow_once", "allow_session", "deny"],
    });
    h.emitNotification("serverRequest/resolved", { threadId: "thr-child", requestId: 2 });
    expect(cb.events.at(-1)).toMatchObject({
        type: "request.resolved",
        requestId: files.requestId,
    });
    await handle.close();
});
