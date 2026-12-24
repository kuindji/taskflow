import { expect, test } from "bun:test";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { bundledThemes, MSG } from "@taskflow/shared";

import { closedChatOwner } from "./closed-chats";
import { launchSession, type LaunchRequest, type LaunchTarget } from "./session-launch";

const terminalColors = bundledThemes[0].source.colors;

/** What the machine is asked for when `target` is started with these colours at hand. */
async function request(target: LaunchTarget, more: Partial<LaunchRequest> = {}): Promise<unknown> {
    const sent: { type: string; payload: unknown }[] = [];
    const transport: SdkTransport = {
        sendRequest: async <TRes>(type: string, payload: unknown) => {
            sent.push({ type, payload });
            return { sessionId: "s1" } as TRes;
        },
        subscribeEvents: () => () => {},
    };
    const launch = {
        owner: { taskId: "t1" },
        target,
        launchId: "l1",
        terminalColors,
        ...more,
    };
    expect(await launchSession(transport, launch)).toBe("s1");
    expect(sent.map(({ type }) => type)).toEqual([MSG.SESSION_CREATE]);
    return sent[0]?.payload;
}

test("a chat has no terminal, so it gets no colours", async () => {
    expect(await request({ kind: "chat", agentType: "claude" })).toEqual({
        taskId: "t1",
        type: "claude",
        mode: "sdk",
        launchId: "l1",
    });
});

test("a terminal says so, and what it will be drawn with", async () => {
    expect(await request({ kind: "terminal", agentType: "pi" })).toEqual({
        taskId: "t1",
        type: "pi",
        mode: "cli",
        launchId: "l1",
        terminalColors,
    });
});

test("a shell has neither a mode nor a path: the machine picks its shell", async () => {
    expect(await request({ kind: "shell" })).toEqual({
        taskId: "t1",
        type: "shell",
        launchId: "l1",
        terminalColors,
    });
});

test("a launch in master names master as its only owner", async () => {
    const owner = { master: true } as const;
    expect(await request({ kind: "chat", agentType: "claude" }, { owner })).toEqual({
        master: true,
        type: "claude",
        mode: "sdk",
        launchId: "l1",
    });
});

test("only a task's or project's chats go into history", () => {
    expect(closedChatOwner({ taskId: "t1" })).toEqual({ taskId: "t1" });
    expect(closedChatOwner({ projectId: "p1" })).toEqual({ projectId: "p1" });
    expect(closedChatOwner({ master: true })).toBeNull();
});
