import { AGENT_DISPLAY_NAMES, isAgentType } from "../types/agent";
import type { PhoneAlertSettings } from "../types/mobile";
import type { ChatNotifications, SessionRef, Task } from "../types/task";
import type { SdkPendingAttentionKind } from "./pending-kind";

export type SessionAlertKind = SdkPendingAttentionKind | "waiting";

export const DEFAULT_PHONE_ALERT_SETTINGS: PhoneAlertSettings = {
    enabled: false,
    requests: true,
    finished: false,
};

/** Whether a phone alerts for a chat. The chat's own setting beats the main switch only. */
export function wantsSessionAlert(
    settings: PhoneAlertSettings,
    chat: ChatNotifications | undefined,
    kind: SessionAlertKind,
): boolean {
    const wantsChat = chat ? chat === "on" : settings.enabled;
    return wantsChat && (kind === "waiting" ? settings.finished : settings.requests);
}

/** What the phone calls the master workspace, in its sidebar and in alerts. */
export const MASTER_WORKSPACE_TITLE = "Master Workspace";

/** The longest alert text, ellipsis included: what iOS shows of a notification. */
const ALERT_TEXT_MAX = 178;

const NEEDS: Record<SessionAlertKind, string> = {
    approval: "needs approval",
    question: "has a question",
    plan: "has a plan ready",
    waiting: "is waiting for you",
};

export function sessionAlertText(
    agentType: SessionRef["type"],
    workspaceTitle: string,
    kind: SessionAlertKind,
): string {
    const name = isAgentType(agentType) ? AGENT_DISPLAY_NAMES[agentType] : "Terminal";
    const text = `${name} ${NEEDS[kind]} in ${workspaceTitle}`;
    if (text.length <= ALERT_TEXT_MAX) return text;
    const kept = text.slice(0, ALERT_TEXT_MAX - 1);
    // A cut between the halves of a surrogate pair leaves the first half behind.
    return `${kept.replace(/[\uD800-\uDBFF]$/, "")}…`;
}

/**
 * A task's title for an alert. It passes through Apple, so an untitled task isn't called by its
 * description, which can be the prompt.
 */
export function alertTaskTitle(task: Pick<Task, "title">): string {
    return task.title.trim() || "an untitled task";
}
