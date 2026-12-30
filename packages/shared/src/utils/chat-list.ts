import type { SessionRef, TaskWorktree } from "../types/task";
import { attentionReasonText, type Attention } from "./attention";
import type { DisplaySessionStatus } from "./display-status";
import { shortElapsed } from "./short-elapsed";
import { getWorktreeState } from "./worktree-state";

/** In the order the groups are listed. */
const GROUPS = [
    { id: "needs-you", title: "Needs you" },
    { id: "your-turn", title: "Your turn" },
    { id: "unsent", title: "Unsent answers" },
    { id: "working", title: "Working" },
    { id: "idle", title: "Idle" },
    { id: "interrupted", title: "Interrupted" },
] as const;

type ChatGroupId = (typeof GROUPS)[number]["id"];

/** Where an open chat is in the chat list, and what its row says. */
export interface ChatState {
    group: ChatGroupId;
    /** In words: "needs approval", "working"… */
    text: string;
    /** What the dot shows; undefined is a hollow ring. */
    status: DisplaySessionStatus | undefined;
}

export interface OpenChatGroup<T> {
    id: ChatGroupId;
    title: string;
    /** Never empty; the newest chat first. */
    rows: T[];
}

/** `attention` is null for every agent in a terminal: only its status tells that it has finished. */
export function chatStateOf(
    session: Pick<SessionRef, "mode" | "state">,
    status: DisplaySessionStatus | undefined,
    attention: Attention | null,
): ChatState {
    if (attention) {
        const text = attentionReasonText(attention.reason);
        if (attention.reason === "unsent") return { group: "unsent", text, status };
        if (attention.reason === "finished") {
            return { group: "your-turn", text, status: "attention" };
        }
        return { group: "needs-you", text, status: "input" };
    }
    if (session.state === "interrupted") {
        return { group: "interrupted", text: "interrupted", status: undefined };
    }
    if (session.mode !== "sdk" && status === "attention") {
        return { group: "your-turn", text: attentionReasonText("finished"), status };
    }
    if (status === "working") return { group: "working", text: "working", status };
    // A chat stays "initializing" until its first message, however long that takes.
    if (session.mode === "sdk" && status === "initializing" && session.state !== "resuming") {
        return { group: "idle", text: "not started", status: undefined };
    }
    if (status === "initializing" || session.state === "resuming") {
        return { group: "working", text: "starting", status: "initializing" };
    }
    return { group: "idle", text: "idle", status: undefined };
}

function timeOf(iso: string): number {
    const time = Date.parse(iso);
    return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/** Ties go by session id, so every client shows the same order. */
export function groupOpenChats<
    T extends { sessionId: string; createdAt: string; state: ChatState },
>(rows: readonly T[]): OpenChatGroup<T>[] {
    const sorted = [...rows].sort((a, b) => {
        const aTime = timeOf(a.createdAt);
        const bTime = timeOf(b.createdAt);
        if (aTime !== bTime) return aTime > bTime ? -1 : 1;
        return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
    });
    return GROUPS.map(({ id, title }) => ({
        id,
        title,
        rows: sorted.filter((row) => row.state.group === id),
    })).filter((group) => group.rows.length > 0);
}

/**
 * The branch a chat's files are on; null when none is checked out or known. `worktree` is null for
 * a project's own chat, and the parent's for a subtask. `reported` comes from the worktree's change
 * stats: undefined before the first ones, null on a detached HEAD.
 */
export function chatBranch(
    worktree: TaskWorktree | null,
    reported: string | null | undefined,
    projectBranch: string | null | undefined,
): string | null {
    const state = worktree ? getWorktreeState(worktree) : "disabled";
    if (state === "disabled") return projectBranch ?? null;
    if (state !== "ready") return null;
    return reported === undefined ? (worktree?.branch ?? null) : reported;
}

/** `shortElapsed`, or null when `iso` isn't a date. */
export function chatAge(iso: string, now: Date): string | null {
    return Number.isNaN(Date.parse(iso)) ? null : shortElapsed(iso, now);
}
