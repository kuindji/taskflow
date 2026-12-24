import { isAgentType } from "../types/agent";
import type { ClosedChat, HistoryChat, OpenChat } from "../types/closed-chat";
import type { SessionRef } from "../types/task";
import { MSG } from "../constants";
import { isUnsupportedRequest } from "./unsupported-request";

const CHATS_EMPTY = "Chats appear here, and stay for 30 days after you close them.";
const CLOSED_CHATS_OUTDATED = "Update Taskflow on this machine to see closed chats.";

/** Whether the list request failed because the machine's Taskflow has no chat history yet. */
function isClosedChatsOutdated(error: unknown): boolean {
    return isUnsupportedRequest(error, MSG.CLOSED_CHAT_LIST);
}

/**
 * The open chats of a task or project, newest first, then its closed ones in the order given.
 * A chat being closed or restored can be in both lists for a moment: then it is open.
 */
function chatHistory(sessions: SessionRef[], closed: ClosedChat[]): HistoryChat[] {
    const open = sessions
        .flatMap(({ id, type, mode = "cli", label, createdAt, remoteControl }): OpenChat[] =>
            isAgentType(type) && !remoteControl
                ? [{ id, type, mode, label, createdAt, open: true }]
                : [],
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const openIds = new Set(open.map((chat) => chat.id));
    return [...open, ...closed.filter((chat) => !openIds.has(chat.id))];
}

function isOpenChat(chat: HistoryChat): chat is OpenChat {
    return "open" in chat;
}

interface ChatGroup {
    title: string;
    chats: HistoryChat[];
}

function dayTitle(day: Date, now: Date): string {
    if (day.toDateString() === now.toDateString()) return "Today";
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
    return day.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}

/** Open chats, then closed ones by local day, in the order `chatHistory` gives. */
function groupChats(chats: HistoryChat[], now: Date): ChatGroup[] {
    const groups: ChatGroup[] = [];
    for (const chat of chats) {
        const title = isOpenChat(chat) ? "Open" : dayTitle(new Date(chat.closedAt), now);
        const last = groups.at(-1);
        if (last?.title === title) last.chats.push(chat);
        else groups.push({ title, chats: [chat] });
    }
    return groups;
}

function filterChats(chats: HistoryChat[], query: string): HistoryChat[] {
    const needle = query.trim().toLowerCase();
    return needle ? chats.filter((chat) => chat.label.toLowerCase().includes(needle)) : chats;
}

/** "17:05", local. */
function closedTime(chat: ClosedChat): string {
    const closed = new Date(chat.closedAt);
    return [closed.getHours(), closed.getMinutes()]
        .map((part) => String(part).padStart(2, "0"))
        .join(":");
}

export {
    CHATS_EMPTY,
    CLOSED_CHATS_OUTDATED,
    chatHistory,
    closedTime,
    filterChats,
    groupChats,
    isClosedChatsOutdated,
    isOpenChat,
};
