import type { SessionRef, Task } from "@taskflow/shared";
import { belongsInHistory, closedChatEntry } from "./closed-chat-policy";
import type { ClosedChatEntry, ClosedChatStore } from "./closed-chat-store";
import { ownerIdOf } from "./session-owner";
import type { TaskStore } from "./task-store";

interface RepairDeps {
    store: ClosedChatStore;
    taskStore: TaskStore;
    instanceId: string;
}

/**
 * The chat is open and has an entry too: a close or a restore stopped halfway.
 * The open list wins, so the transcript goes to `session-logs` and the entry
 * goes. While `returning` is set the history copy is the good one as long as it
 * has content; otherwise the one in `session-logs` is. `returnTranscript` does
 * nothing when history has no copy.
 */
async function settleOpenChat(
    { store, taskStore }: RepairDeps,
    entry: ClosedChatEntry,
): Promise<void> {
    const sessionId = entry.ref.id;
    const log = await taskStore.statSdkSessionLog(ownerIdOf(entry.owner), sessionId);
    if (entry.returning || !log?.size) await store.returnTranscript(sessionId);
    await store.forget(sessionId);
}

/** The task was archived with this chat still in it: by another instance, or by a crash. */
async function closeArchivedChat(
    { store, taskStore }: RepairDeps,
    task: Task,
    ref: SessionRef,
): Promise<void> {
    const owner = { taskId: task.id };
    const existing = store.get(ref.id);
    if (existing || (await belongsInHistory(ref, owner, taskStore))) {
        await store.put(
            closedChatEntry(
                {
                    ...ref,
                    closedAt: ref.closedAt ?? existing?.closedAt,
                    restoreError: ref.restoreError ?? existing?.restoreError,
                },
                owner,
            ),
        );
    }
    await taskStore.updateArchived(task.id, (current) => ({
        sessions: current.sessions.filter((session) => session.id !== ref.id),
    }));
}

/**
 * Finish what a crash left half done, so every chat of this instance is either
 * open or in history. Entries whose owner can't be found stay: an unreadable
 * task file looks the same as a deleted one. Runs at start-up, before
 * `repairMovedSessions`; the orphan sweep clears the logs it leaves.
 */
export async function repairClosedChats(deps: RepairDeps): Promise<void> {
    const { store, taskStore, instanceId } = deps;
    const [tasks, projects, archived] = await Promise.all([
        taskStore.listTasks(),
        taskStore.listProjects(),
        taskStore.listArchived(),
    ]);
    const isOwn = (session: SessionRef) => session.instance === instanceId;
    const open = new Set(
        [...tasks, ...projects, { sessions: taskStore.getMasterSessions() }].flatMap((owner) =>
            owner.sessions.filter(isOwn).map((session) => session.id),
        ),
    );
    const attempt = async (sessionId: string, repair: () => Promise<void>) => {
        try {
            await repair();
        } catch (error) {
            // Nothing is lost: the next start tries again.
            console.error(`[closed-chats] Failed to repair ${sessionId}:`, error);
        }
    };

    for (const entry of store.all()) {
        if (open.has(entry.ref.id)) {
            await attempt(entry.ref.id, () => settleOpenChat(deps, entry));
        }
    }
    for (const task of archived) {
        for (const ref of task.sessions) {
            if (!isOwn(ref) || open.has(ref.id)) continue;
            await attempt(ref.id, () => closeArchivedChat(deps, task, ref));
        }
    }
}
