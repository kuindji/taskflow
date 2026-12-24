import { describe, expect, test } from "bun:test";
import type { LaunchRequest } from "@taskflow/mobile-core";

import { launchIdFor } from "./launch-retry";

const request: LaunchRequest = {
    owner: { taskId: "t1" },
    target: { kind: "chat", agentType: "claude" },
};
const failed = { request, launchId: "old" };
const idFor = (changes: Partial<LaunchRequest>) =>
    launchIdFor({ ...request, ...changes }, failed, () => "new");

describe("launchIdFor", () => {
    test("a first attempt gets a new id", () => {
        expect(launchIdFor(request, null, () => "new")).toBe("new");
    });
    test("the same owner and target after a failure reuses the id", () => {
        expect(idFor({})).toBe("old");
        expect(idFor({ target: { kind: "chat", agentType: "claude" } })).toBe("old");
    });
    test("a different target or owner gets a new id", () => {
        expect(idFor({ target: { kind: "chat", agentType: "codex" } })).toBe("new");
        expect(idFor({ target: { kind: "terminal", agentType: "claude" } })).toBe("new");
        expect(idFor({ target: { kind: "shell" } })).toBe("new");
        expect(idFor({ owner: { projectId: "p" } })).toBe("new");
    });
    test("another action with the same agent gets a new id", () => {
        const review = { ...request, label: "Review", prompt: "Review it" };
        const failedReview = { request: review, launchId: "old" };
        expect(launchIdFor({ ...review }, failedReview, () => "new")).toBe("old");
        expect(
            launchIdFor({ ...review, label: "Test", prompt: "Test it" }, failedReview, () => "new"),
        ).toBe("new");
        expect(launchIdFor(request, failedReview, () => "new")).toBe("new");
    });
});
