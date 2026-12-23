import type { ClosedChat } from "../types/closed-chat";
import { MSG } from "../constants";

const CLOSED_CHATS_EMPTY = "Chats you close appear here for 30 days.";
const CLOSED_CHATS_OUTDATED = "Update Taskflow on this machine to see closed chats.";

/** How a machine from before chat history answers the list request, to a computer and to a phone. */
const OUTDATED_ANSWERS = [
    `No handler for message type: ${MSG.CLOSED_CHAT_LIST}`,
    `Message type "${MSG.CLOSED_CHAT_LIST}" is not permitted for mobile`,
];

/** Whether the list request failed because the machine's Taskflow has no chat history yet. */
function isClosedChatsOutdated(error: unknown): boolean {
    return error instanceof Error && OUTDATED_ANSWERS.includes(error.message);
}

interface ClosedChatGroup {
    title: string;
    chats: ClosedChat[];
}

function dayTitle(day: Date, now: Date): string {
    if (day.toDateString() === now.toDateString()) return "Today";
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (day.toDateString() === yesterday.toDateString()) return "Yesterday";
    return day.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}

/** By local day, in the order given: newest first, as the backend lists them. */
function groupClosedChats(chats: ClosedChat[], now: Date): ClosedChatGroup[] {
    const groups: ClosedChatGroup[] = [];
    for (const chat of chats) {
        const title = dayTitle(new Date(chat.closedAt), now);
        const last = groups.at(-1);
        if (last?.title === title) last.chats.push(chat);
        else groups.push({ title, chats: [chat] });
    }
    return groups;
}

function filterClosedChats(chats: ClosedChat[], query: string): ClosedChat[] {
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
    CLOSED_CHATS_EMPTY,
    CLOSED_CHATS_OUTDATED,
    closedTime,
    filterClosedChats,
    groupClosedChats,
    isClosedChatsOutdated,
};
