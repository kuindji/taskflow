import type { ClosedChat } from "../types/closed-chat";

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

export { closedTime, filterClosedChats, groupClosedChats };
