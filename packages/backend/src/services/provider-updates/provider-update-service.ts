import { join } from "path";
import {
    AGENT_DISPLAY_NAMES,
    MSG,
    type AgentAvailability,
    type AgentType,
    type ProviderStatus,
    type ProviderUpdatePayload,
    type ProviderUpdateResult,
    type ProviderUpdateRun,
    type ProviderUpdatesListPayload,
    type ProviderUpdatesResponse,
    type WsEvent,
} from "@taskflow/shared";
import type { ProviderCheck, ProviderChecker, ProviderCheckerHooks } from "./provider-checker";
import { readVersion } from "./provider-definitions";
import type { HeldUpdateLock, UpdateLock, UpdateLockRecord } from "./update-lock";
import type { runUpdateCommand } from "./update-runner";

const TICK_MS = 2_000;
const FIRST_CHECK_MS = 10_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60_000;
/** An opened list checks again when the last check is older. */
const CHECK_FRESH_MS = 10 * 60_000;
const RESULT_SHOWN_MS = 10 * 60_000;

interface ProviderUpdateServiceDeps {
    /** The array the rest of the backend shares; the checker keeps it current. */
    agents: AgentAvailability[];
    createChecker: (hooks: ProviderCheckerHooks) => ProviderChecker;
    lock: UpdateLock;
    runCommand: typeof runUpdateCommand;
    logsDir: string;
    countLiveSessions: () => Partial<Record<AgentType, number>>;
    /** Runs an update so that a restart waits for it; null when none may begin now. */
    tryRun: (work: () => Promise<boolean>, label: string) => Promise<boolean> | null;
    broadcast: (event: WsEvent) => void;
    now?: () => number;
    /** Calls `run` every `ms` until the returned function is called. */
    every?: (run: () => void, ms: number) => () => void;
}

interface ProviderUpdateService {
    /** Shows and checks from now on: the first check comes after 10 seconds, then every 6 hours. */
    start(): void;
    /** What is known now. `recheck` starts a check when the last one is old; it is broadcast. */
    list(options?: ProviderUpdatesListPayload): Promise<ProviderUpdatesResponse>;
    update(payload: ProviderUpdatePayload): Promise<ProviderUpdateResult>;
    /** Called with the versions every check and refresh read. Returns its removal. */
    onChecked(listener: ProviderCheckerHooks["onChecked"]): () => void;
    /** A session reported the version it runs. */
    reportVersion(type: AgentType, version: string): void;
    /** Stops the timer only: an installer that runs is left to finish. */
    dispose(): void;
}

function repeat(run: () => void, ms: number): () => void {
    const timer = setInterval(run, ms);
    return () => clearInterval(timer);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function createProviderUpdateService(deps: ProviderUpdateServiceDeps): ProviderUpdateService {
    const { agents, lock, countLiveSessions, now = Date.now, every = repeat } = deps;
    const listeners = new Set<ProviderCheckerHooks["onChecked"]>();
    /** Updates asked for here, by agent. `until` is set on results. */
    const runs = new Map<AgentType, { run: ProviderUpdateRun; until?: number }>();
    const queue: ProviderUpdatePayload[] = [];
    const lastRows = new Map<AgentType, ProviderCheck>();
    /** Agents whose version a session disputes, until they are detected again. */
    const disputed = new Set<AgentType>();

    /** The agent our own update is replacing. */
    let active: AgentType | null = null;
    /** The update another backend, or this one before a restart, is running. */
    let foreign: UpdateLockRecord | null = null;
    /** The agent of every ended foreign update that is not detected again yet. */
    const ending: AgentType[] = [];

    /** Until it is released: its record is our own then. */
    let ownsLock = false;
    /** Settles when a running attempt to take the lock is over. */
    let acquiring: Promise<null> | null = null;
    /** Counts the attempts, to notice one during a read. */
    let acquisitions = 0;

    let reading: Promise<void> | null = null;
    let working = false;
    let ticking = false;
    let disposed = false;
    let nextCheckAt = Infinity;
    let stopTicking = () => {};
    let lastSent = "[]";
    let lastLockError = "";

    const isForeign = (type: AgentType) => foreign?.type === type || ending.includes(type);

    const checker = deps.createChecker({
        async isUpdating(type) {
            await readForeign();
            return active === type || isForeign(type);
        },
        onAgentsChanged: () => deps.broadcast({ type: MSG.AGENTS_LIST, payload: { agents } }),
        onChecked(versions) {
            publish();
            for (const listener of listeners) listener(versions);
        },
    });

    function runOf(type: AgentType): ProviderUpdateRun | undefined {
        return isForeign(type) ? { state: "updating" } : runs.get(type)?.run;
    }

    /** What is known of a CLI that is not detected now. Nothing can be updated then. */
    function missingRow(type: AgentType): ProviderCheck {
        const { installed = "", latest = null } = lastRows.get(type) ?? {};
        return { type, installed, latest, availability: "unknown", command: null };
    }

    function currentList(): ProviderStatus[] {
        const rows = new Map(checker.list().map((row) => [row.type, row]));
        const sessions = countLiveSessions();
        return agents.flatMap(({ type }): ProviderStatus[] => {
            const row = rows.get(type);
            if (row) lastRows.set(type, row);
            const run = runOf(type);
            // A failed update may leave no CLI behind; it must stay visible.
            if (!row && !run) return [];
            const { command: _command, ...status } = row ?? missingRow(type);
            return [{ ...status, liveSessions: sessions[type] ?? 0, ...(run ? { run } : {}) }];
        });
    }

    /** Broadcasts the list when it changed. */
    function publish(): void {
        const providers = currentList();
        const text = JSON.stringify(providers);
        if (text === lastSent) return;
        lastSent = text;
        const payload: ProviderUpdatesResponse = { providers };
        deps.broadcast({ type: MSG.PROVIDER_UPDATES_LIST, payload });
    }

    function startCheck(): void {
        checker.check().catch((error: unknown) => {
            console.error("[updates] Could not check the agent CLIs:", error);
        });
    }

    async function detectAgain(type: AgentType): Promise<void> {
        try {
            // Another backend may be replacing it again. The end of that is seen as well.
            await checker.refresh(type, async () => {
                await readForeign();
                return foreign?.type === type;
            });
        } catch (error) {
            console.error(`[updates] Could not detect ${type} again:`, error);
        }
    }

    async function endForeign(type: AgentType): Promise<void> {
        ending.push(type);
        await detectAgain(type);
        ending.splice(ending.indexOf(type), 1);
        publish();
    }

    function observeForeign(next: UpdateLockRecord | null): void {
        const previous = foreign;
        if (previous?.id === next?.id) return;
        foreign = next;
        // The result of an older update says nothing about this one.
        if (next && runs.get(next.type)?.until !== undefined) runs.delete(next.type);
        if (previous && previous.type !== next?.type) void endForeign(previous.type);
    }

    /** Sees who holds the lock now. Concurrent calls share one read. */
    function readForeign(): Promise<void> {
        reading ??= readHolder().finally(() => {
            reading = null;
        });
        return reading;
    }

    async function readHolder(): Promise<void> {
        try {
            for (;;) {
                if (acquiring) {
                    await acquiring;
                    continue;
                }
                if (ownsLock) return;
                const seen = acquisitions;
                const holder = await lock.holder();
                // We tried to take it meanwhile: this may be our own record.
                if (seen !== acquisitions) continue;
                observeForeign(holder);
                lastLockError = "";
                return;
            }
        } catch (error) {
            const message = errorMessage(error);
            if (message !== lastLockError) {
                console.error("[updates] Could not read the update lock:", error);
            }
            lastLockError = message;
        }
    }

    async function tick(): Promise<void> {
        if (ticking) return;
        ticking = true;
        try {
            for (const [type, { until }] of runs) {
                if (until !== undefined && now() >= until) runs.delete(type);
            }
            await readForeign();
            if (now() >= nextCheckAt) {
                nextCheckAt = now() + CHECK_INTERVAL_MS;
                startCheck();
            }
            if (!foreign) void workQueue();
            publish();
        } finally {
            ticking = false;
        }
    }

    function finish(type: AgentType, run: ProviderUpdateRun): void {
        runs.set(type, { run, until: now() + RESULT_SHOWN_MS });
    }

    /** The outcome to show; null when there is nothing left to update. */
    async function install(
        { type, confirmedSessions }: ProviderUpdatePayload,
        held: HeldUpdateLock,
    ): Promise<ProviderUpdateRun | null> {
        const isConfirmed = () => (countLiveSessions()[type] ?? 0) <= confirmedSessions;
        const failed = (...parts: string[]): ProviderUpdateRun => ({
            state: "failed",
            message: parts.filter(Boolean).join(" "),
        });

        const before = await checker.refresh(type);
        if (before.version === null) return failed("Could not read the installed version.");
        const command = before.row?.command;
        if (!command) return null;
        if (!isConfirmed()) return { state: "confirm" };

        runs.set(type, { run: { state: "updating" } });
        publish();
        const result = await deps.runCommand(command, {
            logFile: join(deps.logsDir, `${type}.log`),
            async beforeRun(pid) {
                await held.setInstaller(pid);
                return !disposed && isConfirmed();
            },
        });
        if (!result) return { state: "confirm" };

        const { version } = await checker.refresh(type);
        if (version === null) {
            return failed("Could not read the version after updating.", result.output);
        }
        if (Bun.semver.order(version, before.version) > 0) return { state: "updated", version };
        if (result.exitCode === 0) return failed(`Still on ${version}.`, result.output);
        return failed(result.output || "The update command failed with no output.");
    }

    async function takeLock(type: AgentType): Promise<HeldUpdateLock | null> {
        const taken = Promise.withResolvers<null>();
        acquiring = taken.promise;
        acquisitions++;
        try {
            const held = await lock.acquire(type);
            if (held) {
                ownsLock = true;
                // Whoever we saw holding it is done.
                observeForeign(null);
            }
            return held;
        } finally {
            acquiring = null;
            taken.resolve(null);
        }
    }

    /** Runs the first one that is waiting. False when the lock is taken. */
    async function runNext(next: ProviderUpdatePayload): Promise<boolean> {
        const { type } = next;
        let held: HeldUpdateLock | null = null;
        let run: ProviderUpdateRun | null;
        try {
            held = await takeLock(type);
            if (!held) return false;
            active = type;
            run = await install(next, held);
        } catch (error) {
            run = { state: "failed", message: errorMessage(error) };
        }
        queue.shift();
        active = null;
        if (run) finish(type, run);
        else runs.delete(type);
        publish();
        await held?.release();
        ownsLock = false;
        return true;
    }

    /**
     * Runs what is waiting, one at a time, until the queue is empty or the lock is taken, or a
     * restart is about to happen. A later tick goes on with the rest.
     */
    async function workQueue(): Promise<void> {
        if (working) return;
        working = true;
        try {
            for (let next = queue.at(0); next && !disposed; next = queue.at(0)) {
                const update = next;
                const label = `Updating ${AGENT_DISPLAY_NAMES[update.type]}`;
                if (!(await deps.tryRun(() => runNext(update), label))) return;
            }
        } finally {
            working = false;
        }
    }

    return {
        start() {
            nextCheckAt = now() + FIRST_CHECK_MS;
            stopTicking = every(() => void tick(), TICK_MS);
            void tick();
        },
        list({ recheck = false } = {}) {
            const response = { providers: currentList() };
            const checkedAt = checker.lastCheckedAt();
            if (recheck && (checkedAt === null || now() - checkedAt > CHECK_FRESH_MS)) {
                startCheck();
            }
            return Promise.resolve(response);
        },
        update({ type, confirmedSessions }) {
            const row = checker.list().find((candidate) => candidate.type === type);
            const state = runOf(type)?.state;
            const isBusy = disposed || state === "waiting" || state === "updating";
            if (row?.availability !== "available" || isBusy) {
                return Promise.resolve({ ok: false, reason: "not-available" });
            }
            const liveSessions = countLiveSessions()[type] ?? 0;
            if (liveSessions > confirmedSessions) {
                return Promise.resolve({ ok: false, reason: "sessions-changed", liveSessions });
            }
            runs.set(type, { run: { state: "waiting" } });
            queue.push({ type, confirmedSessions });
            publish();
            void workQueue();
            return Promise.resolve({ ok: true });
        },
        onChecked(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        reportVersion(type, version) {
            const known = agents.find((agent) => agent.type === type)?.version ?? "";
            const running = readVersion(version);
            if (running === null || running === readVersion(known)) return;
            if (disputed.has(type) || active === type || isForeign(type)) return;
            disputed.add(type);
            void detectAgain(type).finally(() => disputed.delete(type));
        },
        dispose() {
            disposed = true;
            stopTicking();
        },
    };
}

export { createProviderUpdateService };
export type { ProviderUpdateService };
