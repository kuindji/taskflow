import type { ChildProcess } from "child_process";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import type {
    Options,
    PermissionMode,
    Query,
    SDKMessage,
    SDKPermissionRuleEntry,
    SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { SdkStreamEvent } from "@taskflow/shared";
import type { ClaudeQueryFn } from "../src/services/sdk/claude-driver";
import type { SdkDriverCallbacks, SdkDriverStartContext } from "../src/services/sdk/types";
import { DISABLED_MEDIA_SINK } from "../src/services/media/tool-images";

export interface FakeQueryController {
    options: Options | undefined;
    prompts: SDKUserMessage[];
    pushMessage: (msg: SDKMessage) => void;
    end: () => void;
    fail: (err: Error) => void;
    interruptCalls: number;
    interruptReceipt?: { still_queued: string[] };
    failInterruptError?: Error;
    setModelCalls: Array<string | undefined>;
    setPermissionModeCalls: PermissionMode[];
    applyFlagSettingsCalls: Array<Record<string, unknown>>;
    /** The tool calls moved to the background, in order. */
    backgroundTasksCalls: Array<string | undefined>;
    failBackgroundTasksError?: Error;
    failPermissionModeError?: Error;
    permissionRules: SDKPermissionRuleEntry[];
    failPermissionRulesError?: Error;
    closed: boolean;
    hangInterrupt: boolean;
    onClose?: () => void;
    initPromise?: Promise<Record<string, unknown>>;
}

export function createFakeQueryFn(
    onCreated?: (ctrl: FakeQueryController) => void,
    config?: {
        initPromise?: Promise<Record<string, unknown>>;
        onClose?: () => void;
    },
): {
    queryFn: ClaudeQueryFn;
    getLast: () => FakeQueryController;
} {
    let last: FakeQueryController | null = null;

    const queryFn: ClaudeQueryFn = ({ prompt, options }) => {
        const queue: Array<
            { kind: "msg"; msg: SDKMessage } | { kind: "end" } | { kind: "err"; err: Error }
        > = [];
        let waiter: {
            resolve: (r: IteratorResult<SDKMessage, void>) => void;
            reject: (err: Error) => void;
        } | null = null;
        let done = false;

        const ctrl: FakeQueryController = {
            options,
            prompts: [],
            interruptCalls: 0,
            setModelCalls: [],
            setPermissionModeCalls: [],
            applyFlagSettingsCalls: [],
            backgroundTasksCalls: [],
            permissionRules: [],
            closed: false,
            hangInterrupt: false,
            onClose: config?.onClose,
            initPromise: config?.initPromise,
            pushMessage(msg) {
                if (done) return;
                if (waiter) {
                    const w = waiter;
                    waiter = null;
                    w.resolve({ value: msg, done: false });
                } else {
                    queue.push({ kind: "msg", msg });
                }
            },
            end() {
                if (done) return;
                done = true;
                if (waiter) {
                    const w = waiter;
                    waiter = null;
                    w.resolve({ value: undefined, done: true });
                } else {
                    queue.push({ kind: "end" });
                }
            },
            fail(err) {
                if (done) return;
                done = true;
                if (waiter) {
                    const w = waiter;
                    waiter = null;
                    w.reject(err);
                } else {
                    queue.push({ kind: "err", err });
                }
            },
        };

        last = ctrl;
        onCreated?.(ctrl);

        // Drain the prompt AsyncIterable into ctrl.prompts
        if (typeof prompt !== "string") {
            void (async () => {
                for await (const msg of prompt) {
                    ctrl.prompts.push(msg);
                }
            })();
        }

        const generator = {
            [Symbol.asyncIterator]() {
                return this;
            },
            next(): Promise<IteratorResult<SDKMessage, void>> {
                const item = queue.shift();
                if (item) {
                    if (item.kind === "msg") {
                        return Promise.resolve({ value: item.msg, done: false });
                    }
                    if (item.kind === "err") {
                        return Promise.reject(item.err);
                    }
                    return Promise.resolve({ value: undefined, done: true });
                }
                if (done) {
                    return Promise.resolve({ value: undefined, done: true });
                }
                return new Promise((resolve, reject) => {
                    waiter = { resolve, reject };
                });
            },
            return(): Promise<IteratorResult<SDKMessage, void>> {
                ctrl.end();
                return Promise.resolve({ value: undefined, done: true });
            },
            throw(err: unknown): Promise<IteratorResult<SDKMessage, void>> {
                ctrl.fail(err instanceof Error ? err : new Error(String(err)));
                return Promise.resolve({ value: undefined, done: true });
            },
            async interrupt() {
                ctrl.interruptCalls += 1;
                if (ctrl.failInterruptError) {
                    throw ctrl.failInterruptError;
                }
                if (ctrl.hangInterrupt) {
                    await new Promise<void>(() => {});
                }
                return ctrl.interruptReceipt;
            },
            async setModel(model?: string) {
                ctrl.setModelCalls.push(model);
            },
            async setPermissionMode(mode: PermissionMode) {
                ctrl.setPermissionModeCalls.push(mode);
                if (ctrl.failPermissionModeError) {
                    throw ctrl.failPermissionModeError;
                }
                return { mode };
            },
            async applyFlagSettings(settings: Record<string, unknown>) {
                ctrl.applyFlagSettingsCalls.push(settings);
            },
            async backgroundTasks(toolUseId?: string) {
                ctrl.backgroundTasksCalls.push(toolUseId);
                if (ctrl.failBackgroundTasksError) throw ctrl.failBackgroundTasksError;
                return true;
            },
            async listPermissionRules() {
                if (ctrl.failPermissionRulesError) throw ctrl.failPermissionRulesError;
                return { state: { rules: ctrl.permissionRules } };
            },
            async initializationResult() {
                if (ctrl.initPromise) {
                    return await ctrl.initPromise;
                }
                return {
                    commands: [],
                    output_style: "default",
                    available_output_styles: ["default"],
                };
            },
            close() {
                ctrl.closed = true;
                ctrl.onClose?.();
                ctrl.end();
            },
        };

        return generator as unknown as Query;
    };

    return {
        queryFn,
        getLast: () => {
            if (!last) throw new Error("queryFn was not called");
            return last;
        },
    };
}

export function createFakeChild(pid: number): ChildProcess {
    const emitter = new EventEmitter();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const fake = Object.assign(emitter, {
        pid,
        stdin,
        stdout,
        stderr,
        killed: false,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        kill: () => {
            fake.killed = true;
            return true;
        },
    });
    return fake as unknown as ChildProcess;
}

export function makeStartCtx(
    overrides: Partial<SdkDriverStartContext> = {},
): SdkDriverStartContext {
    return {
        sessionId: "sess-1",
        agentType: "claude",
        cwd: "/tmp/project",
        env: {
            PATH: "/usr/local/bin:/usr/bin",
            TASKFLOW_API_URL: "http://127.0.0.1:4123",
            TASKFLOW_API_TOKEN: "scoped-agent-token-123",
            TASKFLOW_SESSION_ID: "sess-1",
        },
        systemPrompt: "Follow Taskflow rules.",
        skillPath: "/tmp/skills/SKILL.md",
        media: DISABLED_MEDIA_SINK,
        mcp: { url: "http://127.0.0.1:4123/api/mcp", authorization: "Bearer mcp-test" },
        htmlRenders: { take: () => null },
        initialNativeSessionId: "00000000-0000-4000-8000-000000000001",
        ...overrides,
    };
}

export function createEventCollector() {
    const events: SdkStreamEvent[] = [];
    const nativeIds: string[] = [];
    const pids: Array<{ pid: number; startedAt?: string }> = [];
    const exits: Array<{ exitCode: number; error?: string }> = [];
    const processExits: string[] = [];
    const callbacks: SdkDriverCallbacks = {
        onEvent: (event) => events.push(event),
        onNativeSessionId: (id) => nativeIds.push(id),
        onChildPid: (pid, startedAt) => pids.push({ pid, startedAt }),
        onProcessExit: () => processExits.push("exit"),
        onExit: (exitCode, error) => exits.push({ exitCode, error }),
    };
    return { events, nativeIds, pids, exits, processExits, callbacks };
}

export async function flushMicrotasks(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 15));
}
