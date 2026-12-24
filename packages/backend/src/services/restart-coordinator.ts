import { randomUUID } from "crypto";
import { hasBackgroundWork, withoutDevServers } from "@taskflow/shared";
import type {
    RestartBlocker,
    RestartCommitResult,
    RestartWaitStatus,
    SessionOwnerRef,
    SessionRef,
} from "@taskflow/shared";
import { DataDirChangingError, type DataDirGate } from "./data-dir-gate";
import type {
    RestartReport,
    RestartResumeEntry,
    RestartResumeFile,
    RestartResumeList,
} from "./restart-resume-file";
import type { SchedulerService } from "./scheduler-service";
import type { ChatActivity, SdkSessionManager } from "./sdk/sdk-session-manager";

interface RestartCommitOptions {
    /** Cut off what is still running. */
    force: boolean;
    /** Restart although the chats can't be saved, so none of them comes back by itself. */
    withoutList: boolean;
}

/** What the coordinator needs from the part that brings chats back after a restart. */
interface RestartResumerControl {
    /** Takes effect at once; settles when no try is between two steps. */
    pause(): Promise<void>;
    unpause(): void;
    unfinishedEntries(): RestartResumeEntry[];
    openReports(): RestartReport[];
}

interface RestartCoordinatorDeps {
    chats: Pick<
        SdkSessionManager,
        | "beginStopping"
        | "getStartedBy"
        | "isClosing"
        | "listActivity"
        | "setSendingHeld"
        | "settleSends"
        | "turnsStartedWhileStopping"
    >;
    sessions: {
        setLaunchFence(on: boolean): void;
        getLiveOrStartingOwner(sessionId: string): SessionOwnerRef | null;
        /** Null for a chat that is still being created. */
        getResumableChat(sessionId: string, owner: SessionOwnerRef): Promise<SessionRef | null>;
    };
    scheduler: Pick<SchedulerService, "listRuns" | "setHeld">;
    scheduleName(scheduleId: string): Promise<string | null>;
    /** One pid for each background command that only keeps a server running, by session id. */
    listDevServerPids(sessionIds: ReadonlySet<string>): Promise<Map<string, number[]>>;
    /** How many of a chat's background commands only kept a server running in the last scan. */
    countDevServers(sessionId: string): number;
    /** Synchronous, for the last check. */
    isProcessAlive(pid: number): boolean;
    /** Session ids of the live terminals. */
    listTerminals(): string[];
    gate: Pick<DataDirGate, "close" | "isClosed" | "isHeldBy" | "oldestInFlight" | "open">;
    resumer: RestartResumerControl;
    file: RestartResumeFile;
    /** Starts the shutdown, after which the process exits. */
    startShutdown(): void;
    limits?: Partial<typeof DEFAULT_LIMITS>;
}

interface RestartCancelOptions {
    /** An ordinary quit follows, so what is held must not go out right before it. */
    quitting?: boolean;
}

interface RestartCoordinator {
    /** Holds new messages and due schedules until `cancel` or the restart. */
    begin(waitId: string): Promise<RestartWaitStatus>;
    status(): Promise<RestartWaitStatus>;
    /** Also for an id it never saw, so a `begin` or `commit` that arrives late is refused. */
    cancel(
        waitId: string,
        options?: RestartCancelOptions,
    ): Promise<{ outcome: "cancelled" | "committed" }>;
    /** Saves the chats and starts the shutdown in one step. */
    commit(waitId: string, options: RestartCommitOptions): Promise<RestartCommitResult>;
    /** An ordinary quit, unless a commit already won. */
    onShutdownRequest(): void;
    /** To be called by the shutdown once the chats have stopped. */
    onSessionsStopped(): Promise<void>;
}

/** What has to be looked up before the state can be judged within one tick. */
interface Lookups {
    refs: Map<string, SessionRef>;
    devServers: Map<string, number[]>;
    scheduleNames: Map<string, string>;
}

type ListContent = Omit<RestartResumeList, "id">;

/** One run of `commit`, and what it has to undo unless it wins. */
interface Attempt {
    waitId: string;
    options: RestartCommitOptions;
    abort: AbortController;
    pausedResumer: boolean;
    fenced: boolean;
    /** Resolves when it has won or everything is undone; `result` may take longer. */
    ended: Promise<void>;
    markEnded(): void;
    result: Promise<RestartCommitResult>;
}

type AttemptOutcome = "committed" | "not-ready" | { failure: string };

const GATE_MESSAGE = "Taskflow is restarting. Try again in a moment.";
const DEFAULT_LIMITS = {
    /** For requests in progress to finish. */
    drainMs: 2_000,
    forcedDrainMs: 5_000,
    /** For queue saves, sends and resumes to get to a safe point. */
    settleMs: 2_000,
};
const MAX_LIST_TRIES = 3;

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Waits for `work`, but no longer than `timeoutMs` and not past an abort. */
async function waitAtMost(
    work: Promise<unknown>,
    timeoutMs: number,
    signal: AbortSignal,
): Promise<void> {
    if (signal.aborted) return;
    const end = Promise.withResolvers<undefined>();
    const stop = () => end.resolve(undefined);
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener("abort", stop, { once: true });
    try {
        await Promise.race([work, end.promise]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
    }
}

function abortOf(signal: AbortSignal): Promise<"not-ready"> {
    return new Promise((resolve) => {
        if (signal.aborted) resolve("not-ready");
        else signal.addEventListener("abort", () => resolve("not-ready"), { once: true });
    });
}

/** Chats that need the owner first, then the oldest first; without a start time last. */
function compareBlockers(a: RestartBlocker, b: RestartBlocker): number {
    const needsOwner = (blocker: RestartBlocker) =>
        blocker.kind === "chat" && blocker.state === "needs-you";
    if (needsOwner(a) !== needsOwner(b)) return needsOwner(a) ? -1 : 1;
    if (a.since === b.since) return 0;
    if (a.since === null) return 1;
    if (b.since === null) return -1;
    return a.since < b.since ? -1 : 1;
}

/**
 * Lets Taskflow restart without cutting off its chats. While a wait is on, new messages and
 * due schedules are held and `status` lists what is unfinished. A commit saves the list of
 * chats to resume, checks one last time and starts the shutdown, all in the same tick.
 */
function createRestartCoordinator(deps: RestartCoordinatorDeps): RestartCoordinator {
    const { chats, sessions, scheduler, gate, resumer, file } = deps;
    const limits = { ...DEFAULT_LIMITS, ...deps.limits };
    let waitingId: string | null = null;
    const refusedIds = new Set<string>();
    let held = false;
    /** The chats that were there when the hold began. */
    let chatsBeforeHold = new Set<string>();
    let running: Attempt | null = null;
    let committed: { list: RestartResumeList | null } | null = null;
    let quitting = false;

    const hasCommitted = () => committed !== null;

    function applyHolds(): void {
        const hold = waitingId !== null || running !== null;
        // An ordinary quit is stopping the chats: nothing may start any more.
        if (hold === held || (!hold && quitting)) return;
        held = hold;
        if (hold) chatsBeforeHold = new Set(chats.listActivity().map((chat) => chat.sessionId));
        scheduler.setHeld(hold);
        chats.setSendingHeld(hold);
        // A chat on its way back waits for this while sending is held.
        if (!hold) resumer.unpause();
    }

    /** `resuming` adds chats that may have stopped being live since they were noted. */
    async function lookUp(
        resuming: ReadonlyMap<string, SessionOwnerRef> = new Map(),
    ): Promise<Lookups> {
        const owners = new Map(resuming);
        const ids = new Set<string>();
        for (const { sessionId } of chats.listActivity()) {
            ids.add(sessionId);
            const owner = sessions.getLiveOrStartingOwner(sessionId);
            if (owner) owners.set(sessionId, owner);
        }
        const lookups: Lookups = {
            refs: new Map(),
            devServers: new Map(),
            scheduleNames: new Map(),
        };
        await Promise.all([
            ...[...owners].map(async ([sessionId, owner]) => {
                const ref = await sessions.getResumableChat(sessionId, owner);
                if (ref) lookups.refs.set(sessionId, ref);
            }),
            ...scheduler.listRuns().map(async ({ scheduleId }) => {
                const name = await deps.scheduleName(scheduleId);
                if (name !== null) lookups.scheduleNames.set(scheduleId, name);
            }),
            (async () => {
                lookups.devServers = await deps.listDevServerPids(ids);
            })(),
        ]);
        return lookups;
    }

    function isWaitingForWork(chat: ChatActivity, { devServers }: Lookups): boolean {
        // One may have exited since the look-up, while its command goes on.
        const servers = (devServers.get(chat.sessionId) ?? []).filter(deps.isProcessAlive);
        return hasBackgroundWork(withoutDevServers(chat.background, servers.length));
    }

    /**
     * Whether a restart cuts a chat's background work off. A scan that failed makes a restart wait,
     * but a forced one goes on: a chat that only left a server mustn't be told to continue then.
     */
    function losesWork({ sessionId, background }: ChatActivity): boolean {
        return hasBackgroundWork(withoutDevServers(background, deps.countDevServers(sessionId)));
    }

    function listBlockers(lookups: Lookups): RestartBlocker[] {
        const blockers: RestartBlocker[] = [];
        for (const chat of chats.listActivity()) {
            const state =
                chat.state ?? (isWaitingForWork(chat, lookups) ? ("background" as const) : null);
            if (state === null) continue;
            blockers.push({
                kind: "chat",
                sessionId: chat.sessionId,
                label: lookups.refs.get(chat.sessionId)?.label ?? "New chat",
                owner: sessions.getLiveOrStartingOwner(chat.sessionId) ?? {},
                state,
                since: chat.since,
            });
        }
        for (const { scheduleId, since } of scheduler.listRuns()) {
            const name = lookups.scheduleNames.get(scheduleId) ?? "Schedule";
            blockers.push({ kind: "schedule", scheduleId, name, since });
        }
        const request = gate.oldestInFlight();
        if (request) blockers.push({ kind: "request", ...request });
        return blockers.sort(compareBlockers);
    }

    async function status(): Promise<RestartWaitStatus> {
        const lookups = await lookUp();
        const scheduled = new Set(scheduler.listRuns().map((run) => run.sessionId));
        return {
            waiting: waitingId !== null,
            totalChats: chats.listActivity().length,
            blockers: listBlockers(lookups),
            terminals: deps.listTerminals().filter((id) => !scheduled.has(id)).length,
            devServers: [...lookups.devServers.values()].reduce(
                (sum, pids) => sum + pids.length,
                0,
            ),
        };
    }

    /** `resuming` are the chats that were being resumed when new launches were stopped. */
    function buildList(
        lookups: Lookups,
        resuming: ReadonlyMap<string, SessionOwnerRef>,
    ): ListContent {
        const carried = new Map(
            resumer.unfinishedEntries().map((entry) => [entry.sessionId, entry]),
        );
        const live = chats
            .listActivity()
            .filter((chat) => !chats.isClosing(chat.sessionId) && lookups.refs.has(chat.sessionId));
        const entries = new Map<string, RestartResumeEntry>();
        const reports = [...resumer.openReports()];

        for (const chat of live) {
            const { sessionId } = chat;
            const label = lookups.refs.get(sessionId)?.label ?? "";
            const starting = chat.state === "starting";
            const entry: RestartResumeEntry = {
                sessionId,
                label,
                cutOff:
                    !starting &&
                    (chat.turnActive ||
                        (isWaitingForWork(chat, lookups) && losesWork(chat)) ||
                        (chat.sendUnconfirmed && chat.hasTurns)),
                // A resume puts the queue on hold, and an unconfirmed message stays the first.
                queueHeld: starting || chat.queueHeld || chat.sendUnconfirmed,
                queued: chat.queued || chat.sendUnconfirmed,
                unread: chat.unread,
                unreadSince: chat.unreadSince,
                startedBySessionId: chats.getStartedBy(sessionId),
                heldChats: live
                    .filter(
                        (other) =>
                            !other.hasTurns &&
                            !chatsBeforeHold.has(other.sessionId) &&
                            chats.getStartedBy(other.sessionId) === sessionId,
                    )
                    .map((other) => other.sessionId),
            };
            const earlier = carried.get(sessionId);
            if (earlier) {
                entry.startedBySessionId ??= earlier.startedBySessionId;
                if (chat.stopped) {
                    // Stopped by the owner before its hand-off: that hand-off is off.
                    entry.queueHeld = true;
                } else {
                    entry.cutOff ||= earlier.cutOff;
                    // Its queue is on hold from the resume; what counts is why it was before,
                    // and whether something held it since.
                    entry.queueHeld = earlier.queueHeld || chat.sendUnconfirmed || chat.turnFailed;
                    entry.queued ||= earlier.queued;
                    // Its own result, or one that was seen since, replaces the earlier one.
                    if (!entry.unread && !chat.newerActivity) {
                        entry.unread = earlier.unread;
                        entry.unreadSince = earlier.unreadSince ?? null;
                    }
                    entry.heldChats = [...new Set([...earlier.heldChats, ...entry.heldChats])];
                }
            }
            entries.set(sessionId, entry);
            if (chat.sendUnconfirmed) {
                const owner = sessions.getLiveOrStartingOwner(sessionId) ?? {};
                reports.push({ sessionId, label, owner, kind: "check-message" });
            }
        }
        for (const sessionId of resuming.keys()) {
            const ref = lookups.refs.get(sessionId);
            if (entries.has(sessionId) || !ref) continue;
            entries.set(sessionId, {
                sessionId,
                label: ref.label,
                cutOff: false,
                queueHeld: true,
                queued: false,
                unread: false,
                unreadSince: null,
                startedBySessionId: null,
                heldChats: [],
                ...carried.get(sessionId),
            });
        }
        for (const [sessionId, entry] of carried) {
            if (!entries.has(sessionId)) entries.set(sessionId, entry);
        }

        return {
            entries: [...entries.values()].map((entry) => ({ ...entry, tried: false })),
            reports: [
                ...new Map(
                    reports.map((report) => [`${report.kind}:${report.sessionId}`, report]),
                ).values(),
            ],
        };
    }

    /** Does nothing more once the attempt is aborted; nobody waits for it then. */
    async function tryCommit(attempt: Attempt): Promise<AttemptOutcome> {
        const { force, withoutList } = attempt.options;
        const { signal } = attempt.abort;
        const isBlocked = (lookups: Lookups) => !force && listBlockers(lookups).length > 0;
        // This way out must also work when something can't be read.
        const lookUpIfUsed: typeof lookUp = async (resuming) =>
            force && withoutList
                ? { refs: new Map(), devServers: new Map(), scheduleNames: new Map() }
                : lookUp(resuming);

        const first = await lookUpIfUsed();
        if (signal.aborted || isBlocked(first)) return "not-ready";

        // Closed already: the data folder is moving, and a restart follows by itself.
        if (gate.isClosed) return "not-ready";
        const drained = await gate.close(force ? limits.forcedDrainMs : limits.drainMs, {
            message: GATE_MESSAGE,
            keepClosed: force,
            holder: attempt,
            signal,
        });
        if (signal.aborted || (!drained && !force)) return "not-ready";

        attempt.pausedResumer = true;
        const paused = resumer.pause().catch((error: unknown) => {
            console.error("[restart] Failed to pause resuming:", error);
        });
        await waitAtMost(
            Promise.all([chats.settleSends(limits.settleMs), paused]),
            limits.settleMs,
            signal,
        );
        if (signal.aborted || isBlocked(await lookUpIfUsed())) return "not-ready";
        if (signal.aborted) return "not-ready";

        sessions.setLaunchFence(true);
        attempt.fenced = true;
        const resuming = new Map<string, SessionOwnerRef>();
        for (const chat of chats.listActivity()) {
            if (chat.state !== "starting" || chats.isClosing(chat.sessionId)) continue;
            const owner = sessions.getLiveOrStartingOwner(chat.sessionId);
            if (owner) resuming.set(chat.sessionId, owner);
        }
        const id = randomUUID();
        for (let i = 0; i < MAX_LIST_TRIES; i++) {
            const lookups = await lookUpIfUsed(resuming);
            if (signal.aborted) return "not-ready";
            const content = withoutList ? null : buildList(lookups, resuming);
            if (content) await file.writePending({ id, ...content });

            // No `await` from here on: either all of this happens or none of it.
            if (signal.aborted || isBlocked(lookups)) return "not-ready";
            if (content) {
                const now = buildList(lookups, resuming);
                if (JSON.stringify(now) !== JSON.stringify(content)) continue;
                file.activatePending();
            } else {
                file.clearActive();
            }
            committed = { list: content && { id, ...content } };
            chats.beginStopping();
            deps.startShutdown();
            return "committed";
        }
        return { failure: "The chats kept changing while they were being saved." };
    }

    async function runAttempt(attempt: Attempt): Promise<RestartCommitResult> {
        let outcome: AttemptOutcome;
        try {
            // A save that hangs must not keep an aborted attempt from being undone.
            outcome = await Promise.race([tryCommit(attempt), abortOf(attempt.abort.signal)]);
        } catch (error) {
            console.error("[restart] Couldn't save the chats to resume:", error);
            outcome = { failure: errorMessage(error) };
        }
        // Whatever failed after it, the restart has begun.
        if (hasCommitted()) {
            attempt.markEnded();
            return { outcome: "committed" };
        }

        if (attempt.fenced) sessions.setLaunchFence(false);
        if (attempt.pausedResumer && !quitting) resumer.unpause();
        if (gate.isHeldBy(attempt)) gate.open();
        // Its turn comes after a write that hangs and before that of the next attempt.
        void file.discardPending().catch((error: unknown) => {
            console.error("[restart] Couldn't delete the unused list of chats:", error);
        });
        running = null;
        applyHolds();
        attempt.markEnded();
        if (outcome !== "committed" && outcome !== "not-ready") {
            return { outcome: "save-failed", message: outcome.failure };
        }
        return { outcome: "not-ready", status: await status() };
    }

    /** Whatever arrives for this wait from now on is refused, and its commit ends. */
    function retire(waitId: string): void {
        refusedIds.add(waitId);
        if (waitingId === waitId) waitingId = null;
        if (running?.waitId === waitId) running.abort.abort();
    }

    /** Whether a commit asks for more than the one that just ended without a restart. */
    function goesFurther(
        waitId: string,
        options: RestartCommitOptions,
        earlier: Attempt,
        result: RestartCommitResult,
    ): boolean {
        if (waitId !== earlier.waitId) return true;
        if (result.outcome === "not-ready") return options.force && !earlier.options.force;
        return options.withoutList && !earlier.options.withoutList;
    }

    return {
        async begin(waitId) {
            if (!hasCommitted() && !quitting && !refusedIds.has(waitId)) {
                if (gate.isClosed && !(running && gate.isHeldBy(running))) {
                    throw new DataDirChangingError();
                }
                for (const earlier of [waitingId, running?.waitId]) {
                    if (earlier && earlier !== waitId) retire(earlier);
                }
                waitingId = waitId;
                applyHolds();
            }
            return status();
        },

        status,

        async cancel(waitId, options) {
            if (!hasCommitted()) {
                if (options?.quitting) quitting = true;
                retire(waitId);
                if (running?.waitId === waitId) await running.ended;
                applyHolds();
            }
            return { outcome: hasCommitted() ? "committed" : "cancelled" };
        },

        async commit(waitId, options) {
            while (running) {
                const earlier = running;
                const result = await earlier.result;
                if (hasCommitted()) break;
                if (!goesFurther(waitId, options, earlier, result)) return result;
            }
            if (hasCommitted()) return { outcome: "committed" };
            const isReplaced = waitingId !== null && waitingId !== waitId;
            if (quitting || isReplaced || refusedIds.has(waitId)) {
                return { outcome: "not-ready", status: await status() };
            }
            const end = Promise.withResolvers<undefined>();
            const attempt: Attempt = {
                waitId,
                options,
                abort: new AbortController(),
                pausedResumer: false,
                fenced: false,
                ended: end.promise,
                markEnded: () => end.resolve(undefined),
                // Starts after `running` is set.
                result: Promise.resolve().then(() => runAttempt(attempt)),
            };
            running = attempt;
            applyHolds();
            return attempt.result;
        },

        onShutdownRequest() {
            if (hasCommitted()) return;
            quitting = true;
            running?.abort.abort();
            // What the shutdown stops isn't a chat that couldn't be resumed.
            void resumer.pause();
            // At once: the shutdown may not wait for a commit that is still saving.
            try {
                file.clearActive();
            } catch (error) {
                console.error("[restart] Couldn't delete the list of chats to resume:", error);
            }
        },

        async onSessionsStopped() {
            if (!committed) {
                await running?.ended;
                await file.removeAll();
                return;
            }
            const { list } = committed;
            if (!list) return;
            const started = new Set(chats.turnsStartedWhileStopping());
            const isCutOffLate = (entry: RestartResumeEntry) =>
                !entry.cutOff && started.has(entry.sessionId);
            if (!list.entries.some(isCutOffLate)) return;
            await file.update(list.id, (saved) => ({
                ...saved,
                entries: saved.entries.map((entry) =>
                    isCutOffLate(entry) ? { ...entry, cutOff: true } : entry,
                ),
            }));
        },
    };
}

export { createRestartCoordinator };
export type { RestartCoordinator, RestartResumerControl };
