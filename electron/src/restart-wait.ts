import { randomUUID } from "crypto";
import type {
    ForceRestartOptions,
    RestartCommitResult,
    RestartReason,
    RestartView,
    RestartWaitStatus,
    UnsavedReport,
} from "@taskflow/shared";

interface RestartWaitDeps {
    /** Asks the local backend. */
    fetchBackend(path: string, init?: RequestInit): Promise<Response>;
    /**
     * Covers the window, saves its bounds and drafts and returns the final unsaved work.
     * Null when the window doesn't answer, an empty report when there is none.
     */
    freezeWindow(): Promise<UnsavedReport | null>;
    releaseWindow(): void;
    /** True only once the process has really exited. */
    stopBackend(): Promise<boolean>;
    backendExited(): boolean;
    canInstall(): boolean;
    /** Returns whether the install started; the app then quits by itself. */
    install(): boolean;
    relaunch(opts?: { installFailed: boolean }): void;
    /** Asks natively whether to go on, for a window that doesn't answer. */
    confirmUnresponsive(): Promise<boolean>;
    publish(view: RestartView): void;
    lastKeyPressAt(): number;
    now(): number;
    /** Returns what cancels it. */
    schedule(run: () => void, ms: number): () => void;
}

interface RestartWait {
    getView(): RestartView;
    begin(reason: RestartReason): Promise<void>;
    cancel(): Promise<void>;
    /** Restarts without waiting any longer. Repeats a restart that got stuck. */
    force(options: ForceRestartOptions): Promise<void>;
    setUnsaved(report: UnsavedReport): void;
    installFailed(): void;
    /** The backend has exited to change its data folder, so the app has to start again. */
    dataFolderChanged(): void;
    /** Asked before a quit. False: the restart has won and quits by itself. */
    allowQuit(): Promise<boolean>;
}

/** One try to restart, from covering the window until the backend has answered. */
interface Commit extends ForceRestartOptions {
    force: boolean;
    /** The owner knows that the chats may not be saved, so it goes on without an answer. */
    withoutAnswer: boolean;
    /** The window is covered and nothing in it keeps the restart. */
    prepared: boolean;
    /** From then on only the answer to the cancel decides, unless the commit won. */
    cancelling: boolean;
}

type BackendRequest =
    | { action: "wait"; waitId: string }
    | { action: "cancel"; waitId: string; quitting?: true }
    | { action: "commit"; waitId: string; force: boolean; withoutList: boolean };

const POLL_MS = 1_000;
const REQUEST_LIMIT_MS = 2_000;
const COMMIT_LIMIT_MS = 10_000;
const FORCED_COMMIT_LIMIT_MS = 15_000;
/** The backend's connections end a moment before its exit is reported. */
const EXIT_REPORT_MS = 250;
const MISSES_UNTIL_UNREACHABLE = 3;
const KEY_PRESS_QUIET_MS = 10_000;
const COMMIT_PAUSE_MS = 5_000;
const DOUBLE_CLICK_MS = 1_000;
const QUIT_LIMIT_MS = 5_000;
const INSTALL_LIMIT_MS = 30_000;

const IDLE = {
    phase: "idle",
    reason: null,
    status: null,
    confirmUnsaved: false,
    backendUnreachable: false,
    error: null,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isWaitStatus(value: unknown): value is RestartWaitStatus {
    return isRecord(value) && Array.isArray(value.blockers);
}

function isCommitResult(value: unknown): value is RestartCommitResult {
    if (!isRecord(value)) return false;
    if (value.outcome === "not-ready") return isWaitStatus(value.status);
    return value.outcome === "committed" || value.outcome === "save-failed";
}

function isCancelResult(value: unknown): value is { outcome: "cancelled" | "committed" } {
    return isRecord(value) && (value.outcome === "cancelled" || value.outcome === "committed");
}

/**
 * Restarts or updates the app once its chats are done. The backend says what is unfinished and,
 * on a commit, saves the chats and stops itself; the app installs or relaunches only after it
 * has exited.
 */
function createRestartWait(deps: RestartWaitDeps): RestartWait {
    let view: RestartView = { ...IDLE, unsaved: { revision: 0, items: [] } };
    let waitId = "";
    /** The backend holds messages for `waitId`. */
    let accepted = false;
    /** Ended waits that the backend may still hold messages for. */
    let endedWaitIds: string[] = [];
    let missedPolls = 0;
    /** Null until the first status. */
    let nothingWasUnfinished: boolean | null = null;
    let noCommitBefore = 0;
    let commit: Commit | null = null;
    /** The commit whose list couldn't be saved was one the owner forced. */
    let failedWasForced = false;
    /** Its button turns into Restart now, which the second half of a double click must not press. */
    let triedAgainAt = -Infinity;
    let installing = false;
    let mustRelaunch = false;
    /** The app is quitting because of the restart. */
    let quitsByItself = false;
    /** The app is quitting without it. */
    let abandoned = false;
    let quitAnswer: { promise: Promise<boolean>; settle(allowed: boolean): void } | null = null;
    /** Grows whenever polling starts or stops, so an older poll does nothing more. */
    let pollId = 0;
    let stopPollTimer: (() => void) | null = null;

    function update(patch: Partial<RestartView>): void {
        view = { ...view, ...patch };
        deps.publish(view);
    }

    function pause(ms: number): Promise<void> {
        return new Promise((resolve) => void deps.schedule(resolve, ms));
    }

    /** Null when there is no usable answer in time. */
    async function ask<T>(
        request: BackendRequest | null,
        limitMs: number,
        isAnswer: (value: unknown) => value is T,
    ): Promise<T | null> {
        const controller = new AbortController();
        let stopTimer: () => void = () => {};
        const timedOut = new Promise<null>((resolve) => {
            stopTimer = deps.schedule(() => {
                resolve(null);
                controller.abort();
            }, limitMs);
        });
        const answered = (async () => {
            try {
                const response = await deps.fetchBackend("/api/system/restart", {
                    signal: controller.signal,
                    ...(request && { method: "POST", body: JSON.stringify(request) }),
                });
                const answer: unknown = await response.json();
                return isAnswer(answer) ? answer : null;
            } catch {
                return null;
            }
        })();
        try {
            return await Promise.race([answered, timedOut]);
        } finally {
            stopTimer();
        }
    }

    function askToCancel(id: string) {
        // A quit keeps the held messages back: they would go out right before it.
        const quitting = quitAnswer ? { quitting: true as const } : {};
        return ask({ action: "cancel", waitId: id, ...quitting }, REQUEST_LIMIT_MS, isCancelResult);
    }

    /** The ended waits come first: the backend refuses a commit while it holds another one. */
    function tellEndedWaits(): Promise<"told" | "no-answer" | "committed"> {
        return new Promise((resolve) => {
            const asked = endedWaitIds.map(async (id) => {
                const answer = await askToCancel(id);
                if (answer) endedWaitIds = endedWaitIds.filter((other) => other !== id);
                // Settles it, whatever the others say.
                if (answer?.outcome === "committed") resolve("committed");
                return answer !== null;
            });
            void Promise.all(asked).then((answered) => {
                resolve(answered.every(Boolean) ? "told" : "no-answer");
            });
        });
    }

    // --- Waiting ---

    function stopPolling(): void {
        pollId += 1;
        stopPollTimer?.();
        stopPollTimer = null;
    }

    function pollLater(): void {
        stopPolling();
        const id = pollId;
        stopPollTimer = deps.schedule(() => void poll(id), POLL_MS);
    }

    function pollNow(): Promise<void> {
        stopPolling();
        return poll(pollId);
    }

    function pollMissed(): void {
        if (view.phase === "waiting") {
            missedPolls += 1;
            if (missedPolls >= MISSES_UNTIL_UNREACHABLE && !view.backendUnreachable) {
                update({ backendUnreachable: true });
            }
        }
        pollLater();
    }

    /** Tells the backend about an ended wait first, then asks for the state of this one. */
    async function poll(id: number): Promise<void> {
        if (deps.backendExited()) endedWaitIds = [];
        const ended = await tellEndedWaits();
        if (id !== pollId) return;
        if (ended === "no-answer") {
            pollMissed();
            return;
        }
        if (ended === "committed" && view.phase === "waiting") {
            await finish();
            return;
        }
        if (view.phase !== "waiting") return;

        const status = await ask(
            accepted ? null : { action: "wait", waitId },
            REQUEST_LIMIT_MS,
            isWaitStatus,
        );
        if (id !== pollId) return;
        if (!status) {
            pollMissed();
            return;
        }
        missedPolls = 0;
        accepted = status.waiting;
        // It doesn't know this wait any more and may refuse its id.
        if (!accepted) waitId = randomUUID();
        nothingWasUnfinished ??= status.blockers.length === 0 && view.unsaved.items.length === 0;
        update({ status, backendUnreachable: false });
        if (accepted && isReady(status)) {
            await startCommit({
                force: false,
                withoutAnswer: false,
                confirmedRevision: null,
                withoutList: false,
            });
        } else {
            pollLater();
        }
    }

    function isReady(status: RestartWaitStatus): boolean {
        return (
            status.blockers.length === 0 &&
            view.unsaved.items.length === 0 &&
            view.error === null &&
            deps.now() >= noCommitBefore &&
            !isTyping()
        );
    }

    function isTyping(): boolean {
        return !nothingWasUnfinished && deps.now() - deps.lastKeyPressAt() < KEY_PRESS_QUIET_MS;
    }

    function endWait(): Promise<void> {
        endedWaitIds.push(waitId);
        update(IDLE);
        return pollNow();
    }

    // --- Committing ---

    function backToWaiting(patch: Partial<RestartView> = {}): void {
        commit = null;
        if (mustRelaunch) {
            relaunch();
            return;
        }
        noCommitBefore = deps.now() + COMMIT_PAUSE_MS;
        deps.releaseWindow();
        update({ phase: "waiting", backendUnreachable: false, ...patch });
        pollLater();
    }

    async function startCommit(options: Omit<Commit, "prepared" | "cancelling">): Promise<void> {
        if (view.reason === "update" && !deps.canInstall()) {
            await endWait();
            return;
        }
        stopPolling();
        const run: Commit = { ...options, prepared: false, cancelling: false };
        commit = run;
        update({
            phase: "committing",
            confirmUnsaved: false,
            backendUnreachable: false,
            error: null,
        });

        // From here nothing can be typed, so the answer is final.
        const report = await deps.freezeWindow().catch(() => null);
        if (commit !== run) return;
        if (report) update({ unsaved: report });
        if (run.cancelling) return;
        if (!report) {
            const goOn = run.force && (await deps.confirmUnresponsive().catch(() => false));
            if (commit !== run || run.cancelling) return;
            if (!goOn) {
                backToWaiting();
                return;
            }
        } else if (
            report.items.length > 0 &&
            !(run.force && report.revision === run.confirmedRevision)
        ) {
            backToWaiting({ confirmUnsaved: run.force });
            return;
        } else if (!run.force && isTyping()) {
            // The key was pressed before the cover came up.
            backToWaiting();
            return;
        }
        run.prepared = true;
        await sendCommit(run);
    }

    async function sendCommit(run: Commit): Promise<void> {
        const { force, withoutAnswer, withoutList } = run;
        if (endedWaitIds.length > 0) {
            const ended = await tellEndedWaits();
            if (commit !== run) return;
            if (ended === "committed" || deps.backendExited()) {
                await finish();
                return;
            }
            if (run.cancelling) return;
        }
        for (;;) {
            const result = await ask(
                { action: "commit", waitId, force, withoutList },
                force ? FORCED_COMMIT_LIMIT_MS : COMMIT_LIMIT_MS,
                isCommitResult,
            );
            if (commit !== run) return;
            if (result?.outcome === "committed" || deps.backendExited()) {
                await finish();
                return;
            }
            if (run.cancelling) return;
            if (result?.outcome === "not-ready") {
                backToWaiting({ status: result.status });
                return;
            }
            if (result) {
                failedWasForced = force;
                backToWaiting({ error: { kind: "save-failed", message: result.message } });
                return;
            }
            if (withoutAnswer) {
                await finish();
                return;
            }
            // It may still commit, so the window stays covered. Asked again, it gives the
            // answer of the commit in progress.
            await pause(EXIT_REPORT_MS);
            if (commit !== run || run.cancelling) return;
            if (!deps.backendExited()) {
                update({ backendUnreachable: true });
                await pause(POLL_MS - EXIT_REPORT_MS);
                if (commit !== run || run.cancelling) return;
            }
        }
    }

    async function cancelCommit(run: Commit): Promise<void> {
        run.cancelling = true;
        endedWaitIds.push(waitId);
        for (;;) {
            // All of them: a commit of an earlier id may still win.
            const ended = await tellEndedWaits();
            if (commit !== run) return;
            if (ended === "committed" || deps.backendExited()) {
                await finish();
                return;
            }
            if (ended === "told") {
                commit = null;
                deps.releaseWindow();
                if (quitAnswer) abandon();
                else update(IDLE);
                return;
            }
            update({ backendUnreachable: true });
            await pause(POLL_MS);
            if (commit !== run) return;
        }
    }

    // --- Restarting ---

    async function finish(): Promise<void> {
        commit = null;
        update({
            phase: "restarting",
            confirmUnsaved: false,
            backendUnreachable: false,
            error: null,
        });
        quitAnswer?.settle(false);
        const stopped = await deps.stopBackend().catch(() => false);
        if (abandoned) return;
        if (!stopped) {
            const message = "The old backend is still running.";
            update({ error: { kind: "still-running", message } });
            return;
        }
        quitsByItself = true;
        // An update that got ready meanwhile would install itself on this quit anyway.
        if (view.reason === "restart" && !deps.canInstall()) {
            deps.relaunch();
            return;
        }
        installing = true;
        let started = false;
        try {
            started = deps.install();
        } catch (error) {
            console.error("[restart] Couldn't install the update:", error);
        }
        if (started) deps.schedule(installFailed, INSTALL_LIMIT_MS);
        else installFailed();
    }

    /** Without the wait: the backend has exited for another reason. */
    function relaunch(): void {
        stopPolling();
        endedWaitIds = [];
        quitsByItself = true;
        update({ ...IDLE, phase: "restarting" });
        deps.relaunch();
    }

    /** The backend is gone, so the app has to start again to bring the chats back. */
    function installFailed(): void {
        if (!installing) return;
        installing = false;
        deps.relaunch({ installFailed: true });
    }

    // --- Quitting ---

    /** The app quits as usual: from now on nothing is installed or relaunched. */
    function abandon(): void {
        abandoned = true;
        commit = null;
        endedWaitIds = [];
        stopPolling();
        update(IDLE);
        quitAnswer?.settle(true);
    }

    function answerQuit(): Promise<boolean> {
        if (quitAnswer) return quitAnswer.promise;
        let resolve: (allowed: boolean) => void = () => {};
        const promise = new Promise<boolean>((settle) => {
            resolve = settle;
        });
        const stopTimer = deps.schedule(abandon, QUIT_LIMIT_MS);
        quitAnswer = {
            promise,
            settle(allowed) {
                quitAnswer = null;
                stopTimer();
                resolve(allowed);
            },
        };
        return promise;
    }

    return {
        getView: () => view,

        async begin(reason) {
            if (view.phase !== "idle" || abandoned) return;
            if (reason === "update" && !deps.canInstall()) return;
            waitId = randomUUID();
            accepted = false;
            missedPolls = 0;
            nothingWasUnfinished = null;
            noCommitBefore = 0;
            update({ phase: "waiting", reason });
            await pollNow();
        },

        async cancel() {
            if (view.phase === "waiting") await endWait();
            else if (commit && !commit.cancelling) await cancelCommit(commit);
        },

        async force(options) {
            if (abandoned) return;
            const forced = {
                ...options,
                force: true,
                withoutAnswer: options.withoutList || view.backendUnreachable,
            };
            if (deps.now() - triedAgainAt < DOUBLE_CLICK_MS) return;
            const isRetry = view.error?.kind === "save-failed" && !options.withoutList;
            if (view.phase === "waiting" && isRetry && !failedWasForced) {
                // Chats may have started a turn since, and nobody agreed to cut them off.
                noCommitBefore = 0;
                triedAgainAt = deps.now();
                update({ error: null });
                await pollNow();
            } else if (view.phase === "waiting") {
                await startCommit(forced);
            } else if (commit) {
                // Only a commit that got stuck is replaced, or a cancel that did.
                if (!view.backendUnreachable) return;
                const { prepared, cancelling } = commit;
                if (cancelling) {
                    // The cancel may have arrived, and the backend then refuses this id.
                    waitId = randomUUID();
                    accepted = false;
                }
                if (!prepared) {
                    await startCommit(forced);
                    return;
                }
                const run: Commit = { ...forced, prepared: true, cancelling: false };
                commit = run;
                update({ backendUnreachable: false });
                await sendCommit(run);
            } else if (view.error?.kind === "still-running") {
                await finish();
            }
        },

        setUnsaved(report) {
            const patch = {
                unsaved: report,
                confirmUnsaved: view.confirmUnsaved && report.items.length > 0,
            };
            // Without a wait nobody looks at it, and it changes with every edit.
            if (view.phase === "idle") view = { ...view, ...patch };
            else update(patch);
        },

        installFailed,

        dataFolderChanged() {
            if (abandoned || view.phase === "restarting") return;
            // A commit notices the exit and starts the app again itself, if it gets that far.
            if (commit) mustRelaunch = true;
            else relaunch();
        },

        async allowQuit() {
            if (view.phase === "restarting") {
                if (view.error) abandon();
                return quitsByItself || abandoned;
            }
            if (!commit) {
                // Not cancelled: that would send the held messages just before the quit.
                abandon();
                return true;
            }
            const answer = answerQuit();
            if (!commit.cancelling) void cancelCommit(commit);
            return answer;
        },
    };
}

export { createRestartWait };
export type { RestartWait, RestartWaitDeps };
