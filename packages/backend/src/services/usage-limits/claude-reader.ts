// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, fadb1847): apps/server/src/provider/{ClaudeProvider,claudeUsageLimits}.ts
import { query, type Options, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { spawn, type ChildProcess } from "child_process";
import { existsSync } from "fs";
import { isRecord, stopProbeTree } from "../cli-probe";
import { isWindows } from "../platform";
import { wrapChildProcess, type ClaudeQueryFn } from "../sdk/claude-driver";
import {
    resolveClaudeLaunchDescriptor,
    type ClaudeLaunchDescriptor,
} from "../sdk/claude-executable";
import { READ_FAILED, planLabel, weeklyLimit, withEmptyFolder } from "./result";
import type { UsageReader, UsageReadResult } from "./types";

interface ClaudeReaderDeps {
    queryFn?: ClaudeQueryFn;
    resolveExecutable?: (pathEnv: string) => ClaudeLaunchDescriptor;
}

/** This file already excludes other MCP servers, and Claude refuses strict mode beside it. */
function hasManagedMcpConfig(): boolean {
    const folder =
        process.platform === "darwin"
            ? "/Library/Application Support/ClaudeCode/"
            : isWindows()
              ? "C:\\Program Files\\ClaudeCode\\"
              : "/etc/claude-code/";
    return existsSync(`${folder}managed-mcp.json`);
}

/** A prompt that ends on abort without a message, so nothing is ever sent to a model. */
function silentPrompt(signal: AbortSignal): AsyncIterable<SDKUserMessage> {
    const next = () =>
        new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
            const end = () => resolve({ value: undefined, done: true });
            if (signal.aborted) end();
            else signal.addEventListener("abort", end, { once: true });
        });
    return { [Symbol.asyncIterator]: () => ({ next }) };
}

/** Rejects on abort at once: the SDK itself takes seconds to give up an open request. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    promise.catch(() => {});
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new Error("Limits read cancelled"));
        if (signal.aborted) onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}

function accountKind(account: unknown): "subscription" | "signed-out" | "not-applicable" {
    const { apiProvider, apiKeySource, tokenSource, email, subscriptionType } = isRecord(account)
        ? account
        : {};
    if (apiProvider && apiProvider !== "firstParty") return "not-applicable";
    if (apiKeySource && apiKeySource !== "none") return "not-applicable";
    const token = typeof tokenSource === "string" ? tokenSource.toLowerCase() : "";
    if (/^(anthropic)?(apikey|authtoken)$/.test(token.replace(/[\s_-]+/g, ""))) {
        return "not-applicable";
    }
    // Only "none" disproves a sign-in; a missing source says nothing.
    return token === "none" && !email && !subscriptionType ? "signed-out" : "subscription";
}

function parseUsage(response: unknown): UsageReadResult {
    if (!isRecord(response) || response.rate_limits_available !== true) return READ_FAILED;
    if (!isRecord(response.rate_limits)) return READ_FAILED;
    const plan = planLabel(response.subscription_type);
    const window = response.rate_limits.seven_day;
    if (window === null || window === undefined) return { status: "ok", plan, weekly: null };
    if (!isRecord(window)) return READ_FAILED;
    const resetsAt = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : 0;
    const weekly = weeklyLimit(window.utilization, resetsAt);
    return weekly ? { status: "ok", plan, weekly } : READ_FAILED;
}

/** The SDK's own abort waits seconds before it kills, so the reader owns the process. */
function createOwnedSpawn(runtimePath: string | null, signal: AbortSignal) {
    let child: ChildProcess | undefined;
    let exited: Promise<unknown> = Promise.resolve();
    const spawnClaudeCodeProcess: NonNullable<Options["spawnClaudeCodeProcess"]> = (options) => {
        signal.throwIfAborted();
        const spawned = spawn(runtimePath ?? options.command, options.args, {
            cwd: options.cwd,
            env: options.env,
            stdio: ["pipe", "pipe", "ignore"],
            windowsHide: true,
            detached: !isWindows(),
        });
        child = spawned;
        exited = new Promise((resolve) => {
            spawned.once("exit", resolve);
            spawned.once("error", resolve);
        });
        // A write that races the stop must not surface as an unhandled stream error.
        spawned.stdin.on("error", () => {});
        return wrapChildProcess(spawned);
    };
    const stop = async () => {
        if (!child) return;
        const owned = child;
        await stopProbeTree({ pid: owned.pid, exited, kill: () => owned.kill("SIGKILL") });
    };
    return { spawnClaudeCodeProcess, stop };
}

function createClaudeReader({
    queryFn = query,
    resolveExecutable = (pathEnv) => resolveClaudeLaunchDescriptor({ pathEnv }),
}: ClaudeReaderDeps = {}): UsageReader {
    async function read(
        env: Record<string, string | undefined>,
        signal: AbortSignal,
        cwd: string,
    ): Promise<UsageReadResult> {
        const descriptor = resolveExecutable(env.PATH ?? "");
        const abort = new AbortController();
        const owned = createOwnedSpawn(
            descriptor.kind === "js" ? descriptor.runtimePath : null,
            abort.signal,
        );
        try {
            const session = queryFn({
                prompt: silentPrompt(abort.signal),
                options: {
                    cwd,
                    abortController: abort,
                    persistSession: false,
                    // Sign-in helpers and provider settings live in the user's settings.
                    settingSources: ["user"],
                    settings: { disableAllHooks: true },
                    allowedTools: [],
                    mcpServers: {},
                    ...(hasManagedMcpConfig() ? {} : { strictMcpConfig: true }),
                    env: {
                        ...env,
                        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
                        CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
                        CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
                    },
                    spawnClaudeCodeProcess: owned.spawnClaudeCodeProcess,
                    ...(descriptor.kind === "js"
                        ? {
                              executable: descriptor.runtimeName,
                              pathToClaudeCodeExecutable: descriptor.scriptPath,
                          }
                        : { pathToClaudeCodeExecutable: descriptor.executablePath }),
                },
            });
            const init: unknown = await abortable(session.initializationResult(), signal);
            const kind = accountKind(isRecord(init) ? init.account : undefined);
            if (kind !== "subscription") return { status: kind };
            return parseUsage(
                await abortable(
                    session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
                        // The skipped part scans every local transcript.
                        skipBehaviors: true,
                    }),
                    signal,
                ),
            );
        } finally {
            abort.abort();
            await owned.stop();
        }
    }

    return async (env, signal) => {
        if (signal.aborted) return READ_FAILED;
        try {
            return await withEmptyFolder((folder) => read(env, signal, folder));
        } catch {
            return READ_FAILED;
        }
    };
}

export { createClaudeReader };
