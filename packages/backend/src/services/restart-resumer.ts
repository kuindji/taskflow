import type { SessionOwnerRef, SessionRef } from "@taskflow/shared";
import type { ClientContext } from "../ws/router";
import type { NotificationInput } from "./notify";
import type { RestartResumerControl } from "./restart-coordinator";
import type { RestartReport, RestartResumeEntry, RestartResumeFile } from "./restart-resume-file";
import type { SdkSessionManager } from "./sdk/sdk-session-manager";

/** Measured with 15 Claude chats: more at a time isn't faster and slows down each one. */
const RESTART_RESUME_CONCURRENCY = 5;
/** Longer than for other starts: each chat gets one try, on a machine that is just as busy. */
const START_TIMEOUT_MS = 60_000;
/** An agent that takes longer to answer its message is left to itself. */
const HAND_OFF_TIMEOUT_MS = 30_000;
const CONTINUE_MESSAGE =
    "Taskflow restarted and stopped you partway through. Background commands you had started were stopped too. Check whether your last step finished before repeating it, then continue. If you were waiting for an answer or approval, ask again.";

interface FoundSession {
    session: SessionRef;
    owner: SessionOwnerRef;
}

interface RestartResumerDeps {
    file: Pick<RestartResumeFile, "read" | "removeList" | "update">;
    sessions: {
        findSession(sessionId: string): Promise<FoundSession | null>;
        resumeSession(
            sessionId: string,
            cols?: number,
            rows?: number,
            ctx?: ClientContext,
            opts?: {
                startTimeoutMs?: number;
                onSessionExited?: (sessionId: string, exitCode: number, stopped?: boolean) => void;
                startedBySessionId?: string;
                continues?: boolean;
            },
        ): Promise<string>;
        /** Rejects unless this phone may resume the chat. */
        assertResumableFromMobile(sessionId: string, ctx: ClientContext): Promise<void>;
    };
    chats: Pick<
        SdkSessionManager,
        | "continueAfterRestart"
        | "isClosing"
        | "listActivity"
        | "restoreStartedBy"
        | "stopWaitingToContinue"
    >;
    projectIdOfTask(taskId: string): Promise<string | null>;
    /** Saves the notification and tells the clients; the one with the same id only once. */
    notify(notification: NotificationInput): Promise<unknown>;
    /** Shorter in tests. */
    handOffTimeoutMs?: number;
}

interface RestartResumer extends RestartResumerControl {
    /** To be awaited before the server listens. */
    load(): Promise<void>;
    /** Settles when every listed chat was tried and the owner was told about failures. */
    start(): Promise<void>;
    /** From `load` on, if there is a list, until `start` has settled. */
    isRunning(): boolean;
    /** Resumes a listed chat right away, or joins its resume; null when it isn't waiting. */
    resumeNow(
        sessionId: string,
        cols?: number,
        rows?: number,
        ctx?: ClientContext,
        /** The chat that asks for it; its phones are linked to this one, too. */
        startedBySessionId?: string,
    ): Promise<string> | null;
}

interface ResumeRequest {
    cols?: number;
    rows?: number;
    ctx?: ClientContext;
    startedBySessionId?: string;
}

interface ListedChat {
    entry: RestartResumeEntry;
    /** Empty until it is being resumed. */
    owner: SessionOwnerRef;
    tried: boolean;
    /** Its one try. Settles when it is live, before the hand-off. */
    resume: Promise<string> | null;
    resumeEnded: boolean;
    /** From here on it is an ordinary live chat. */
    handedOff: boolean;
    finished: boolean;
    settled: ReturnType<typeof Promise.withResolvers<undefined>>;
}

/** Cut-off chats, then those with queued messages; those that wait for others come last. */
function rank({ heldChats, cutOff, queued }: RestartResumeEntry): number {
    return (heldChats.length > 0 ? 3 : 0) + (cutOff ? 0 : queued ? 1 : 2);
}

function reportMessage(reports: readonly RestartReport[]): string {
    const labels = (kind: RestartReport["kind"]) =>
        reports.filter((report) => report.kind === kind).map((report) => report.label);
    const failed = labels("not-resumed");
    const unsure = labels("check-message");
    const parts: string[] = [];
    if (failed.length > 0) {
        const count = failed.length === 1 ? "1 chat" : `${failed.length} chats`;
        parts.push(`Couldn't resume ${count} after the restart: ${failed.join(", ")}.`);
    }
    if (unsure.length > 0) {
        parts.push(`Check whether the last message arrived in: ${unsure.join(", ")}.`);
    }
    return parts.join(" ");
}

/**
 * Brings the chats on the resume list back after a restart, each with one try. A chat goes
 * through these steps: marked as tried in the file, resumed, handed its message and queue,
 * taken off the list. A pause lets no chat go on to its next step, so the next restart can
 * carry over whatever wasn't handed off yet.
 */
function createRestartResumer(deps: RestartResumerDeps): RestartResumer {
    const { file, sessions, chats } = deps;
    let listId: string | null = null;
    let running = false;
    const listed = new Map<string, ListedChat>();
    let reports: RestartReport[] = [];
    /** The file can't be saved, so nothing more is tried. */
    let givenUp = false;

    let paused = false;
    let nextUnpause = Promise.withResolvers<undefined>();
    let runningSteps = 0;
    let idle = Promise.withResolvers<undefined>();

    const unfinished = () => [...listed.values()].filter((chat) => !chat.finished);
    const isWaiting = (chat: ListedChat) => !chat.finished && chat.resume === null && !givenUp;

    async function whenUnpaused(): Promise<void> {
        while (paused) await nextUnpause.promise;
    }

    async function runStep<T>(work: () => Promise<T>): Promise<T> {
        // Checked in the tick in which the step begins.
        while (paused) await nextUnpause.promise;
        runningSteps++;
        try {
            return await work();
        } finally {
            if (--runningSteps === 0) {
                idle.resolve(undefined);
                idle = Promise.withResolvers();
            }
        }
    }

    /** Writes everything as it is by then, which also makes up for a save that failed. */
    async function save(): Promise<void> {
        if (listId === null) return;
        await file.update(listId, (saved) => ({
            ...saved,
            entries: unfinished().map(({ entry, tried }) => ({ ...entry, tried })),
            reports: [...reports],
        }));
    }

    async function saveOrLog(): Promise<void> {
        await save().catch((error: unknown) => {
            console.error("[restart] Couldn't update the list of chats to resume:", error);
        });
    }

    /** Undefined when it can't be read. */
    async function lookUp(sessionId: string) {
        try {
            return await sessions.findSession(sessionId);
        } catch (error) {
            console.error(`[restart] Couldn't look up ${sessionId}:`, error);
            return undefined;
        }
    }

    function finish(chat: ListedChat, report?: RestartReport): void {
        if (chat.finished) return;
        chat.finished = true;
        if (report) reports.push(report);
        chat.settled.resolve(undefined);
    }

    /** Kept for the report, by when its session may be gone. */
    function noteSession(chat: ListedChat, found: FoundSession): void {
        chat.owner = found.owner;
        chat.entry = { ...chat.entry, label: found.session.label };
    }

    function notResumed({ entry, owner }: ListedChat): RestartReport {
        const { sessionId, label } = entry;
        return { sessionId, label, owner, kind: "not-resumed" };
    }

    /** Its session goes with it, so there is nothing to carry over or to look up later. */
    function onAgentExited(chat: ListedChat): void {
        // After the hand-off its message fails; when the owner closes it, nobody is told.
        if (chat.finished || chat.handedOff || chats.isClosing(chat.entry.sessionId)) return;
        finish(chat, notResumed(chat));
        void saveOrLog();
    }

    /** Only final once nothing is paused: until then the next restart gives it another try. */
    async function fail(chat: ListedChat): Promise<void> {
        const { sessionId } = chat.entry;
        const closing = chats.isClosing(sessionId);
        let found: Awaited<ReturnType<typeof lookUp>>;
        do {
            if (!closing && !chat.handedOff) await whenUnpaused();
            // After the wait, in which the owner may have closed it.
            found = await lookUp(sessionId);
        } while (paused && !closing && !chat.handedOff);
        if (found) noteSession(chat, found);
        // An agent that ends by itself after the hand-off takes its session along, too.
        const closed = closing || chats.isClosing(sessionId) || (found === null && !chat.handedOff);
        finish(chat, closed ? undefined : notResumed(chat));
        await saveOrLog();
    }

    async function resume(chat: ListedChat, request: ResumeRequest): Promise<string> {
        const { cols, rows, ctx } = request;
        const { sessionId, startedBySessionId } = chat.entry;
        try {
            await runStep(async () => {
                chat.tried = true;
                try {
                    await save();
                } catch (error) {
                    // Trying anyway could repeat it after a crash, and so could the others.
                    const others = unfinished().filter(isWaiting);
                    givenUp = true;
                    for (const other of others) void fail(other);
                    throw error;
                }
            });
            await runStep(async () => {
                const found = await sessions.findSession(sessionId);
                if (found?.session.state !== "interrupted") {
                    finish(chat);
                    void saveOrLog();
                    throw new Error(
                        found ? "Session is not interrupted" : `Session not found: ${sessionId}`,
                    );
                }
                noteSession(chat, found);
            });
            const resumedId = await runStep(async () => {
                const id = await sessions.resumeSession(sessionId, cols, rows, ctx, {
                    startTimeoutMs: START_TIMEOUT_MS,
                    onSessionExited: (_id, _exitCode, stopped) => {
                        if (!stopped) onAgentExited(chat);
                    },
                    startedBySessionId: request.startedBySessionId,
                    continues: true,
                });
                if (startedBySessionId !== null) {
                    chats.restoreStartedBy(sessionId, startedBySessionId);
                }
                return id;
            });
            void handOff(chat);
            return resumedId;
        } catch (error) {
            if (!chat.finished) {
                console.error(`[restart] Couldn't resume ${sessionId}:`, error);
                void fail(chat);
            }
            throw error;
        } finally {
            chat.resumeEnded = true;
        }
    }

    function tryChat(chat: ListedChat, request: ResumeRequest = {}): Promise<string> {
        if (!chat.resume) {
            chat.resume = resume(chat, request);
            // Reported by `fail`; whoever asked for it gets the error as well.
            chat.resume.catch(() => undefined);
        }
        return chat.resume;
    }

    /** What to tell a chat about the ones it started during the wait. */
    async function describeHeldChats(heldChats: readonly string[]): Promise<string | null> {
        const running: string[] = [];
        const failed: string[] = [];
        const onHold: string[] = [];
        for (const sessionId of heldChats) {
            const found = await sessions.findSession(sessionId);
            const activity = chats.listActivity().find((chat) => chat.sessionId === sessionId);
            const report = reports.find(
                (r) => r.sessionId === sessionId && r.kind === "not-resumed",
            );
            if (found?.session.state === "live" && activity) {
                // As it is now: the owner may have released or stopped it since the hand-off.
                (activity.queueHeld ? onHold : running).push(found.session.label);
            } else if (found?.session.state === "interrupted" || report) {
                failed.push(found?.session.label ?? report?.label ?? "");
            }
            // Otherwise the owner has closed it.
        }
        const parts = [
            running.length > 0 && `The chats you started are running now: ${running.join(", ")}.`,
            failed.length > 0 && `These didn't start: ${failed.join(", ")}.`,
            onHold.length > 0 && `Waiting for the owner: ${onHold.join(", ")}.`,
        ].filter((part) => part !== false);
        return parts.length > 0 ? ["Taskflow has restarted.", ...parts].join(" ") : null;
    }

    async function handOff(chat: ListedChat): Promise<void> {
        const { sessionId, cutOff, queueHeld, unread, unreadSince, heldChats } = chat.entry;
        try {
            for (const id of heldChats) await listed.get(id)?.settled.promise;
            while (!chat.finished) {
                let retry = nextUnpause.promise;
                await runStep(async () => {
                    retry = nextUnpause.promise;
                    const parts = [
                        cutOff ? CONTINUE_MESSAGE : null,
                        await describeHeldChats(heldChats),
                    ].filter((part) => part !== null);
                    const slow = Promise.withResolvers<"slow">();
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const sending = chats.continueAfterRestart(sessionId, {
                        message: parts.length > 0 ? parts.join("\n\n") : null,
                        releaseQueue: !queueHeld,
                        unread,
                        unreadSince: unreadSince ?? null,
                        mayHandOff: () => {
                            if (paused) return false;
                            chat.handedOff = true;
                            timer = setTimeout(
                                () => slow.resolve("slow"),
                                deps.handOffTimeoutMs ?? HAND_OFF_TIMEOUT_MS,
                            );
                            return true;
                        },
                    });
                    const result = await Promise.race([sending, slow.promise]).finally(() =>
                        clearTimeout(timer),
                    );
                    if (result === "slow") {
                        // It shows as working; the other chats and the report don't wait for it.
                        sending.catch((error: unknown) => {
                            console.error(`[restart] Couldn't continue ${sessionId}:`, error);
                            return reportLate(chat);
                        });
                    }
                    if (result === "paused") return;
                    finish(chat);
                    await saveOrLog();
                });
                // Sending may be held without a pause; an unpause follows in both cases.
                if (!chat.finished) await retry;
            }
        } catch (error) {
            console.error(`[restart] Couldn't continue ${sessionId}:`, error);
            // It may have failed before the chat was asked to go on.
            chats.stopWaitingToContinue(sessionId);
            await fail(chat);
        }
    }

    /** False when it can't be saved. */
    async function notifyOwner(id: string, about: readonly RestartReport[]): Promise<boolean> {
        const first = about.find((report) => report.kind === "not-resumed") ?? about[0];
        try {
            const owner = (await lookUp(first.sessionId))?.owner ?? first.owner;
            const taskProjectId = owner.taskId ? await deps.projectIdOfTask(owner.taskId) : null;
            await deps.notify({
                id: `restart-${id}`,
                projectId: owner.projectId ?? taskProjectId ?? "",
                taskId: owner.taskId,
                sessionId: first.sessionId,
                message: reportMessage(about),
            });
            return true;
        } catch (error) {
            console.error("[restart] Couldn't report the chats that didn't resume:", error);
            return false;
        }
    }

    /** For a chat whose agent refused its message when it was off the list already. */
    async function reportLate(chat: ListedChat): Promise<void> {
        const { sessionId } = chat.entry;
        const activity = chats.listActivity().find((other) => other.sessionId === sessionId);
        // Ended by a quit, the next restart or the owner.
        if (paused || chats.isClosing(sessionId) || activity?.stopped) return;
        await notifyOwner(`${listId}-${sessionId}`, [notResumed(chat)]);
    }

    async function reportToOwner(id: string): Promise<void> {
        if (reports.length > 0) {
            // Otherwise the list stays, so the next start reports it.
            if (!(await notifyOwner(id, reports))) return;
            reports = [];
        }
        await file.removeList(id).catch((error: unknown) => {
            console.error("[restart] Couldn't delete the list of chats to resume:", error);
        });
    }

    return {
        async load() {
            const list = await file.read();
            if (!list) return;
            listId = list.id;
            running = true;
            reports = [...list.reports];
            for (const { tried, ...entry } of list.entries) {
                if (!tried) {
                    listed.set(entry.sessionId, {
                        entry,
                        owner: {},
                        tried,
                        resume: null,
                        resumeEnded: false,
                        handedOff: false,
                        finished: false,
                        settled: Promise.withResolvers(),
                    });
                    continue;
                }
                // Taskflow ended in the middle of its try.
                const found = await lookUp(entry.sessionId);
                if (found === null) continue;
                reports.push({
                    sessionId: entry.sessionId,
                    label: found?.session.label ?? entry.label,
                    owner: found?.owner ?? {},
                    kind: "not-resumed",
                });
            }
        },

        async start() {
            const id = listId;
            if (id === null) return;
            const all = [...listed.values()];
            const queue = all.sort((a, b) => rank(a.entry) - rank(b.entry)).values();
            const work = async () => {
                for (const chat of queue) {
                    await whenUnpaused();
                    if (isWaiting(chat)) await tryChat(chat).catch(() => undefined);
                }
            };
            await Promise.all(Array.from({ length: RESTART_RESUME_CONCURRENCY }, work));
            await Promise.all(all.map((chat) => chat.settled.promise));
            await runStep(() => reportToOwner(id));
            running = false;
        },

        resumeNow(sessionId, cols, rows, ctx, startedBySessionId) {
            const chat = listed.get(sessionId);
            if (!chat || chat.resumeEnded || (chat.resume === null && !isWaiting(chat)))
                return null;
            return (async () => {
                // First, so that a phone that may not resume it doesn't use up its try.
                if (ctx?.principal === "mobile") {
                    await sessions.assertResumableFromMobile(sessionId, ctx);
                }
                return tryChat(chat, { cols, rows, ctx, startedBySessionId });
            })();
        },

        async pause() {
            paused = true;
            if (runningSteps > 0) await idle.promise;
        },

        unpause() {
            paused = false;
            nextUnpause.resolve(undefined);
            nextUnpause = Promise.withResolvers();
        },

        unfinishedEntries: () =>
            unfinished()
                .filter((chat) => !chat.handedOff)
                .map((chat) => chat.entry),

        openReports: () => [...reports],

        isRunning: () => running,
    };
}

export { createRestartResumer };
export type { RestartResumer };
