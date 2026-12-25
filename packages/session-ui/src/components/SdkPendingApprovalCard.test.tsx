import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { SdkApprovalDecision, SdkPendingApprovalRequest } from "@taskflow/shared";
import { SdkPendingApprovalCard } from "./SdkPendingApprovalCard";

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
});

function makeRequest(
    options: SdkApprovalDecision[],
    overrides?: Partial<SdkPendingApprovalRequest>,
): SdkPendingApprovalRequest {
    return {
        requestId: "req-1",
        sessionId: "sess-1",
        turnId: "turn-1",
        kind: "approval",
        requestKind: "command",
        title: "Run shell command",
        command: "git status",
        createdAt: "2026-12-13T00:00:00.000Z",
        options,
        ...overrides,
    };
}

function mountCard(
    request: SdkPendingApprovalRequest,
    onRespond: (requestId: string, decision: SdkApprovalDecision, feedback?: string) => void,
) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
        root.render(<SdkPendingApprovalCard request={request} onRespond={onRespond} />);
    });

    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });

    return container;
}

function getAllButtonAndMenuText(): string[] {
    return Array.from(document.querySelectorAll("button, [role='menuitem']")).map(
        (el) => el.textContent?.trim() ?? "",
    );
}

function openRadixMenu(trigger: HTMLButtonElement | null) {
    if (!trigger) return;
    trigger.dispatchEvent(new PointerEvent("pointerdown", { button: 0, bubbles: true }));
    trigger.click();
}

describe("SdkPendingApprovalCard", () => {
    test("renders Allow once + Deny with Allow for session (not Always allow) in Radix Portal overflow when options has allow_session", () => {
        const calls: Array<{
            requestId: string;
            decision: SdkApprovalDecision;
            feedback?: string;
        }> = [];
        const container = mountCard(
            makeRequest(["allow_once", "allow_session", "deny"]),
            (requestId, decision, feedback) => calls.push({ requestId, decision, feedback }),
        );

        const primaryButtons = Array.from(container.querySelectorAll("button"));
        const allowOnceBtn = primaryButtons.find((b) => b.textContent?.trim() === "Allow once");
        const denyBtn = primaryButtons.find((b) => b.textContent?.trim() === "Deny");
        const moreBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='More approval options']",
        );

        expect(allowOnceBtn).toBeDefined();
        expect(denyBtn).toBeDefined();
        expect(moreBtn).toBeTruthy();
        // 32px, unless a very large chat font needs more.
        expect(allowOnceBtn?.className).toContain("h-[max(2rem,");
        expect(denyBtn?.className).toContain("h-[max(2rem,");

        act(() => {
            openRadixMenu(moreBtn);
        });

        const texts = getAllButtonAndMenuText();
        expect(texts).toContain("Allow for session");
        expect(texts).not.toContain("Always allow");

        const sessionItem = Array.from(document.querySelectorAll("[role='menuitem']")).find(
            (el) => el.textContent?.trim() === "Allow for session",
        );
        expect(sessionItem).toBeDefined();
        expect(sessionItem ? container.contains(sessionItem) : true).toBe(false);

        act(() => {
            sessionItem?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(calls).toEqual([
            { requestId: "req-1", decision: "allow_session", feedback: undefined },
        ]);
    });

    test("renders Always allow (not Allow for session) when options has allow_always", () => {
        const calls: Array<{ requestId: string; decision: SdkApprovalDecision }> = [];
        const container = mountCard(
            makeRequest(["allow_once", "allow_always", "deny"]),
            (requestId, decision) => calls.push({ requestId, decision }),
        );

        const moreBtn = container.querySelector<HTMLButtonElement>(
            "button[aria-label='More approval options']",
        );
        expect(moreBtn).toBeTruthy();

        act(() => {
            openRadixMenu(moreBtn);
        });

        const texts = getAllButtonAndMenuText();
        expect(texts).toContain("Always allow");
        expect(texts).not.toContain("Allow for session");

        const alwaysItem = Array.from(document.querySelectorAll("[role='menuitem']")).find(
            (el) => el.textContent?.trim() === "Always allow",
        );
        act(() => {
            alwaysItem?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(calls).toEqual([{ requestId: "req-1", decision: "allow_always" }]);
    });

    test("renders only Deny when truncated approval restricts options to ['deny'] and sends optional deny reason only when supportsFeedback is true", () => {
        const calls: Array<{
            requestId: string;
            decision: SdkApprovalDecision;
            feedback?: string;
        }> = [];
        const container = mountCard(
            makeRequest(["deny"], { detailTruncated: true, supportsFeedback: true }),
            (requestId, decision, feedback) => calls.push({ requestId, decision, feedback }),
        );

        const texts = getAllButtonAndMenuText();
        expect(texts).toContain("Deny");
        expect(texts).not.toContain("Allow once");
        expect(texts).not.toContain("Allow for session");
        expect(texts).not.toContain("Always allow");
        expect(container.querySelector("button[aria-label='More approval options']")).toBeNull();
        expect(container.textContent).toContain("truncated");

        const addReasonBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Add deny reason",
        );
        act(() => {
            addReasonBtn?.click();
        });

        const reasonInput = container.querySelector<HTMLInputElement>(
            "input[aria-label='Deny reason']",
        );
        expect(reasonInput).toBeTruthy();
        act(() => {
            if (!reasonInput) return;
            const setter = Object.getOwnPropertyDescriptor(
                window.HTMLInputElement.prototype,
                "value",
            )?.set;
            setter?.call(reasonInput, "Too risky");
            reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
        });

        const denyBtn = Array.from(container.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "Deny",
        );
        act(() => {
            denyBtn?.click();
        });

        expect(calls).toEqual([{ requestId: "req-1", decision: "deny", feedback: "Too risky" }]);
    });

    test("hides Add deny reason when supportsFeedback is not set (ACP/Codex)", () => {
        const container = mountCard(makeRequest(["allow_once", "deny"]), () => {});
        expect(container.textContent).not.toContain("Add deny reason");
    });
});
