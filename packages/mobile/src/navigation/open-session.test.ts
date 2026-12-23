import { afterEach, expect, mock, test } from "bun:test";
import { useMobileStore } from "@taskflow/mobile-core";
import type { Project } from "@taskflow/shared";

await mock.module("@react-navigation/native", () => ({
    CommonActions: {
        goBack: () => ({ type: "GO_BACK" }),
        reset: (payload: unknown) => ({ type: "RESET", payload }),
    },
}));
const { leaveClosedSession } = await import("./open-session");

const HOME = { key: "home", name: "Home" };
const CHAT = { key: "chat", name: "Session", params: { sessionId: "a" } };
const CHATS = { key: "chats", name: "Chats" };

function leave(routes: { key: string; name: string }[]): unknown[] {
    const actions: unknown[] = [];
    leaveClosedSession(
        { getState: () => ({ routes }), dispatch: (action) => actions.push(action) },
        CHAT.key,
        "a",
    );
    return actions;
}

afterEach(() => useMobileStore.getState().reset());

test("a closed chat's screen goes: Back when it is on top, else from under the others", () => {
    expect(leave([HOME, CHAT])).toEqual([{ type: "GO_BACK" }]);
    expect(leave([HOME, CHAT, CHATS])).toMatchObject([
        { type: "RESET", payload: { index: 1, routes: [HOME, CHATS] } },
    ]);
});

test("the screen of a chat that has been restored meanwhile stays", () => {
    const project: Project = {
        id: "p1",
        name: "Taskflow",
        path: "/tmp/tf",
        sessions: [
            {
                id: "a",
                type: "claude",
                mode: "sdk",
                label: "Claude",
                createdAt: "2026-12-23T00:00:00Z",
            },
        ],
        attributes: [],
        createdAt: "2026-12-23T00:00:00Z",
    };
    useMobileStore.setState({ projects: [project] });
    expect(leave([HOME, CHAT, CHATS])).toEqual([]);
});
