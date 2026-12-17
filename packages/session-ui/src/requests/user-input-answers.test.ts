import { describe, expect, test } from "bun:test";
import type { SdkPendingUserInputRequest, SdkUserInputQuestion } from "@taskflow/shared";
import { buildSubmittedAnswer, resolveUserInputAnswers, showsFreeText } from "./user-input-answers";

function question(overrides: Partial<SdkUserInputQuestion> = {}): SdkUserInputQuestion {
    return { id: "q1", question: "Which?", ...overrides };
}

function request(questions: SdkUserInputQuestion[]): SdkPendingUserInputRequest {
    return {
        kind: "user_input",
        requestId: "r1",
        sessionId: "s",
        turnId: "t",
        createdAt: "x",
        questions,
    };
}

describe("showsFreeText", () => {
    test("shows with no options even when allowFreeText is omitted", () => {
        expect(showsFreeText(question())).toBe(true);
    });
    test("hides when options exist and free text is disallowed", () => {
        const q = question({ options: [{ label: "A" }], allowFreeText: false });
        expect(showsFreeText(q)).toBe(false);
    });
    test("shows with options when free text is allowed or omitted", () => {
        expect(showsFreeText(question({ options: [{ label: "A" }] }))).toBe(true);
    });
});

describe("resolveUserInputAnswers", () => {
    test("required defaults to true: an empty answer reports the question", () => {
        const result = resolveUserInputAnswers(request([question()]), {});
        expect(result.missingQuestionId).toBe("q1");
        expect(result.answers).toEqual({});
    });
    test("required: false with no answer leaves the question out", () => {
        const result = resolveUserInputAnswers(request([question({ required: false })]), {});
        expect(result.missingQuestionId).toBeNull();
        expect(result.answers).toEqual({});
    });
    test("allowEmpty gives an empty string, or an empty list for multiSelect", () => {
        const result = resolveUserInputAnswers(
            request([
                question({ allowEmpty: true }),
                question({ id: "q2", allowEmpty: true, multiSelect: true }),
            ]),
            {},
        );
        expect(result.missingQuestionId).toBeNull();
        expect(result.answers).toEqual({ q1: "", q2: [] });
    });
    test("names the first missing question", () => {
        const result = resolveUserInputAnswers(request([question(), question({ id: "q2" })]), {
            q1: { selected: [], freeText: "x" },
        });
        expect(result.missingQuestionId).toBe("q2");
        expect(result.answers).toEqual({ q1: "x" });
    });
});

describe("buildSubmittedAnswer", () => {
    test("multiSelect merges picks with typed text without duplicating it", () => {
        const q = question({ multiSelect: true });
        expect(buildSubmittedAnswer(q, { selected: ["a"], freeText: " b " })).toEqual(["a", "b"]);
        expect(buildSubmittedAnswer(q, { selected: ["a", "b"], freeText: "b" })).toEqual([
            "a",
            "b",
        ]);
    });
    test("typed text wins over a pick for a single choice", () => {
        expect(buildSubmittedAnswer(question(), { selected: ["a"], freeText: "mine" })).toBe(
            "mine",
        );
    });
    test("a single pick without text returns the pick; nothing returns null", () => {
        expect(buildSubmittedAnswer(question(), { selected: ["a"], freeText: "" })).toBe("a");
        expect(buildSubmittedAnswer(question(), undefined)).toBeNull();
    });
});
