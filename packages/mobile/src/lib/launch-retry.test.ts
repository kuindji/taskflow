import { describe, expect, test } from "bun:test";
import { launchIdFor, type LaunchRequest } from "./launch-retry";

const request: LaunchRequest = { owner: { taskId: "t1" }, agentType: "claude" };
const failed = { request, launchId: "old" };

describe("launchIdFor", () => {
    test("a first attempt gets a new id", () => {
        expect(launchIdFor(request, null, () => "new")).toBe("new");
    });
    test("the same owner and agent after a failure reuses the id", () => {
        expect(launchIdFor({ ...request }, failed, () => "new")).toBe("old");
    });
    test("a different agent or owner gets a new id", () => {
        expect(launchIdFor({ ...request, agentType: "codex" }, failed, () => "new")).toBe("new");
        expect(
            launchIdFor({ owner: { projectId: "p" }, agentType: "claude" }, failed, () => "new"),
        ).toBe("new");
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
