import type { AgentAvailability, AgentType, ProviderStatus } from "@taskflow/shared";
import {
    readVersion,
    type LatestVersion,
    type ProviderCommand,
    type resolveProviderPlan,
} from "./provider-definitions";

type ProviderPlan = Awaited<ReturnType<typeof resolveProviderPlan>>;

/** `command` is set only when the update is available. */
type ProviderCheck = Omit<ProviderStatus, "liveSessions" | "run"> & {
    command: ProviderCommand | null;
};

/** What the checker asks and tells its owner. */
interface ProviderCheckerHooks {
    /** That agent's files are being replaced right now. Asked before a probe and after it. */
    isUpdating: (type: AgentType) => boolean | Promise<boolean>;
    onAgentsChanged: () => void;
    /**
     * After every finished check or refresh: the versions its own probes read.
     * Skipped and unreadable agents are absent.
     */
    onChecked: (versions: Partial<Record<AgentType, string>>) => void;
}

/**
 * An update stands or falls with this probe, and the first run of a CLI that was just replaced
 * is slow: macOS scans it, and a busy Mac took over 5 seconds for Kimi.
 */
const REFRESH_TIMEOUT_MS = 30_000;

interface ProviderCheckerDeps extends ProviderCheckerHooks {
    /** The array the rest of the backend shares; its entries are changed in place. */
    agents: AgentAvailability[];
    /** `timeoutMs` is how long it waits for `--version`; short by default, for startup. */
    detectAgent: (type: AgentType, timeoutMs?: number) => Promise<AgentAvailability>;
    resolvePlan: (agent: AgentAvailability) => Promise<ProviderPlan>;
    /** Its `--version` output. */
    nodeVersion: (nodePath: string) => Promise<string | null>;
    now?: () => number;
}

interface ProviderChecker {
    /** Detects every CLI again and looks up its latest version. Concurrent calls share one run. */
    check(): Promise<void>;
    /**
     * Detects one CLI again. `version` is this probe's own answer, null when unreadable;
     * `row` is recomputed, null when the CLI is gone. When `isObsolete` says so after the
     * probe, nothing is stored and both are null.
     */
    refresh(
        type: AgentType,
        isObsolete?: () => Promise<boolean>,
    ): Promise<{ version: string | null; row: ProviderCheck | null }>;
    /** Installed CLIs only. */
    list(): ProviderCheck[];
    lastCheckedAt(): number | null;
}

interface LatestAnswer {
    source: string;
    answer: LatestVersion;
}

/** What one probe of a CLI found, not yet stored. */
interface Probe {
    version: string | null;
    agent: AgentAvailability;
    row: ProviderCheck | null;
    /** null drops the known answer; absent leaves it. */
    latest?: LatestAnswer | null;
}

function nodeBlockedReason(range: string, node: string): string {
    const minimum = /^>=\s*(\d+(?:\.\d+){0,2})$/.exec(range.trim())?.[1];
    const needed = minimum ? `${minimum} or newer` : range;
    return `Needs Node ${needed} (this machine uses ${node}). Restart Taskflow after updating Node.`;
}

function createProviderChecker(deps: ProviderCheckerDeps): ProviderChecker {
    const { agents, now = Date.now } = deps;
    const rows = new Map<AgentType, ProviderCheck>();
    const latestAnswers = new Map<AgentType, LatestAnswer>();
    let checkedAt: number | null = null;
    let sharedCheck: Promise<void> | null = null;
    let lastRun: Promise<unknown> = Promise.resolve();

    /** Runs never overlap: a slow check must not put back what an update has replaced. */
    function runNext<T>(run: () => Promise<T>): Promise<T> {
        const result = lastRun.then(run);
        lastRun = result.catch(() => {});
        return result;
    }

    async function findLatest(
        type: AgentType,
        plan: ProviderPlan,
        reuse: boolean,
    ): Promise<LatestAnswer | null> {
        const known = latestAnswers.get(type);
        const previous = known?.source === plan.latestSource ? known : null;
        if (reuse && previous) return previous;
        const answer = await plan.lookupLatest();
        return answer ? { source: plan.latestSource, answer } : previous;
    }

    async function findBlocker(plan: ProviderPlan, latest: LatestVersion): Promise<string | null> {
        if (typeof plan.command === "string") return plan.command;
        if (!plan.nodePath || !latest.nodeRange) return null;
        const node = readVersion((await deps.nodeVersion(plan.nodePath)) ?? "");
        return node && !Bun.semver.satisfies(node, latest.nodeRange)
            ? nodeBlockedReason(latest.nodeRange, node)
            : null;
    }

    async function buildRow(
        type: AgentType,
        installed: string,
        plan: ProviderPlan,
        latest: LatestVersion | null,
    ): Promise<ProviderCheck> {
        const row = { type, installed, latest: latest?.version ?? null, command: null };
        if (!latest) return { ...row, availability: "unknown" };
        if (Bun.semver.order(installed, latest.version) >= 0) {
            return { ...row, availability: "current" };
        }
        const blockedReason = await findBlocker(plan, latest);
        if (blockedReason !== null) return { ...row, availability: "blocked", blockedReason };
        return {
            ...row,
            availability: "available",
            command: typeof plan.command === "string" ? null : plan.command,
        };
    }

    async function probe(
        known: AgentAvailability,
        reuseLatest: boolean,
        timeoutMs?: number,
    ): Promise<Probe> {
        const detected = await deps.detectAgent(known.type, timeoutMs);
        if (!detected.available) return { version: null, agent: detected, row: null };
        // A probe that timed out has no version; the known one still stands for the same file.
        const knownVersion = detected.path === known.path ? known.version : "";
        const agent = { ...detected, version: detected.version || knownVersion };
        const { type } = agent;
        const version = readVersion(detected.version);
        const installed = readVersion(agent.version);
        if (!installed) {
            // Nothing to compare, and OpenCode's package depends on its version.
            const row: ProviderCheck = {
                type,
                installed: "",
                latest: null,
                availability: "unknown",
                command: null,
            };
            return { version, agent, row };
        }
        const plan = await deps.resolvePlan(agent);
        const latest = await findLatest(type, plan, reuseLatest);
        const row = await buildRow(type, installed, plan, latest?.answer ?? null);
        return { version, agent, row, latest };
    }

    /** True when the shared entry changed. */
    function store(entry: AgentAvailability, { agent, row, latest }: Probe): boolean {
        if (latest) latestAnswers.set(entry.type, latest);
        else if (latest === null) latestAnswers.delete(entry.type);
        if (row) rows.set(entry.type, row);
        else rows.delete(entry.type);
        const changed =
            entry.available !== agent.available ||
            entry.path !== agent.path ||
            entry.version !== agent.version;
        if (changed) Object.assign(entry, agent);
        return changed;
    }

    async function checkAll(): Promise<void> {
        const versions: Partial<Record<AgentType, string>> = {};
        let changed = false;
        const results = await Promise.allSettled(
            agents.map(async (entry) => {
                if (await deps.isUpdating(entry.type)) return;
                const found = await probe(entry, false);
                if (await deps.isUpdating(entry.type)) return;
                if (store(entry, found)) changed = true;
                if (found.version) versions[entry.type] = found.version;
            }),
        );
        if (changed) deps.onAgentsChanged();
        const failure = results.find((result) => result.status === "rejected");
        if (failure) throw failure.reason;
        checkedAt = now();
        deps.onChecked(versions);
    }

    return {
        check() {
            sharedCheck ??= runNext(checkAll).finally(() => {
                sharedCheck = null;
            });
            return sharedCheck;
        },
        refresh: (type, isObsolete) =>
            runNext(async () => {
                const entry = agents.find((agent) => agent.type === type);
                if (!entry) return { version: null, row: null };
                const found = await probe(entry, true, REFRESH_TIMEOUT_MS);
                if (await isObsolete?.()) return { version: null, row: null };
                if (store(entry, found)) deps.onAgentsChanged();
                deps.onChecked(found.version ? { [type]: found.version } : {});
                return { version: found.version, row: found.row };
            }),
        list: () => agents.flatMap(({ type }) => rows.get(type) ?? []),
        lastCheckedAt: () => checkedAt,
    };
}

export { createProviderChecker };
export type { ProviderCheck, ProviderChecker, ProviderCheckerHooks };
