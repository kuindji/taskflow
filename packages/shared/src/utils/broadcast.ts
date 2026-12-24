import type { SdkBroadcastResponse } from "../types/sdk";

/** Shown when the number of chats can't be loaded. */
export const BROADCAST_UNAVAILABLE_TEXT =
    "Couldn't load the chats. This machine may need a Taskflow update.";

export function broadcastTargetText(count: number, machine: string): string {
    if (count === 0) return `No running chats on ${machine}`;
    return count === 1 ? `To 1 chat on ${machine}` : `To all ${count} chats on ${machine}`;
}

/** What became of a broadcast, one sentence per line. */
export function broadcastResultLines(result: SdkBroadcastResponse): string[] {
    const { sent, queued, restarting, paused, failed } = result;
    const lines: string[] = [];
    if (sent > 0) lines.push(`Sent to ${sent} ${sent === 1 ? "chat" : "chats"}.`);
    if (queued > 0) {
        const when = restarting
            ? "after Taskflow restarts"
            : `when ${queued === 1 ? "its" : "their"} current turn ends`;
        lines.push(`${queued} will get it ${when}.`);
    }
    if (paused.length > 0) {
        lines.push(`Waiting in a paused queue: ${paused.map(({ label }) => label).join(", ")}.`);
    }
    for (const { label, error } of failed) lines.push(`${label}: ${error}`);
    return lines.length > 0 ? lines : ["No running chats got it."];
}
