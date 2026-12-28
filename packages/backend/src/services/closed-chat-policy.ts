import type { SessionOwnerRef, SessionRef } from "@taskflow/shared";
import { isAgentType } from "@taskflow/shared";
import type { ClosedChatEntry, ClosedChatStore } from "./closed-chat-store";
import { hasPriorSdkTurns } from "./sdk/prior-turns";
import { ownerIdOf } from "./session-owner";
import type { TaskStore } from "./task-store";

/** Whether closing this chat keeps it in history: an agent chat in which something was sent. */
export async function belongsInHistory(
    ref: SessionRef,
    owner: SessionOwnerRef,
    { store, taskStore }: { store: ClosedChatStore; taskStore: TaskStore },
): Promise<boolean> {
    if (owner.master || !isAgentType(ref.type) || ref.remoteControl) return false;
    // Only a used chat gets an entry. Its transcript may still be there, not in `session-logs`.
    if (store.get(ref.id)) return true;
    if (ref.mode === "sdk") {
        return hasPriorSdkTurns(await taskStore.readSdkSessionEvents(ownerIdOf(owner), ref.id));
    }
    // Absent on chats from before the field: a dead row is better than a lost chat.
    return ref.messaged !== false;
}

/** The history entry of a chat that closes now, or that goes back after a failed restore. */
export function closedChatEntry(ref: SessionRef, owner: SessionOwnerRef): ClosedChatEntry {
    const { closedAt, restoreError, flow: _flow, internal: _internal, ...stored } = ref;
    return {
        version: 1,
        // Restoring a chat mustn't restart a flow or schedule. Keep only the origin of its text.
        ref:
            ref.mode === "sdk" && (ref.flow || ref.internal)
                ? { ...stored, automatedOpening: true }
                : stored,
        owner,
        closedAt: closedAt ?? new Date().toISOString(),
        ...(restoreError !== undefined && { restoreError }),
    };
}
