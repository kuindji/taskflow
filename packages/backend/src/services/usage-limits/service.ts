import { AGENT_DISPLAY_NAMES, DEFAULT_AGENT_ACCOUNT_ID } from "@taskflow/shared";
import type {
    AccountAgentType,
    AppSettings,
    UsageLimitAccount,
    UsageLimitAgentType,
    UsageLimitError,
    UsageLimitsResponse,
    UsageLimitWeekly,
} from "@taskflow/shared";
import { realpath as fsRealpath } from "fs/promises";
import { resolve } from "path";
import { headlessAgentEnv, resolveAgentAccount } from "../agent-accounts";
import { READ_FAILED } from "./result";
import type { UsageReader, UsageReadResult } from "./types";

const MINUTE_MS = 60_000;
const MIN_INTERVAL_MS = 2 * MINUTE_MS;
/** Claude's usage endpoint locks an account out for longer when it is asked again too soon. */
const CLAUDE_FAILURE_WAITS_MS = [10 * MINUTE_MS, 30 * MINUTE_MS, 60 * MINUTE_MS];
/** Clients give up on a request after 30 seconds. */
const READ_TIMEOUT_MS = 25_000;
const DISPOSE_TIMEOUT_MS = 2_000;
/** A folder on a stalled network drive must not hold up the other accounts. */
const PATH_TIMEOUT_MS = 1_000;

interface UsageLimitsService {
    get(): Promise<UsageLimitsResponse>;
    /** Refuses new reads, aborts running ones, and waits up to 2 s for their cleanup. */
    dispose(): Promise<void>;
}

interface UsageLimitsServiceDeps {
    getSettings: () => Promise<AppSettings>;
    readers: Record<UsageLimitAgentType, UsageReader>;
    isInstalled: (agent: UsageLimitAgentType) => boolean;
    now?: () => number;
    realpath?: (path: string) => Promise<string>;
    timeoutMs?: number;
}

interface AccountTarget {
    /** Agent plus canonical home folder: one sign-in is read once, whatever names it has. */
    key: string;
    id: string;
    agent: UsageLimitAgentType;
    label: string;
    env: Record<string, string | undefined>;
}

interface AccountState {
    nextReadAt: number;
    running: Promise<void> | null;
    failures: number;
    reading: { plan: string | null; weekly: UsageLimitWeekly | null; readAt: string } | null;
    error: UsageLimitError | null;
    /** Weekly limits don't exist for this sign-in. */
    notApplicable: boolean;
}

/** The real path, the plain one when the folder is missing, or null when it can't be told. */
async function canonicalPath(
    path: string,
    realpath: (path: string) => Promise<string>,
): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const noAnswer = new Promise<null>((settle) => {
        timer = setTimeout(settle, PATH_TIMEOUT_MS, null);
    });
    try {
        return await Promise.race([realpath(path), noAnswer]);
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(path) : null;
    } finally {
        clearTimeout(timer);
    }
}

async function accountTargets(
    type: AccountAgentType,
    settings: AppSettings,
    realpath: (path: string) => Promise<string>,
): Promise<AccountTarget[]> {
    const accounts = [
        // Named explicitly: without it the configured default account would be used.
        { id: DEFAULT_AGENT_ACCOUNT_ID, name: AGENT_DISPLAY_NAMES[type] },
        ...settings[type].accounts,
    ];
    const targets = await Promise.all(
        accounts.map(async ({ id, name }): Promise<AccountTarget[]> => {
            const options = { type, account: id };
            const { effectiveHomeDir } = resolveAgentAccount(type, options, null, settings);
            // First, because looking up the shell's PATH can block for seconds, and the
            // timer of a lookup that is already running would then expire for no reason.
            const env = headlessAgentEnv(type, options, settings, null);
            const home = await canonicalPath(effectiveHomeDir, realpath);
            // Guessing the folder would give one account two keys, and so two sets of waits.
            if (home === null) return [];
            return [
                {
                    key: `${type}:${home}`,
                    id: `${type}:${id}`,
                    agent: type,
                    label: name,
                    env,
                },
            ];
        }),
    );
    return targets.flat();
}

function createUsageLimitsService({
    getSettings,
    readers,
    isInstalled,
    now = Date.now,
    realpath = fsRealpath,
    timeoutMs = READ_TIMEOUT_MS,
}: UsageLimitsServiceDeps): UsageLimitsService {
    const states = new Map<string, AccountState>();
    /** Every reader that hasn't settled, timed-out ones included: they may still be cleaning up. */
    const activeReaders = new Map<Promise<unknown>, AbortController>();
    let disposed = false;

    async function listTargets(settings: AppSettings): Promise<AccountTarget[]> {
        const targetsOf = (type: AccountAgentType) =>
            isInstalled(type) ? accountTargets(type, settings, realpath) : [];
        const [claude, codex] = await Promise.all([targetsOf("claude"), targetsOf("codex")]);
        const antigravity: AccountTarget[] = isInstalled("antigravity")
            ? [
                  {
                      key: "antigravity",
                      id: `antigravity:${DEFAULT_AGENT_ACCOUNT_ID}`,
                      agent: "antigravity",
                      label: AGENT_DISPLAY_NAMES.antigravity,
                      env: headlessAgentEnv("antigravity", undefined, settings, null),
                  },
              ]
            : [];
        const seen = new Set<string>();
        return [...claude, ...codex, ...antigravity].filter(({ key }) => {
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    function stateOf(key: string): AccountState {
        let state = states.get(key);
        if (!state) {
            state = {
                nextReadAt: 0,
                running: null,
                failures: 0,
                reading: null,
                error: null,
                notApplicable: false,
            };
            states.set(key, state);
        }
        return state;
    }

    function publish(state: AccountState, agent: UsageLimitAgentType, result: UsageReadResult) {
        state.notApplicable = result.status === "not-applicable";
        state.error = null;
        if (result.status === "failed" || result.status === "update-required") {
            // The last good reading stays, with its own time.
            let retryAt: string | null = null;
            if (agent === "claude") {
                const step = Math.min(state.failures, CLAUDE_FAILURE_WAITS_MS.length - 1);
                state.nextReadAt = now() + CLAUDE_FAILURE_WAITS_MS[step];
                retryAt = new Date(state.nextReadAt).toISOString();
            }
            state.failures += 1;
            state.error = { kind: result.status, message: result.message, retryAt };
            return;
        }
        state.reading = null;
        if (result.status === "ok") {
            // Only a real reading proves that the endpoint answers again.
            state.failures = 0;
            const { plan, weekly } = result;
            state.reading = { plan, weekly, readAt: new Date(now()).toISOString() };
        } else if (result.status === "signed-out") {
            state.error = { kind: "signed-out", message: "Not signed in", retryAt: null };
        }
    }

    /** Settles at the timeout or an abort; what the reader answers after that is ignored. */
    async function read({ agent, env }: AccountTarget): Promise<UsageReadResult> {
        const controller = new AbortController();
        const stopped = new Promise<UsageReadResult>((settle) => {
            controller.signal.addEventListener("abort", () => settle(READ_FAILED), { once: true });
        });
        const reader = readers[agent](env, controller.signal).catch(() => READ_FAILED);
        activeReaders.set(reader, controller);
        void reader.then(() => activeReaders.delete(reader));
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await Promise.race([reader, stopped]);
        } finally {
            clearTimeout(timer);
        }
    }

    /** Starts a read if one is due and none is running. */
    function refresh(target: AccountTarget): void {
        const state = stateOf(target.key);
        if (state.running || disposed || now() < state.nextReadAt) return;
        state.nextReadAt = now() + MIN_INTERVAL_MS;
        state.running = read(target).then((result) => {
            state.running = null;
            publish(state, target.agent, result);
        });
    }

    function toRow({ key, id, agent, label }: AccountTarget): UsageLimitAccount[] {
        const { reading, error, notApplicable } = stateOf(key);
        if (notApplicable) return [];
        return [
            {
                id,
                agent,
                label,
                plan: reading?.plan ?? null,
                weekly: reading?.weekly ?? null,
                readAt: reading?.readAt ?? null,
                error,
            },
        ];
    }

    return {
        async get() {
            const targets = await listTargets(await getSettings());
            targets.forEach(refresh);
            await Promise.all(targets.flatMap(({ key }) => stateOf(key).running ?? []));
            // An account can be moved to another folder or deleted while its read runs.
            const current = await listTargets(await getSettings());
            const currentKeys = new Map(current.map(({ id, key }) => [id, key]));
            return {
                accounts: targets
                    .filter(({ id, key }) => currentKeys.get(id) === key)
                    .flatMap(toRow),
            };
        },
        async dispose() {
            disposed = true;
            const readersLeft = [...activeReaders.keys()];
            for (const controller of activeReaders.values()) controller.abort();
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
                Promise.all(readersLeft),
                new Promise<void>((settle) => {
                    timer = setTimeout(settle, DISPOSE_TIMEOUT_MS);
                }),
            ]);
            clearTimeout(timer);
        },
    };
}

export type { UsageLimitsService };
export { createUsageLimitsService };
