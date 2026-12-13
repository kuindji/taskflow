import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type {
    SdkApprovalDecision,
    SdkPendingApprovalRequest,
    SdkProposedPlanItem,
} from "@taskflow/shared";
import { SdkProposedPlanCard } from "./SdkProposedPlanCard";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
    )?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function makePlanItem(overrides?: Partial<SdkProposedPlanItem>): SdkProposedPlanItem {
    const longLines = Array.from({ length: 24 }, (_, idx) => `- Step ${idx + 1}: do work`).join(
        "\n",
    );
    return {
        id: "plan-1",
        turnId: "turn-1",
        createdAt: "2026-12-13T00:00:00.000Z",
        kind: "proposed_plan",
        markdown: `# Migration Plan\n\n${longLines}`,
        streaming: false,
        status: "proposed",
        ...overrides,
    };
}

function makePlanApproval(
    overrides?: Partial<SdkPendingApprovalRequest>,
): SdkPendingApprovalRequest {
    return {
        requestId: "req-plan-1",
        sessionId: "sess-1",
        turnId: "turn-1",
        kind: "approval",
        requestKind: "plan",
        title: "Exit plan mode",
        supportsFeedback: true,
        createdAt: "2026-12-13T00:00:01.000Z",
        options: ["allow_once", "deny"],
        ...overrides,
    };
}

describe("SdkProposedPlanCard", () => {
    test("collapses long plans, expands on click, triggers truncated markdown loader, and approves plan", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        let loadFullCalls = 0;
        const responses: Array<{
            requestId: string;
            decision: SdkApprovalDecision;
            feedback?: string;
        }> = [];

        act(() => {
            root.render(
                <SdkProposedPlanCard
                    item={makePlanItem({ markdownTruncated: true })}
                    pendingPlanApproval={makePlanApproval()}
                    onLoadFullMarkdown={() => {
                        loadFullCalls += 1;
                    }}
                    onRespondPlanApproval={(requestId, decision, feedback) => {
                        responses.push({ requestId, decision, feedback });
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });

        expect(container.textContent).toContain("Migration Plan");
        expect(container.textContent).toContain("Step 1: do work");
        expect(container.textContent).not.toContain("Step 24: do work");

        const expandBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Expand plan",
        );
        expect(expandBtn).toBeDefined();
        act(() => {
            expandBtn?.click();
        });
        expect(container.textContent).toContain("Step 24: do work");

        const loadFullBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Load full plan",
        );
        act(() => {
            loadFullBtn?.click();
        });
        expect(loadFullCalls).toBe(1);

        const approveBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Approve & implement",
        );
        expect(approveBtn).toBeDefined();
        act(() => {
            approveBtn?.click();
        });

        expect(responses).toEqual([
            { requestId: "req-plan-1", decision: "allow_once", feedback: undefined },
        ]);
    });

    test("Request changes collects feedback and sends deny response", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        const responses: Array<{
            requestId: string;
            decision: SdkApprovalDecision;
            feedback?: string;
        }> = [];

        act(() => {
            root.render(
                <SdkProposedPlanCard
                    item={makePlanItem({ markdown: "# Short Plan\n\nDo X." })}
                    pendingPlanApproval={makePlanApproval()}
                    onRespondPlanApproval={(requestId, decision, feedback) => {
                        responses.push({ requestId, decision, feedback });
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });

        const requestChangesBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Request changes",
        );
        act(() => {
            requestChangesBtn?.click();
        });

        const feedbackBox = container.querySelector<HTMLTextAreaElement>(
            "textarea[aria-label='Plan feedback']",
        );
        expect(feedbackBox).toBeTruthy();
        act(() => {
            if (feedbackBox) setTextareaValue(feedbackBox, "Keep the database schema unchanged.");
        });

        const sendFeedbackBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Send feedback",
        );
        act(() => {
            sendFeedbackBtn?.click();
        });

        expect(responses).toEqual([
            {
                requestId: "req-plan-1",
                decision: "deny",
                feedback: "Keep the database schema unchanged.",
            },
        ]);
    });

    test("shows truncation warning when truncated plan approval restricts options to deny", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        act(() => {
            root.render(
                <SdkProposedPlanCard
                    item={makePlanItem({ markdown: "# Plan\n\nStep 1." })}
                    pendingPlanApproval={{
                        ...makePlanApproval(),
                        detailTruncated: true,
                        options: ["deny"],
                    }}
                    onRespondPlanApproval={() => {}}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });

        expect(container.textContent).toContain("truncated");
        expect(container.textContent).toContain("Request changes");
        expect(container.textContent).not.toContain("Approve & implement");
    });

    test("renders approval scope fields (command, filePath, non-duplicate detail) and directly rejects when supportsFeedback is false", () => {
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        const responses: Array<{
            requestId: string;
            decision: SdkApprovalDecision;
            feedback?: string;
        }> = [];

        act(() => {
            root.render(
                <SdkProposedPlanCard
                    item={makePlanItem({ markdown: "# Plan\n\nStep 1." })}
                    pendingPlanApproval={makePlanApproval({
                        supportsFeedback: false,
                        command: "bun run migrate",
                        filePath: "db/schema.sql",
                        detail: "Will modify production migration files.",
                    })}
                    onRespondPlanApproval={(requestId, decision, feedback) => {
                        responses.push({ requestId, decision, feedback });
                    }}
                />,
            );
        });
        cleanups.push(() => {
            act(() => root.unmount());
            container.remove();
        });

        expect(container.textContent).toContain("bun run migrate");
        expect(container.textContent).toContain("db/schema.sql");
        expect(container.textContent).toContain("Will modify production migration files.");

        const rejectBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Reject plan",
        );
        expect(rejectBtn).toBeDefined();
        act(() => {
            rejectBtn?.click();
        });
        expect(responses).toEqual([
            { requestId: "req-plan-1", decision: "deny", feedback: undefined },
        ]);
    });
});
