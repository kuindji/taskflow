import type { RestartReason } from "@taskflow/shared";

export function restartNowLabel(reason: RestartReason | null): string {
    return reason === "restart" ? "Restart now" : "Update now";
}

export function unreachableText(reason: RestartReason | null): string {
    const action = reason === "restart" ? "Restarting" : "Updating";
    return `Taskflow's backend isn't answering. ${action} now may stop chats without resuming them.`;
}
