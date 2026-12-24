import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { SdkPendingUserInputRequest } from "@taskflow/shared";
import { SdkPendingUserInputCard } from "./SdkPendingUserInputCard";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

function mountCard(
    request: SdkPendingUserInputRequest,
    onSubmit: (requestId: string, answers: Record<string, string | string[]>) => void,
) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
        root.render(<SdkPendingUserInputCard request={request} onSubmit={onSubmit} />);
    });

    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });

    return container;
}

describe("SdkPendingUserInputCard", () => {
    test("supports single-select, multi-select, and custom free-text questions and submits combined answers", () => {
        const submissions: Array<{
            requestId: string;
            answers: Record<string, string | string[]>;
        }> = [];
        const request: SdkPendingUserInputRequest = {
            requestId: "req-input-1",
            sessionId: "sess-1",
            turnId: "turn-1",
            kind: "user_input",
            createdAt: "2026-12-13T00:00:00.000Z",
            questions: [
                {
                    id: "q-env",
                    header: "Target",
                    question: "Which environment?",
                    options: [
                        { label: "Staging", value: "staging", description: "Pre-prod cluster" },
                        { label: "Production", value: "prod" },
                    ],
                },
                {
                    id: "q-features",
                    question: "Select modules to enable",
                    multiSelect: true,
                    options: [
                        { label: "Auth", value: "auth" },
                        { label: "Metrics", value: "metrics" },
                    ],
                },
                {
                    id: "q-token",
                    question: "Enter API key",
                    isSecret: true,
                },
            ],
        };

        const container = mountCard(request, (requestId, answers) =>
            submissions.push({ requestId, answers }),
        );

        const submitBtn = container.querySelector<HTMLButtonElement>("button[type='submit']");
        expect(submitBtn?.disabled).toBe(true);

        // Select single-select option "Staging"
        const stagingBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Staging"),
        );
        act(() => {
            stagingBtn?.click();
        });

        // Select two multi-select options + add a custom option
        const authBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Auth"),
        );
        const metricsBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Metrics"),
        );
        act(() => {
            authBtn?.click();
            metricsBtn?.click();
        });

        const secretInput = container.querySelector<HTMLInputElement>(
            "input[aria-label='Enter API key']",
        );
        expect(secretInput?.type).toBe("password");
        act(() => {
            if (secretInput) setInputValue(secretInput, "sk-secret");
        });

        expect(submitBtn?.disabled).toBe(false);

        act(() => {
            submitBtn?.click();
        });

        expect(submissions).toEqual([
            {
                requestId: "req-input-1",
                answers: {
                    "q-env": "staging",
                    "q-features": ["auth", "metrics"],
                    "q-token": "sk-secret",
                },
            },
        ]);
    });

    test("custom free-text overrides single-select preset option", () => {
        const submissions: Array<Record<string, string | string[]>> = [];
        const request: SdkPendingUserInputRequest = {
            requestId: "req-input-2",
            sessionId: "sess-1",
            turnId: "turn-1",
            kind: "user_input",
            createdAt: "2026-12-13T00:00:00.000Z",
            questions: [
                {
                    id: "q-branch",
                    question: "Branch name",
                    options: [{ label: "main", value: "main" }],
                    allowFreeText: true,
                },
            ],
        };

        const container = mountCard(request, (_requestId, answers) => submissions.push(answers));

        const mainBtn = Array.from(container.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("main"),
        );
        act(() => {
            mainBtn?.click();
        });

        const customInput = container.querySelector<HTMLInputElement>(
            "input[aria-label='Custom answer for Branch name']",
        );
        act(() => {
            if (customInput) setInputValue(customInput, "release/v2");
        });

        const submitBtn = container.querySelector<HTMLButtonElement>("button[type='submit']");
        act(() => {
            submitBtn?.click();
        });

        expect(submissions).toEqual([{ "q-branch": "release/v2" }]);
    });

    test("allows submitting when optional questions are left unanswered and omits them from answers", () => {
        const submissions: Array<Record<string, string | string[]>> = [];
        const request: SdkPendingUserInputRequest = {
            requestId: "req-optional",
            sessionId: "sess-1",
            turnId: "turn-1",
            kind: "user_input",
            createdAt: "2026-12-13T00:00:00.000Z",
            questions: [
                {
                    id: "notes",
                    question: "Optional notes",
                    required: false,
                    allowFreeText: true,
                },
            ],
        };

        const container = mountCard(request, (_requestId, answers) => submissions.push(answers));
        expect(container.textContent).toContain("(optional)");
        const submitBtn = container.querySelector<HTMLButtonElement>("button[type='submit']");
        expect(submitBtn?.disabled).toBe(false);

        act(() => {
            submitBtn?.click();
        });
        expect(submissions).toEqual([{}]);
    });

    test("submits explicit empty string/array for required fields with allowEmpty: true", () => {
        const submissions: Array<Record<string, string | string[]>> = [];
        const request: SdkPendingUserInputRequest = {
            requestId: "req-empty-ok",
            sessionId: "sess-1",
            turnId: "turn-1",
            kind: "user_input",
            createdAt: "2026-12-13T00:00:00.000Z",
            questions: [
                {
                    id: "comment",
                    question: "Comment",
                    required: true,
                    allowEmpty: true,
                    allowFreeText: true,
                },
                {
                    id: "tags",
                    question: "Tags",
                    required: true,
                    allowEmpty: true,
                    multiSelect: true,
                    options: [{ label: "bug", value: "bug" }],
                },
            ],
        };

        const container = mountCard(request, (_requestId, answers) => submissions.push(answers));
        const submitBtn = container.querySelector<HTMLButtonElement>("button[type='submit']");
        expect(submitBtn?.disabled).toBe(false);

        act(() => {
            submitBtn?.click();
        });
        expect(submissions).toEqual([{ comment: "", tags: [] }]);
    });

    test("collapses to its first question and keeps the answers", () => {
        const container = mountCard(
            {
                requestId: "req-collapse",
                sessionId: "sess-1",
                turnId: "turn-1",
                kind: "user_input",
                createdAt: "2026-12-13T00:00:00.000Z",
                questions: [{ id: "q", question: "Build now?", options: [{ label: "Yes" }] }],
            },
            () => {},
        );
        const toggle = () => container.querySelector<HTMLButtonElement>("button[aria-expanded]");
        const option = () => container.querySelector<HTMLButtonElement>("button[aria-pressed]");
        act(() => option()?.click());

        act(() => toggle()?.click());
        expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
        expect(toggle()?.textContent).toContain("Build now?");
        expect(option()).toBeNull();
        expect(container.querySelector("button[type='submit']")).toBeNull();

        act(() => toggle()?.click());
        expect(option()?.getAttribute("aria-pressed")).toBe("true");
    });
});
