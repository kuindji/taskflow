import { expect, test } from "bun:test";
import { MSG } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";

import { closedChatOwner } from "./closed-chats";
import { launchSdkSession } from "./session-launch";

test("a launch in master names master as its only owner", async () => {
    const sent: { type: string; payload: unknown }[] = [];
    const transport: SdkTransport = {
        sendRequest: <T>(type: string, payload?: unknown) => {
            sent.push({ type, payload });
            return Promise.resolve({ sessionId: "s1" } as T);
        },
        subscribeEvents: () => () => {},
    };
    const id = await launchSdkSession(transport, {
        owner: { master: true },
        agentType: "claude",
        launchId: "l1",
    });
    expect(id).toBe("s1");
    expect(sent).toEqual([
        {
            type: MSG.SESSION_CREATE,
            payload: { master: true, type: "claude", mode: "sdk", launchId: "l1" },
        },
    ]);
});

test("only a task's or project's chats go into history", () => {
    expect(closedChatOwner({ taskId: "t1" })).toEqual({ taskId: "t1" });
    expect(closedChatOwner({ projectId: "p1" })).toEqual({ projectId: "p1" });
    expect(closedChatOwner({ master: true })).toBeNull();
});
