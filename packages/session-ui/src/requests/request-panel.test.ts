import { describe, expect, test } from "bun:test";
import type { SdkPendingApprovalRequest, SdkSecretRequestItem } from "@taskflow/shared";
import { nextOpenRequest, panelRequestHeading } from "./request-panel";

describe("nextOpenRequest", () => {
    const cases: {
        name: string;
        ids: string[];
        openId: string | null;
        next: string[];
        opens: string | null;
    }[] = [
        {
            name: "the oldest of the first ones",
            ids: [],
            openId: null,
            next: ["a", "b"],
            opens: "a",
        },
        {
            name: "the next once the open one is gone",
            ids: ["a", "b"],
            openId: "a",
            next: ["b"],
            opens: "b",
        },
        { name: "the one left before it", ids: ["a", "b"], openId: "b", next: ["a"], opens: "a" },
        {
            name: "the open one when another arrives",
            ids: ["a"],
            openId: "a",
            next: ["a", "b"],
            opens: "a",
        },
        {
            name: "nothing when collapsed and another arrives",
            ids: ["a"],
            openId: null,
            next: ["a", "b"],
            opens: null,
        },
        {
            name: "nothing when a collapsed one goes",
            ids: ["a", "b"],
            openId: null,
            next: ["b"],
            opens: null,
        },
        {
            name: "a new one when all collapsed ones are gone",
            ids: ["a"],
            openId: null,
            next: ["c"],
            opens: "c",
        },
        { name: "nothing when none are left", ids: ["a"], openId: "a", next: [], opens: null },
    ];
    for (const { name, ids, openId, next, opens } of cases) {
        test(name, () => expect(nextOpenRequest({ ids, openId }, next)).toBe(opens));
    }
});

describe("panelRequestHeading", () => {
    const pending = {
        requestId: "r",
        sessionId: "s",
        turnId: "t",
        createdAt: "2026-12-24T00:00:00.000Z",
    };

    test("a question", () => {
        const first = { id: "q1", question: "Which one?" };
        expect(panelRequestHeading({ ...pending, kind: "user_input", questions: [first] })).toEqual(
            { title: "Has a question", summary: "Which one?" },
        );
        expect(
            panelRequestHeading({
                ...pending,
                kind: "user_input",
                questions: [first, { id: "q2", question: "When?" }, { id: "q3", question: "Why?" }],
            }),
        ).toEqual({ title: "Has 3 questions", summary: "Which one?" });
    });

    test("an approval", () => {
        const approval: SdkPendingApprovalRequest = {
            ...pending,
            kind: "approval",
            requestKind: "command",
            title: "Run a command",
            options: ["deny"],
        };
        const summary = (extra: Partial<SdkPendingApprovalRequest>) =>
            panelRequestHeading({ ...approval, ...extra }).summary;
        expect(panelRequestHeading(approval)).toEqual({ title: "Run a command", summary: "" });
        expect(summary({ detail: "why" })).toBe("why");
        expect(summary({ detail: "why", filePath: "a.ts" })).toBe("a.ts");
        expect(summary({ detail: "why", filePath: "a.ts", command: "ls" })).toBe("ls");
    });

    test("a key", () => {
        const key: SdkSecretRequestItem = {
            id: "k",
            turnId: "t",
            createdAt: pending.createdAt,
            kind: "secret_request",
            label: "OPENAI_API_KEY",
            reason: "For the tests.",
            status: "pending",
        };
        expect(panelRequestHeading(key)).toEqual({
            title: "OPENAI_API_KEY",
            summary: "For the tests.",
        });
        expect(panelRequestHeading({ ...key, status: "saved", delivery: "unconfirmed" })).toEqual({
            title: "OPENAI_API_KEY",
            summary: "This may not have reached the agent.",
        });
    });
});
