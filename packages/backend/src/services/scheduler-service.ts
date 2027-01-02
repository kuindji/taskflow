import { CronExpressionParser } from "cron-parser";
import type { Schedule, ScheduleDeletePayload, WsEvent } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import type { ScheduleStore } from "./schedule-store";

interface SpawnResult {
    sessionId: string;
    isShell: boolean;
    /** Sends the prompt of a run that is a chat. A rejection ends the run. */
    start?: () => Promise<void>;
}

interface SchedulerDeps {
    scheduleStore: ScheduleStore;
    spawnSession: (schedule: Schedule) => Promise<SpawnResult>;
    checkCondition?: (schedule: Schedule, signal: AbortSignal) => Promise<boolean>;
    /**
     * Resolves once the session stopped, and never rejects. With `self`, the session is
     * asking for this in a request that isn't answered yet.
     */
    closeSession: (sessionId: string, opts?: { self?: boolean }) => Promise<void>;
    broadcast: (event: WsEvent) => void;
    isOnline: () => boolean;
    enabled?: boolean;
    now?: () => number;
    schedule?: (callback: () => void, delayMs: number) => () => void;
    /**
     * Runs timer-driven work, or returns null to skip it (the data folder is
     * moving). A skipped run stays due and the next tick retries it.
     */
    tryRun?: (work: () => Promise<void>) => Promise<void> | null;
    /** Takes the end of a run that nobody awaits, so a restart waits until it is stored. */
    track?: (work: Promise<void>) => void;
}

const SYSTEM_PROMPT_ADDON = `You are running as a scheduled job. When you have completed your work, you MUST call the following command to signal completion:

\`taskflow-cli schedule complete\`

Do not exit without calling this command. If you encounter an error that prevents you from completing the task, still call this command — your error output will be captured.`;

function parseRateExpression(expression: string): number {
    const match = expression.match(/^rate\((\d+)\s+(minutes?|hours?|days?)\)$/i);
    if (!match) throw new Error(`Invalid rate expression: ${expression}`);
    const value = parseInt(match[1], 10);
    if (value < 1) throw new Error(`Rate must be at least 1: ${expression}`);
    const unit = match[2].toLowerCase().replace(/s$/, "");
    switch (unit) {
        case "minute":
            return value * 60 * 1000;
        case "hour":
            return value * 60 * 60 * 1000;
        case "day":
            return value * 24 * 60 * 60 * 1000;
        default:
            throw new Error(`Unknown rate unit: ${unit}`);
    }
}

function computeNextRun(schedule: Schedule, nowMs: number): Date {
    if (schedule.expressionType === "cron") {
        return CronExpressionParser.parse(schedule.expression, { currentDate: new Date(nowMs) })
            .next()
            .toDate();
    }
    const intervalMs = parseRateExpression(schedule.expression);
    return new Date(nowMs + intervalMs);
}

function validateExpression(expression: string, expressionType: "cron" | "rate"): void {
    if (expressionType === "cron") {
        CronExpressionParser.parse(expression);
    } else {
        parseRateExpression(expression);
    }
}

class SchedulerService {
    private timers = new Map<string, () => void>();
    private timeoutTimers = new Map<string, () => void>();
    private runningSessions = new Map<string, SpawnResult>();
    // Schedules between spawning a session and recording it as their run. A
    // session can exit in that window; its exit is held in earlyExits and
    // replayed once the run is recorded.
    private launching = new Set<string>();
    private earlyExits = new Map<string, number>();
    private earlyCompletions = new Set<string>();
    /** Schedules with a run being checked, launched or in progress, and when it began (ISO). */
    private admitted = new Map<string, string>();
    private conditionChecks = new Map<string, AbortController>();
    private deferredSchedules = new Set<string>();
    private cancelTick: (() => void) | null = null;
    private initialization: Promise<void> | null = null;
    private stopped = false;
    private held = false;
    private now: () => number;
    private schedule: (callback: () => void, delayMs: number) => () => void;

    constructor(private deps: SchedulerDeps) {
        this.now = deps.now ?? Date.now;
        this.schedule =
            deps.schedule ??
            ((callback, delayMs) => {
                const timer = setTimeout(callback, delayMs);
                return () => clearTimeout(timer);
            });
    }

    assertEnabled(): void {
        if (this.deps.enabled === false) {
            throw new Error("Schedules are owned by the production Taskflow instance");
        }
    }

    /**
     * While held, a due schedule stays due and "Run now" is refused; a run that already
     * began goes on. The release starts what came due meanwhile.
     */
    setHeld(held: boolean): void {
        if (this.held === held) return;
        this.held = held;
        // Before init, its own check does this.
        if (!held && this.initialization) this.timerDriven(() => this.checkDue());
    }

    /** Runs in progress, being launched, or checking their condition. */
    listRuns(): { scheduleId: string; sessionId: string | null; since: string | null }[] {
        const ids = new Set([
            ...this.admitted.keys(),
            ...this.launching,
            ...this.runningSessions.keys(),
        ]);
        return [...ids].map((scheduleId) => ({
            scheduleId,
            sessionId: this.runningSessions.get(scheduleId)?.sessionId ?? null,
            since: this.admitted.get(scheduleId) ?? null,
        }));
    }

    async init(): Promise<void> {
        if (this.deps.enabled === false || this.stopped) return;
        if (!this.initialization) {
            this.initialization = this.initialize().catch((error: unknown) => {
                this.initialization = null;
                throw error;
            });
        }
        await this.initialization;
    }

    private async initialize(): Promise<void> {
        for (const schedule of await this.deps.scheduleStore.getAll()) {
            if (this.stopped) return;
            if (schedule.runningSessionId) {
                // The server accepts triggers before init (it waits on the
                // connectivity probe), so only a run this boot did not record is stale.
                try {
                    await this.deps.scheduleStore.update(schedule.id, (s) =>
                        !s.runningSessionId ||
                        this.runningSessions.get(s.id)?.sessionId === s.runningSessionId
                            ? s
                            : {
                                  ...s,
                                  runningSessionId: null,
                                  lastError: "Previous run did not complete (app restarted)",
                                  updatedAt: new Date(this.now()).toISOString(),
                              },
                    );
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    if (!message.startsWith("Schedule not found:")) throw error;
                }
            }
        }
        this.startTick();
        await this.checkDue();
    }

    private startTick(): void {
        if (this.stopped || this.deps.enabled === false || this.cancelTick) return;
        this.cancelTick = this.schedule(() => {
            this.cancelTick = null;
            this.startTick();
            this.timerDriven(() => this.checkDue());
        }, 30_000);
    }

    private async checkDue(): Promise<void> {
        if (this.stopped || this.deps.enabled === false) return;
        for (const schedule of await this.deps.scheduleStore.getAll()) {
            if (schedule.enabled) {
                try {
                    await this.scheduleNext(schedule.id);
                } catch (error) {
                    const lastError = `Failed to schedule: ${error instanceof Error ? error.message : String(error)}`;
                    // The tick repeats this check; record a failure once, not every 30 s.
                    if (schedule.lastError === lastError) continue;
                    console.error(`Failed to schedule "${schedule.name}" (${schedule.id}):`, error);
                    try {
                        await this.deps.scheduleStore.update(schedule.id, (s) => ({
                            ...s,
                            lastError,
                            updatedAt: new Date(this.now()).toISOString(),
                        }));
                    } catch (writeError) {
                        console.error(
                            `Failed to record schedule error ${schedule.id}:`,
                            writeError,
                        );
                    }
                }
            }
        }
    }

    async scheduleNext(scheduleId: string): Promise<void> {
        if (this.stopped || this.deps.enabled === false) return;
        this.clearTimer(scheduleId);
        let schedule = await this.deps.scheduleStore.getById(scheduleId);
        if (!schedule || !schedule.enabled || this.stopped) return;

        if (!schedule.nextRunAt || !Number.isFinite(Date.parse(schedule.nextRunAt))) {
            schedule = await this.deps.scheduleStore.update(scheduleId, (current) => {
                if (
                    this.stopped ||
                    !current.enabled ||
                    (current.nextRunAt && Number.isFinite(Date.parse(current.nextRunAt)))
                )
                    return current;
                return {
                    ...current,
                    nextRunAt: computeNextRun(current, this.now()).toISOString(),
                    updatedAt: new Date(this.now()).toISOString(),
                };
            });
            this.broadcastUpdated(schedule);
        }
        if (this.stopped || !schedule.enabled || this.admitted.has(scheduleId)) return;
        const delay = Date.parse(schedule.nextRunAt ?? "") - this.now();
        if (delay <= 0) {
            // execute admits synchronously; don't hold the due scan or init open on its spawn.
            this.timerDriven(() => this.execute(scheduleId, "scheduled"));
        } else {
            // Concurrent checks may have read together; replace the timer at installation too.
            this.clearTimer(scheduleId);
            this.timers.set(
                scheduleId,
                this.schedule(
                    () => {
                        this.timerDriven(() => this.checkDue());
                    },
                    Math.min(delay, 2_147_483_647),
                ),
            );
        }
    }

    private admit(scheduleId: string): boolean {
        if (this.admitted.has(scheduleId)) return false;
        this.admitted.set(scheduleId, new Date(this.now()).toISOString());
        return true;
    }

    private nextAfterAttempt(current: Schedule, captured: Schedule): string | null {
        if (!current.enabled) return current.nextRunAt;
        const timingChanged =
            current.expressionType !== captured.expressionType ||
            current.expression !== captured.expression ||
            current.enabled !== captured.enabled;
        if (timingChanged && current.nextRunAt && Number.isFinite(Date.parse(current.nextRunAt))) {
            return current.nextRunAt;
        }
        return computeNextRun(current, this.now()).toISOString();
    }

    private async execute(scheduleId: string, source: "scheduled" | "manual"): Promise<void> {
        if (this.stopped || this.deps.enabled === false) return;
        if (this.held) {
            if (source === "manual") {
                throw new Error("Taskflow is about to restart. Run it again afterwards.");
            }
            return;
        }
        if (!this.admit(scheduleId)) {
            if (source === "manual") throw new Error("Schedule is already running");
            return;
        }
        let keepAdmission = false;
        let result: SpawnResult | undefined;
        let rearm = false;
        try {
            this.clearTimer(scheduleId);
            const schedule = await this.deps.scheduleStore.getById(scheduleId);
            if (!schedule) {
                if (source === "manual") throw new Error(`Schedule not found: ${scheduleId}`);
                return;
            }
            if (this.stopped) return;
            // "Run now" runs a disabled schedule once; it stays disabled and unarmed.
            if (!schedule.enabled && source !== "manual") return;
            if (
                source === "scheduled" &&
                (!schedule.nextRunAt || !(Date.parse(schedule.nextRunAt) <= this.now()))
            ) {
                rearm = true;
                return;
            }
            if (!this.deps.isOnline()) {
                // A deferred disabled schedule would later fire a run nobody asked for.
                if (!schedule.enabled) throw new Error("Cannot trigger schedule while offline");
                this.deferredSchedules.add(scheduleId);
                if (schedule.lastError !== "Skipped: offline") {
                    const updated = await this.deps.scheduleStore.update(scheduleId, (s) => ({
                        ...s,
                        lastError: "Skipped: offline",
                        updatedAt: new Date(this.now()).toISOString(),
                    }));
                    this.broadcastUpdated(updated);
                }
                return;
            }
            this.deferredSchedules.delete(scheduleId);
            if (schedule.conditionScript?.trim()) {
                const controller = new AbortController();
                this.conditionChecks.set(scheduleId, controller);
                let shouldRun = false;
                let lastError: string | null = null;
                try {
                    if (!this.deps.checkCondition) throw new Error("Condition runner unavailable");
                    shouldRun = await this.deps.checkCondition(schedule, controller.signal);
                } catch (error) {
                    lastError = `Condition check failed: ${error instanceof Error ? error.message : String(error)}`;
                } finally {
                    if (this.conditionChecks.get(scheduleId) === controller)
                        this.conditionChecks.delete(scheduleId);
                }
                if (this.stopped || controller.signal.aborted) return;
                const latest = await this.deps.scheduleStore.getById(scheduleId);
                if (
                    this.stopped ||
                    controller.signal.aborted ||
                    !latest ||
                    (source === "scheduled" && !latest.enabled)
                )
                    return;
                if (!shouldRun) {
                    const updated = await this.deps.scheduleStore.update(scheduleId, (current) => ({
                        ...current,
                        lastError,
                        nextRunAt: this.nextAfterAttempt(current, schedule),
                        updatedAt: new Date(this.now()).toISOString(),
                    }));
                    this.broadcastUpdated(updated);
                    rearm = true;
                    return;
                }
            }
            this.launching.add(scheduleId);
            try {
                result = await this.deps.spawnSession(schedule);
            } catch (error) {
                if (this.stopped || !(await this.deps.scheduleStore.getById(scheduleId))) return;
                const errorMessage = error instanceof Error ? error.message : String(error);
                const updated = await this.deps.scheduleStore.update(scheduleId, (current) => ({
                    ...current,
                    lastError: `Failed to spawn session: ${errorMessage}`,
                    lastRunAt: new Date(this.now()).toISOString(),
                    nextRunAt: this.nextAfterAttempt(current, schedule),
                    updatedAt: new Date(this.now()).toISOString(),
                }));
                this.broadcastUpdated(updated);
                rearm = true;
                return;
            }

            const latest = await this.deps.scheduleStore.getById(scheduleId);
            if (this.stopped || !latest || !this.admitted.has(scheduleId)) {
                void this.deps.closeSession(result.sessionId);
                result = undefined;
                return;
            }
            const runInfo = result;
            this.runningSessions.set(scheduleId, runInfo);
            const updated = await this.deps.scheduleStore.update(scheduleId, (current) => {
                if (this.stopped || this.runningSessions.get(scheduleId) !== runInfo)
                    return current;
                return {
                    ...current,
                    runningSessionId: runInfo.sessionId,
                    lastRunAt: new Date(this.now()).toISOString(),
                    lastError: null,
                    nextRunAt: this.nextAfterAttempt(current, schedule),
                    updatedAt: new Date(this.now()).toISOString(),
                };
            });
            if (this.stopped || this.runningSessions.get(scheduleId) !== runInfo) return;
            keepAdmission = true;
            this.broadcastUpdated(updated);
            if (schedule.timeout > 0) {
                this.timeoutTimers.set(
                    scheduleId,
                    this.schedule(() => {
                        this.ending(
                            this.finishRun(
                                scheduleId,
                                runInfo.sessionId,
                                `Timed out after ${schedule.timeout} minutes`,
                                "first",
                            ),
                        );
                    }, schedule.timeout * 60_000),
                );
            }
            // Not awaited: it may take the whole first turn.
            runInfo.start?.().catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                this.ending(this.finishRun(scheduleId, runInfo.sessionId, message, "first"));
            });
        } catch (error) {
            if (result) {
                this.clearTimeoutTimer(scheduleId);
                this.runningSessions.delete(scheduleId);
                void this.deps.closeSession(result.sessionId);
                const sessionId = result.sessionId;
                try {
                    if (await this.deps.scheduleStore.getById(scheduleId)) {
                        await this.deps.scheduleStore.update(scheduleId, (current) =>
                            current.runningSessionId === sessionId
                                ? { ...current, runningSessionId: null }
                                : current,
                        );
                    }
                } catch (cleanupError) {
                    console.error(`Failed to clear schedule run ${scheduleId}:`, cleanupError);
                }
            }
            keepAdmission = false;
            throw error;
        } finally {
            if (this.launching.delete(scheduleId))
                this.replayEarlyEvents(scheduleId, result, keepAdmission);
            if (!keepAdmission) this.admitted.delete(scheduleId);
            if (rearm && !this.stopped) await this.scheduleNext(scheduleId);
        }
    }

    private replayEarlyEvents(
        scheduleId: string,
        result: SpawnResult | undefined,
        recorded: boolean,
    ): void {
        const completed = result ? this.earlyCompletions.has(result.sessionId) : false;
        const exitCode = result ? this.earlyExits.get(result.sessionId) : undefined;
        if (result) {
            this.earlyCompletions.delete(result.sessionId);
            this.earlyExits.delete(result.sessionId);
        }
        if (this.launching.size === 0) {
            this.earlyCompletions.clear();
            this.earlyExits.clear();
        }
        if (result && recorded && completed) {
            this.ending(
                this.finishRun(
                    scheduleId,
                    result.sessionId,
                    null,
                    exitCode !== undefined ? "no" : "last",
                ),
            );
            return;
        }
        if (result && recorded && exitCode !== undefined) {
            this.ending(this.handleSessionExit(result.sessionId, exitCode));
        }
    }

    private async finishRun(
        scheduleId: string,
        sessionId: string,
        lastError: string | null,
        close: "first" | "last" | "no",
    ): Promise<void> {
        if (this.runningSessions.get(scheduleId)?.sessionId !== sessionId) return;
        // Claim completion before closing the PTY; its exit callback must see no live run.
        this.runningSessions.delete(scheduleId);
        this.clearTimeoutTimer(scheduleId);
        const closing = close === "first" ? this.deps.closeSession(sessionId) : undefined;
        try {
            if (await this.deps.scheduleStore.getById(scheduleId)) {
                const updated = await this.deps.scheduleStore.update(scheduleId, (current) =>
                    current.runningSessionId === sessionId
                        ? {
                              ...current,
                              runningSessionId: null,
                              lastError,
                              updatedAt: new Date(this.now()).toISOString(),
                          }
                        : current,
                );
                this.broadcastUpdated(updated);
            }
        } finally {
            if (close === "last") {
                // Not awaited: the session asked for this itself, and waits for the answer.
                this.ending(
                    this.release(scheduleId, this.deps.closeSession(sessionId, { self: true })),
                );
            } else {
                await this.release(scheduleId, closing);
            }
        }
    }

    /** The next run may be due already, but two agents must not work in the project at once. */
    private async release(scheduleId: string, stopped: Promise<void> | undefined): Promise<void> {
        await stopped;
        this.admitted.delete(scheduleId);
        await this.scheduleNext(scheduleId);
    }

    /** A chat's turn failed. Nobody sees a hidden chat to go on with it, so the run is over. */
    async handleTurnFailed(sessionId: string, error: string): Promise<void> {
        for (const [scheduleId, runInfo] of this.runningSessions) {
            if (runInfo.sessionId !== sessionId) continue;
            await this.finishRun(scheduleId, sessionId, error, "first");
            return;
        }
    }

    async handleComplete(sessionId: string): Promise<void> {
        for (const [scheduleId, runInfo] of this.runningSessions) {
            if (runInfo.sessionId !== sessionId) continue;
            if (this.launching.has(scheduleId)) {
                this.earlyCompletions.add(sessionId);
                return;
            }
            await this.finishRun(scheduleId, sessionId, null, "last");
            return;
        }
        if (this.launching.size > 0) {
            this.earlyCompletions.add(sessionId);
            return;
        }
        const schedule = await this.deps.scheduleStore.findBySessionId(sessionId);
        if (schedule) await this.finishRun(schedule.id, sessionId, null, "last");
    }

    async handleSessionExit(sessionId: string, exitCode: number): Promise<void> {
        for (const [scheduleId, runInfo] of this.runningSessions) {
            if (runInfo.sessionId !== sessionId || this.launching.has(scheduleId)) continue;
            const error =
                runInfo.isShell && exitCode === 0
                    ? null
                    : `${runInfo.isShell ? "Shell" : "Agent"} exited unexpectedly with code ${exitCode}`;
            await this.finishRun(scheduleId, sessionId, error, "no");
            return;
        }
        if (this.launching.size > 0) this.earlyExits.set(sessionId, exitCode);
    }

    async onScheduleCreated(scheduleId: string): Promise<void> {
        await this.scheduleNext(scheduleId);
    }

    async onScheduleUpdated(scheduleId: string, timingChanged: boolean): Promise<void> {
        const schedule = await this.deps.scheduleStore.getById(scheduleId);
        if (timingChanged && schedule && !schedule.enabled)
            this.conditionChecks.get(scheduleId)?.abort();
        if (timingChanged) {
            this.clearTimer(scheduleId);
            this.deferredSchedules.delete(scheduleId);
            await this.scheduleNext(scheduleId);
        }
        const latest = await this.deps.scheduleStore.getById(scheduleId);
        if (latest) this.broadcastUpdated(latest);
    }

    async onScheduleDeleted(scheduleId: string, runningSessionId: string | null): Promise<void> {
        this.conditionChecks.get(scheduleId)?.abort();
        this.clearTimer(scheduleId);
        this.clearTimeoutTimer(scheduleId);
        this.deferredSchedules.delete(scheduleId);
        const sessionId = this.runningSessions.get(scheduleId)?.sessionId ?? runningSessionId;
        this.runningSessions.delete(scheduleId);
        this.admitted.delete(scheduleId);
        if (sessionId) void this.deps.closeSession(sessionId);
        const payload: ScheduleDeletePayload = { id: scheduleId };
        this.deps.broadcast({ type: MSG.SCHEDULE_DELETED, payload });
    }

    async triggerNow(scheduleId: string): Promise<void> {
        this.assertEnabled();
        if (!this.deps.isOnline()) throw new Error("Cannot trigger schedule while offline");
        await this.execute(scheduleId, "manual");
    }

    async resumeDeferred(): Promise<void> {
        const ids = [...this.deferredSchedules];
        for (const id of ids) {
            try {
                await this.scheduleNext(id);
            } catch (error) {
                console.error(`Failed to resume deferred schedule ${id}:`, error);
            }
        }
    }

    shutdown(): void {
        this.stopped = true;
        for (const controller of this.conditionChecks.values()) controller.abort();
        this.conditionChecks.clear();
        this.cancelTick?.();
        this.cancelTick = null;
        for (const cancel of this.timers.values()) cancel();
        this.timers.clear();
        for (const cancel of this.timeoutTimers.values()) cancel();
        this.timeoutTimers.clear();
        const runs = [...this.runningSessions.values()];
        this.runningSessions.clear();
        this.admitted.clear();
        this.deferredSchedules.clear();
        for (const run of runs) void this.deps.closeSession(run.sessionId);
    }

    private clearTimer(scheduleId: string): void {
        this.timers.get(scheduleId)?.();
        this.timers.delete(scheduleId);
    }

    private clearTimeoutTimer(scheduleId: string): void {
        this.timeoutTimers.get(scheduleId)?.();
        this.timeoutTimers.delete(scheduleId);
    }

    private timerDriven(work: () => Promise<void>): void {
        const running = this.deps.tryRun ? this.deps.tryRun(work) : work();
        if (running) this.background(running);
    }

    private ending(work: Promise<void>): void {
        if (this.deps.track) this.deps.track(work);
        else this.background(work);
    }

    private background(work: Promise<void>): void {
        void work.catch((error: unknown) => {
            console.error("Scheduler callback failed:", error);
        });
    }

    private broadcastUpdated(schedule: Schedule): void {
        this.deps.broadcast({ type: MSG.SCHEDULE_UPDATED, payload: schedule });
    }
}

export type { SchedulerDeps };
export { SchedulerService, SYSTEM_PROMPT_ADDON, validateExpression };
