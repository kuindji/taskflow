import type { SessionOwnerRef, SessionRef, Task } from "@taskflow/shared";
import { belongsInHistory, closedChatEntry } from "./closed-chat-policy";
import type { ClosedChatEntry, ClosedChatStore } from "./closed-chat-store";
import { ownerIdOf } from "./session-owner";
import type { TaskStore } from "./task-store";

interface ClosedChatDeps {
    store: ClosedChatStore;
    taskStore: TaskStore;
}

/** Repairs one chat. Nothing is lost when it fails: the next start tries again. */
async function attempt(sessionId: string, repair: () => Promise<void>): Promise<boolean> {
    try {
        await repair();
        return true;
    } catch (error) {
        console.error(`[closed-chats] Failed to repair ${sessionId}:`, error);
        return false;
    }
}

/**
 * The chat is open under `owner` and has an entry too: a close or a restore
 * stopped halfway. The open list wins, so the transcript goes to `session-logs`
 * and the entry goes. While `returning` is set the history copy is the good one
 * as long as it has content; otherwise the one in `session-logs` is.
 * `returnTranscript` does nothing when history has no copy. Throws when the
 * transcript can't be brought back; the entry then stays.
 */
export async function settleOpenChat(
    { store, taskStore }: ClosedChatDeps,
    entry: ClosedChatEntry,
    owner: SessionOwnerRef,
): Promise<void> {
    const sessionId = entry.ref.id;
    const log = await taskStore.statSdkSessionLog(ownerIdOf(owner), sessionId);
    if (entry.returning || !log?.size) {
        await store.returnTranscript(sessionId, owner);
    }
    await attempt(sessionId, () => store.forget(sessionId));
}

/**
 * The task was archived with these chats still in it: by another instance, or
 * by a crash. All of them are stored before the task file is written, once: a
 * crash can tear it, and with it every ref it still holds. A ref in `stale` is
 * open elsewhere, so it only goes: a later start must not take the chat for this
 * task's.
 */
async function closeArchivedChats(
    { store, taskStore }: ClosedChatDeps,
    task: Task,
    refs: SessionRef[],
    stale: SessionRef[],
): Promise<void> {
    const owner = { taskId: task.id };
    const closed = new Set(stale.map((ref) => ref.id));
    const stored = new Set<string>();
    for (const ref of refs) {
        const done = await attempt(ref.id, async () => {
            // A `returning` entry is from an earlier close: a restore cut short put what
            // still counts on the ref, and a chat resumed since has cleared it there.
            const entry = store.get(ref.id);
            const existing = entry?.returning ? undefined : entry;
            if (!entry && ref.mode === "sdk") {
                await taskStore.reclaimSdkTranscript(task.id, ref.id);
            }
            if (!(await belongsInHistory(ref, owner, { store, taskStore }))) return;
            await store.put(
                closedChatEntry(
                    {
                        ...(existing?.ref ?? ref),
                        closedAt: ref.closedAt ?? existing?.closedAt,
                        restoreError: ref.restoreError ?? existing?.restoreError,
                    },
                    owner,
                ),
            );
            stored.add(ref.id);
        });
        if (done) closed.add(ref.id);
    }
    if (closed.size === 0) return;
    try {
        await taskStore.updateArchived(task.id, (current) => ({
            sessions: current.sessions.filter((session) => !closed.has(session.id)),
        }));
    } catch (error) {
        console.error(`[closed-chats] Failed to update archived task ${task.id}:`, error);
    }
    // Whatever happened, a chat that a record still lists is not closed: the write
    // failed, or another instance is unarchiving the task. An error alone proves
    // nothing, since the write may have worked.
    const records = [await taskStore.getTask(task.id), await taskStore.getArchived(task.id)];
    for (const { id } of records.flatMap((record) => record?.sessions ?? [])) {
        const entry = stored.has(id) ? store.get(id) : undefined;
        if (entry) await attempt(id, () => settleOpenChat({ store, taskStore }, entry, owner));
    }
}

/**
 * Finish what a crash left half done, so every chat of this instance is either
 * open or in history. Entries whose owner can't be found stay: an unreadable
 * task file looks the same as a deleted one. Runs at start-up, before
 * `repairMovedSessions`; the orphan sweep clears the logs it leaves.
 */
export async function repairClosedChats(
    deps: ClosedChatDeps & { instanceId: string },
): Promise<void> {
    const { store, taskStore, instanceId } = deps;
    // The archive first: a task another instance archives in between is then missed
    // until the next start, instead of its chats being taken for open ones.
    const archived = await taskStore.listArchived();
    const [tasks, projects] = await Promise.all([taskStore.listTasks(), taskStore.listProjects()]);
    const isOwn = (session: SessionRef) => session.instance === instanceId;
    const open = new Map<string, SessionOwnerRef>();
    const note = (owner: SessionOwnerRef, sessions: SessionRef[]) => {
        for (const session of sessions) if (isOwn(session)) open.set(session.id, owner);
    };
    for (const task of tasks) note({ taskId: task.id }, task.sessions);
    for (const project of projects) note({ projectId: project.id }, project.sessions);
    note({ master: true }, taskStore.getMasterSessions());

    for (const entry of store.all()) {
        const owner = open.get(entry.ref.id);
        if (owner) await attempt(entry.ref.id, () => settleOpenChat(deps, entry, owner));
    }
    const activeIds = new Set(tasks.map((task) => task.id));
    const onlyArchived = archived.filter((task) => !activeIds.has(task.id));
    for (const task of archived) {
        if (!activeIds.has(task.id)) continue;
        const ids = new Set(task.sessions.filter(isOwn).map((ref) => ref.id));
        await attempt(task.id, () => taskStore.dropArchivedRefsOfActiveTask(task.id, ids));
    }
    // A crashed move can leave a chat on two tasks. As in `repairMovedSessions`, the
    // one with the log keeps it.
    const keeper = new Map<string, string>();
    for (const task of onlyArchived) {
        for (const { id } of task.sessions.filter(isOwn)) {
            if (!keeper.has(id) || (await taskStore.hasSessionLog(task.id, id))) {
                keeper.set(id, task.id);
            }
        }
    }
    for (const task of onlyArchived) {
        const own = task.sessions.filter(isOwn);
        const refs = own.filter((ref) => !open.has(ref.id) && keeper.get(ref.id) === task.id);
        const stale = own.filter((ref) => !refs.includes(ref));
        await attempt(task.id, () => closeArchivedChats(deps, task, refs, stale));
    }
}
