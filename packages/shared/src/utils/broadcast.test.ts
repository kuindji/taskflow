import { describe, expect, test } from "bun:test";
import type { SdkBroadcastResponse } from "../types/sdk";
import { broadcastResultLines, broadcastTargetText } from "./broadcast";

const NOTHING: SdkBroadcastResponse = {
    sent: 0,
    queued: 0,
    restarting: false,
    paused: [],
    failed: [],
};
const lines = (result: Partial<SdkBroadcastResponse>) =>
    broadcastResultLines({ ...NOTHING, ...result });

test("broadcastTargetText counts the chats", () => {
    expect(broadcastTargetText(20, "Mac Studio")).toBe("To all 20 chats on Mac Studio");
    expect(broadcastTargetText(1, "this machine")).toBe("To 1 chat on this machine");
    expect(broadcastTargetText(0, "Mac Studio")).toBe("No running chats on Mac Studio");
});

describe("broadcastResultLines", () => {
    test("tells who has it and who gets it later", () => {
        expect(lines({ sent: 17, queued: 3 })).toEqual([
            "Sent to 17 chats.",
            "3 will get it when their current turn ends.",
        ]);
        expect(lines({ sent: 1, queued: 1 })).toEqual([
            "Sent to 1 chat.",
            "1 will get it when its current turn ends.",
        ]);
        expect(lines({ queued: 2 })).toEqual(["2 will get it when their current turn ends."]);
    });

    test("says when a restart comes first", () => {
        expect(lines({ queued: 20, restarting: true })).toEqual([
            "20 will get it after Taskflow restarts.",
        ]);
    });

    test("names paused and failed chats", () => {
        const fix = { sessionId: "a", label: "Fix login" };
        const docs = { sessionId: "b", label: "Docs" };
        expect(
            lines({
                sent: 2,
                paused: [fix, docs],
                failed: [{ ...docs, error: "It was still starting." }],
            }),
        ).toEqual([
            "Sent to 2 chats.",
            "Waiting in a paused queue: Fix login, Docs.",
            "Docs: It was still starting.",
        ]);
    });

    test("says when nobody got it", () => {
        expect(lines({})).toEqual(["No running chats got it."]);
    });
});
