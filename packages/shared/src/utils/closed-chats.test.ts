import { describe, expect, it } from "bun:test";
import type { ClosedChat } from "../types/closed-chat";
import type { SessionRef } from "../types/task";
import {
    chatHistory,
    closedTime,
    filterChats,
    groupChats,
    isClosedChatsOutdated,
} from "./closed-chats";

/** Local time, like the owner's clock. */
const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 11, day, hour, minute);

function chat(id: string, closed: Date, label = id): ClosedChat {
    return {
        id,
        type: "claude",
        mode: "sdk",
        label,
        createdAt: closed.toISOString(),
        closedAt: closed.toISOString(),
        restorable: true,
    };
}

function session(id: string, created: Date, over: Partial<SessionRef> = {}): SessionRef {
    return { id, type: "claude", label: id, createdAt: created.toISOString(), ...over };
}

describe("chatHistory", () => {
    it("lists open chats newest first, before the closed ones", () => {
        const history = chatHistory(
            [session("first", at(20, 9)), session("second", at(21, 9), { mode: "sdk" })],
            [chat("closed", at(22, 9))],
        );
        expect(history.map((c) => c.id)).toEqual(["second", "first", "closed"]);
        expect(history.slice(0, 2)).toMatchObject([
            { open: true, mode: "sdk" },
            { open: true, mode: "cli" },
        ]);
        expect(groupChats(history, at(22, 10)).map((g) => [g.title, g.chats.length])).toEqual([
            ["Open", 2],
            ["Today", 1],
        ]);
    });

    it("has no shells, editors or remote agent", () => {
        const sessions = [
            session("shell", at(22, 9), { type: "shell" }),
            session("editor", at(22, 9), { type: "editor" }),
            session("remote", at(22, 9), { remoteControl: true }),
        ];
        expect(chatHistory(sessions, [])).toEqual([]);
    });

    it("shows a chat that is in both lists once, as open", () => {
        const history = chatHistory([session("a", at(20, 9))], [chat("a", at(21, 9))]);
        expect(history).toMatchObject([{ id: "a", open: true }]);
    });
});

describe("groupChats", () => {
    it("splits at local midnight and names older days by date", () => {
        const groups = groupChats(
            [
                chat("just-after", at(22, 0, 1)),
                chat("just-before", at(21, 23, 59)),
                chat("early", at(21, 0, 0)),
                chat("older", at(20, 23, 59)),
                chat("oldest", at(18, 12)),
            ],
            at(22, 0, 5),
        );
        expect(groups.map((g) => [g.title, g.chats.map((c) => c.id)])).toEqual([
            ["Today", ["just-after"]],
            ["Yesterday", ["just-before", "early"]],
            ["20 December", ["older"]],
            ["18 December", ["oldest"]],
        ]);
    });

    it("finds yesterday across a month and a year", () => {
        const [group] = groupChats(
            [chat("nye", new Date(2026, 11, 31, 22))],
            new Date(2027, 0, 1, 9),
        );
        expect(group?.title).toBe("Yesterday");
    });

    it("has no groups without chats", () => {
        expect(groupChats([], at(22, 9))).toEqual([]);
    });
});

describe("filterChats", () => {
    const chats = [
        chat("a", at(22, 9), "Fix flaky login test"),
        chat("b", at(22, 8), "Compare queue options"),
    ];

    it("matches names in any case, ignoring space around the query", () => {
        expect(filterChats(chats, " LOGIN ").map((c) => c.id)).toEqual(["a"]);
        expect(filterChats(chats, "codex")).toEqual([]);
    });

    it("keeps everything for an empty query", () => {
        expect(filterChats(chats, "  ")).toEqual(chats);
    });
});

describe("closedTime", () => {
    it("is local, 24-hour", () => {
        expect(closedTime(chat("a", at(22, 17, 5)))).toBe("17:05");
        expect(closedTime(chat("b", at(22, 0, 0)))).toBe("00:00");
    });
});

describe("isClosedChatsOutdated", () => {
    it("knows both answers of a machine without chat history, and no other", () => {
        expect(
            [
                "No handler for message type: closed-chat:list",
                'Message type "closed-chat:list" is not permitted for mobile',
                "No handler for message type: closed-chat:restore",
                "Mobile session has been revoked",
            ].map((message) => isClosedChatsOutdated(new Error(message))),
        ).toEqual([true, true, false, false]);
        expect(isClosedChatsOutdated("No handler for message type: closed-chat:list")).toBe(false);
    });
});
