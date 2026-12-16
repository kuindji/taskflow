import { describe, expect, test } from "bun:test";
import type { SdkPendingApprovalRequest, SdkPendingUserInputRequest } from "../types/sdk";
import { pendingKindOf, summarizePendingKind } from "./pending-kind";

function approval(
    requestKind: SdkPendingApprovalRequest["requestKind"],
): SdkPendingApprovalRequest {
    return {
        requestId: `a-${requestKind}`,
        sessionId: "s",
        turnId: "t",
        kind: "approval",
        requestKind,
        title: "x",
        createdAt: "2026-12-16T10:00:00.000Z",
        options: ["allow_once", "deny"],
    };
}

const question: SdkPendingUserInputRequest = {
    requestId: "q",
    sessionId: "s",
    turnId: "t",
    kind: "user_input",
    createdAt: "2026-12-16T10:00:00.000Z",
    questions: [],
};

describe("summarizePendingKind", () => {
    test("an empty list has no kind", () => {
        expect(summarizePendingKind([])).toBeNull();
    });

    test("a question, a plan and any other approval", () => {
        expect(summarizePendingKind([question])).toBe("question");
        expect(summarizePendingKind([approval("plan")])).toBe("plan");
        expect(summarizePendingKind([approval("command")])).toBe("approval");
        expect(pendingKindOf(approval("file_change"))).toBe("approval");
    });

    test("the oldest request wins", () => {
        expect(summarizePendingKind([approval("command"), question])).toBe("approval");
        expect(summarizePendingKind([question, approval("plan")])).toBe("question");
    });
});
