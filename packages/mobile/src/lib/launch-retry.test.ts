import { describe, expect, test } from "bun:test";
import type { LaunchRequest } from "@taskflow/mobile-core";

import { launchIdFor } from "./launch-retry";

const request: LaunchRequest = {
    owner: { taskId: "t1" },
    target: { kind: "chat", agentType: "claude" },
};
const failed = { request: JSON.stringify(request), launchId: "old" };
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
});
