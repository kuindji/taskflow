import type { Options, Query } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { chmod, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createAntigravityReader } from "../../src/services/usage-limits/antigravity-reader";
import { createClaudeReader } from "../../src/services/usage-limits/claude-reader";
import { createCodexReader } from "../../src/services/usage-limits/codex-reader";

const posixOnly = it.skipIf(process.platform === "win32");
const FAILED = { status: "failed", message: "Couldn't read limits" } as const;
const env = { PATH: process.env.PATH };
const idle = () => new AbortController().signal;

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "usage-readers-"));
});
afterEach(async () => {
    const pidFile = join(dir, "pid");
    if (existsSync(pidFile)) {
        try {
            process.kill(-Number(readFileSync(pidFile, "utf8")), "SIGKILL");
        } catch {
            // Already gone, as it should be.
        }
    }
    await rm(dir, { recursive: true, force: true });
});

/** A CLI that ignores SIGTERM and closed stdin. `cases` answer its input lines. */
async function stubbornCli(cases: string): Promise<string> {
    const path = join(dir, "cli");
    const script = `#!/bin/sh
trap '' TERM
echo $$ > '${dir}/pid'
while read -r line; do
    case "$line" in
${cases}
    esac
done
while :; do sleep 0.05; done
`;
    await writeFile(path, script);
    await chmod(path, 0o755);
    return path;
}

async function fileAppears(path: string): Promise<void> {
    const deadline = Date.now() + 4_000;
    while (!existsSync(path)) {
        if (Date.now() > deadline) throw new Error(`${path} did not appear`);
        await Bun.sleep(10);
    }
}

function groupAlive(): boolean {
    const pid = readFileSync(join(dir, "pid"), "utf8").trim();
    const { stdout } = Bun.spawnSync(["ps", "-axo", "pgid=,stat="]);
    return stdout
        .toString()
        .split("\n")
        .map((line) => line.trim().split(/\s+/))
        .some(([pgid, state]) => pgid === pid && !state.startsWith("Z"));
}

describe("Claude reader", () => {
    const SUBSCRIPTION = { email: "person@example.com", subscriptionType: "max" };
    const USAGE = {
        subscription_type: "max",
        rate_limits_available: true,
        rate_limits: {
            five_hour: null,
            seven_day: { utilization: 32, resets_at: "2026-12-27T07:00:00+00:00" },
        },
    };

    function claude(account: unknown, usage: () => Promise<unknown>) {
        const calls: Options[] = [];
        let usageReads = 0;
        const fake = {
            initializationResult: () => Promise.resolve({ account }),
            usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () => {
                usageReads++;
                return usage();
            },
        };
        const reader = createClaudeReader({
            resolveExecutable: () => ({ kind: "native", executablePath: "/bin/claude" }),
            queryFn: ({ options }) => {
                calls.push(options ?? {});
                return fake as unknown as Query;
            },
        });
        return { reader, calls, usageReads: () => usageReads };
    }

    async function read(account: unknown, usage: () => Promise<unknown>) {
        const probe = claude(account, usage);
        const result = await probe.reader(env, idle());
        // Whatever happened, the query was told to stop and its folder is gone.
        expect(probe.calls).toHaveLength(1);
        expect(probe.calls[0].abortController?.signal.aborted).toBe(true);
        expect(existsSync(probe.calls[0].cwd ?? "")).toBe(false);
        return { result, usageReads: probe.usageReads(), options: probe.calls[0] };
    }

    it("reads the weekly window of a subscription", async () => {
        const { result, options } = await read(SUBSCRIPTION, () => Promise.resolve(USAGE));
        expect(result).toEqual({
            status: "ok",
            plan: "Max",
            weekly: {
                usedPercent: 32,
                resetsAt: "2026-12-27T07:00:00.000Z",
                windowMinutes: 10_080,
            },
        });
        expect(options).toMatchObject({
            persistSession: false,
            settingSources: ["user"],
            settings: { disableAllHooks: true },
            allowedTools: [],
            mcpServers: {},
            env: {
                PATH: env.PATH,
                ENABLE_CLAUDEAI_MCP_SERVERS: "false",
                CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
                CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
            },
        });
    });

    it("skips accounts without weekly limits, without asking for usage", async () => {
        for (const account of [
            { tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY" },
            { tokenSource: "ANTHROPIC_AUTH_TOKEN", apiKeySource: "none" },
            { apiProvider: "bedrock" },
        ]) {
            const { result, usageReads } = await read(account, () => Promise.resolve(USAGE));
            expect(result).toEqual({ status: "not-applicable" });
            expect(usageReads).toBe(0);
        }
    });

    it("recognises a signed-out account", async () => {
        const account = { tokenSource: "none", apiKeySource: "none", apiProvider: "firstParty" };
        const { result, usageReads } = await read(account, () => Promise.resolve(USAGE));
        expect(result).toEqual({ status: "signed-out" });
        expect(usageReads).toBe(0);
    });

    it("fails when a signed-in account gives no usable limits", async () => {
        const seven_day = (value: unknown) => ({ ...USAGE, rate_limits: { seven_day: value } });
        for (const usage of [
            { ...USAGE, rate_limits_available: false, rate_limits: null },
            { ...USAGE, rate_limits: null },
            seven_day({ utilization: null, resets_at: null }),
            seven_day("32"),
            null,
        ]) {
            expect((await read(SUBSCRIPTION, () => Promise.resolve(usage))).result).toEqual(FAILED);
        }
        const rejected = () => Promise.reject(new Error("429"));
        expect((await read(SUBSCRIPTION, rejected)).result).toEqual(FAILED);
    });

    it("accepts a plan without a weekly window", async () => {
        const usage = { ...USAGE, rate_limits: { five_hour: null, seven_day: null } };
        const { result } = await read(SUBSCRIPTION, () => Promise.resolve(usage));
        expect(result).toEqual({ status: "ok", plan: "Max", weekly: null });
    });

    it("settles as soon as it is aborted", async () => {
        const controller = new AbortController();
        const probe = claude(SUBSCRIPTION, () => {
            setTimeout(() => controller.abort(), 20);
            return new Promise(() => {});
        });
        const startedAt = Date.now();
        expect(await probe.reader(env, controller.signal)).toEqual(FAILED);
        expect(Date.now() - startedAt).toBeLessThan(500);
        expect(probe.calls[0].abortController?.signal.aborted).toBe(true);
        expect(existsSync(probe.calls[0].cwd ?? "")).toBe(false);
    });

    it("starts nothing when already aborted", async () => {
        const probe = claude(SUBSCRIPTION, () => Promise.resolve(USAGE));
        expect(await probe.reader(env, AbortSignal.abort())).toEqual(FAILED);
        expect(probe.calls).toHaveLength(0);
    });

    posixOnly("stops a real CLI that ignores SIGTERM", async () => {
        const executablePath = await stubbornCli(`
    *'"subtype":"initialize"'*)
        id=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\\([^"]*\\)".*/\\1/p')
        printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{"commands":[],"account":{"subscriptionType":"max"}}}}\\n' "$id" ;;
    *get_usage*) touch '${dir}/asked' ;;`);
        const controller = new AbortController();
        const reader = createClaudeReader({
            resolveExecutable: () => ({ kind: "native", executablePath }),
        });
        const run = reader(env, controller.signal);
        await fileAppears(join(dir, "asked"));
        const abortedAt = Date.now();
        controller.abort();
        expect(await run).toEqual(FAILED);
        expect(Date.now() - abortedAt).toBeLessThan(1_500);
        expect(groupAlive()).toBe(false);
    });
});

describe("Codex reader", () => {
    /** Answers the app-server requests from a table, like the real CLI does over stdio. */
    function codex(replies: Record<string, unknown>) {
        const requests: Array<{ method: string; params: unknown }> = [];
        const reader = createCodexReader({
            resolveCli: () => "/bin/codex",
            spawn: () => {
                let stdout!: ReadableStreamDefaultController<Uint8Array>;
                let exit!: (code: number) => void;
                const exited = new Promise<number>((resolve) => {
                    exit = resolve;
                });
                return {
                    stdout: new ReadableStream({
                        start(controller) {
                            stdout = controller;
                        },
                    }),
                    stderr: new ReadableStream(),
                    write(line) {
                        const request = JSON.parse(line) as {
                            id?: number;
                            method: string;
                            params: unknown;
                        };
                        requests.push({ method: request.method, params: request.params });
                        if (request.id !== undefined) {
                            const result = { initialize: {}, ...replies }[request.method];
                            const reply =
                                result === undefined
                                    ? { id: request.id, error: { code: -32601 } }
                                    : { id: request.id, result };
                            stdout.enqueue(new TextEncoder().encode(`${JSON.stringify(reply)}\n`));
                        }
                        return Promise.resolve();
                    },
                    end: () => Promise.resolve(),
                    exited,
                    kill: () => exit(0),
                };
            },
        });
        return { requests, read: () => reader(env, idle()) };
    }

    const ACCOUNT = { account: { type: "chatgpt", email: "person@example.com" } };
    const WEEK = { usedPercent: 37, windowDurationMins: 10_080, resetsAt: 1_798_342_390 };
    const RESETS_AT = new Date(1_798_342_390_000).toISOString();
    const limits = (rateLimits: unknown, rest: object = {}) =>
        codex({ "account/read": ACCOUNT, "account/rateLimits/read": { rateLimits, ...rest } });

    it("reads the weekly window from the primary position", async () => {
        const probe = limits({
            limitId: "codex",
            planType: "pro",
            primary: WEEK,
            secondary: null,
        });
        expect(await probe.read()).toEqual({
            status: "ok",
            plan: "Pro",
            weekly: { usedPercent: 37, resetsAt: RESETS_AT, windowMinutes: 10_080 },
        });
        expect(probe.requests.at(-1)).toEqual({ method: "account/rateLimits/read", params: null });
    });

    it("picks the weekly window by its length", async () => {
        const session = { usedPercent: 5, windowDurationMins: 300, resetsAt: 1_798_000_000 };
        const both = await limits({ planType: "plus", primary: session, secondary: WEEK }).read();
        expect(both).toMatchObject({ plan: "Plus", weekly: { usedPercent: 37 } });

        const bare = { usedPercent: 12, windowDurationMins: null, resetsAt: null };
        expect(await limits({ planType: "plus", primary: bare, secondary: bare }).read()).toEqual({
            status: "ok",
            plan: "Plus",
            weekly: { usedPercent: 12, resetsAt: null, windowMinutes: 10_080 },
        });

        const monthly = { ...WEEK, windowDurationMins: 43_200 };
        for (const snapshot of [
            { planType: "free", primary: monthly, secondary: null },
            { planType: "free", primary: bare, secondary: null },
        ]) {
            expect(await limits(snapshot).read()).toEqual({
                status: "ok",
                plan: "Free",
                weekly: null,
            });
        }
    });

    it("uses the codex limit, never a model's own", async () => {
        const other = { limitId: "spark", planType: "pro", primary: { ...WEEK, usedPercent: 90 } };
        const own = { limitId: "codex", planType: "pro", primary: WEEK };
        const byId = { rateLimitsByLimitId: { spark: other, codex: own } };
        expect(await limits(other, byId).read()).toMatchObject({ weekly: { usedPercent: 37 } });
        expect(await limits(other).read()).toMatchObject({ status: "ok", weekly: null });
    });

    it("separates signed-out, API-key and failed accounts", async () => {
        const account = (value: unknown) => codex({ "account/read": { account: value } }).read();
        expect(await account(null)).toEqual({ status: "signed-out" });
        expect(await account({ type: "apiKey" })).toEqual({ status: "not-applicable" });
        expect(await account({ type: "amazonBedrock" })).toEqual({ status: "not-applicable" });
        // Signed in, but the limits request is refused.
        expect(await account(ACCOUNT.account)).toEqual(FAILED);
        expect(await limits(undefined).read()).toEqual(FAILED);
        expect(await limits({ primary: { ...WEEK, usedPercent: "37" } }).read()).toEqual(FAILED);
    });

    posixOnly("stops a real CLI that ignores SIGTERM", async () => {
        const path = await stubbornCli(`
    *'"initialize"'*) echo '{"id":1,"result":{}}' ;;
    *account/read*) echo '{"id":2,"result":{"account":{"type":"chatgpt"}}}' ;;
    *rateLimits*) touch '${dir}/asked' ;;`);
        const controller = new AbortController();
        const run = createCodexReader({ resolveCli: () => path })(env, controller.signal);
        await fileAppears(join(dir, "asked"));
        const abortedAt = Date.now();
        controller.abort();
        expect(await run).toEqual(FAILED);
        expect(Date.now() - abortedAt).toBeLessThan(1_500);
        expect(groupAlive()).toBe(false);
    });
});

describe("Antigravity reader", () => {
    const GEMINI = {
        id: "gemini-weekly",
        window: "weekly",
        remaining_fraction: 0.6059467196464539,
        reset_time: "2026-12-27T05:04:15Z",
    };
    const OTHER = { id: "3p-weekly", window: "weekly", remaining_fraction: 0.5 };
    const report = (buckets: unknown[], status = "SUCCESS") => ({
        status,
        command: { name: "usage", data: { groups: [{ name: "Gemini models", buckets }] } },
    });

    async function read(output: { stdout?: string; stderr?: string; exitCode?: number } | null) {
        const folders: string[] = [];
        const reader = createAntigravityReader({
            resolveCli: () => "/bin/agy",
            capture: (cmd, options) => {
                expect(cmd).toEqual(["/bin/agy", "usage", "--json"]);
                expect(options?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
                expect(options?.timeoutMs).toBe(25_000);
                expect(existsSync(options?.cwd ?? "")).toBe(true);
                folders.push(options?.cwd ?? "");
                return Promise.resolve(
                    output && { stdout: "", stderr: "", exitCode: 0, ...output },
                );
            },
        });
        const result = await reader(env, idle());
        expect(folders).toHaveLength(1);
        expect(existsSync(folders[0])).toBe(false);
        return result;
    }
    const readReport = (value: unknown) => read({ stdout: JSON.stringify(value) });

    it("reads the Gemini weekly bucket", async () => {
        expect(await readReport(report([OTHER, GEMINI]))).toEqual({
            status: "ok",
            plan: null,
            weekly: {
                usedPercent: 39.4,
                resetsAt: "2026-12-27T05:04:15.000Z",
                windowMinutes: 10_080,
            },
        });
    });

    it("reads an untouched bucket's epoch reset as none", async () => {
        const untouched = { ...GEMINI, remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" };
        expect(await readReport(report([untouched]))).toMatchObject({
            weekly: { usedPercent: 0, resetsAt: null },
        });
    });

    it("has no weekly value when the bucket is absent or disabled", async () => {
        const none = { status: "ok", plan: null, weekly: null } as const;
        expect(await readReport(report([OTHER]))).toEqual(none);
        expect(await readReport(report([{ ...GEMINI, disabled: true }, OTHER]))).toEqual(none);
    });

    it("fails on anything it doesn't understand", async () => {
        const { remaining_fraction: _, ...noFraction } = GEMINI;
        for (const value of [
            report([{ ...GEMINI, remaining_fraction: 60 }]),
            report([noFraction]),
            report([{ ...GEMINI, window: "5h" }]),
            report([GEMINI], "ERROR"),
            report([]),
            { status: "SUCCESS", command: { name: "usage", data: { groups: [] } } },
            { status: "SUCCESS", command: { name: "usage", data: {} } },
            { status: "SUCCESS", command: { name: "models", data: report([GEMINI]).command.data } },
        ]) {
            expect(await readReport(value)).toEqual(FAILED);
        }
        expect(await read({ stdout: "{" })).toEqual(FAILED);
        expect(await read({ stdout: JSON.stringify(report([GEMINI])), exitCode: 1 })).toEqual(
            FAILED,
        );
        expect(await read(null)).toEqual(FAILED);
    });

    it("recognises signed-out and outdated CLIs", async () => {
        const stderr =
            "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.";
        expect(await read({ stderr, exitCode: 1 })).toEqual({ status: "signed-out" });
        // Recognised whatever the exit code, also when the answer is JSON.
        const error = { status: "ERROR", error: "You are not signed in" };
        expect(await readReport(error)).toEqual({ status: "signed-out" });
        expect(await read({ stderr: 'unexpected argument "usage"', exitCode: 2 })).toEqual({
            status: "update-required",
            message: "Update Antigravity to 1.5.22 or newer",
        });
    });

    posixOnly("stops the CLI and removes its folder when aborted", async () => {
        const path = await stubbornCli("    *) ;;");
        const controller = new AbortController();
        const before = await limitFolders();
        const run = createAntigravityReader({ resolveCli: () => path })(env, controller.signal);
        await fileAppears(join(dir, "pid"));
        controller.abort();
        expect(await run).toEqual(FAILED);
        expect(groupAlive()).toBe(false);
        expect(await limitFolders()).toEqual(before);
    });

    async function limitFolders(): Promise<string[]> {
        const names = await readdir(tmpdir());
        return names.filter((name) => name.startsWith("taskflow-limits-")).sort();
    }
});
