import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { UsageLimitAccount } from "@taskflow/shared";
import { WeeklyLimitsCard } from "./WeeklyLimitsCard";

// @ts-expect-error react act env flag, no upstream type for this global
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const DAY_MS = 86_400_000;
const NOW = new Date(2026, 11, 22, 16, 18);
const cleanups: (() => void)[] = [];

beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    jest.useRealTimers();
});

function account(changes: Partial<UsageLimitAccount> = {}): UsageLimitAccount {
    return {
        id: "codex:default",
        agent: "codex",
        label: "Codex",
        plan: "Pro",
        weekly: {
            usedPercent: 61,
            resetsAt: new Date(NOW.getTime() + 2.2 * DAY_MS).toISOString(),
            windowMinutes: 7 * 24 * 60,
        },
        readAt: NOW.toISOString(),
        error: null,
        ...changes,
    };
}

function render(element: ReactElement): HTMLElement {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => root.render(element));
    cleanups.push(() => {
        act(() => root.unmount());
        container.remove();
    });
    return container;
}

function renderRows(accounts: UsageLimitAccount[]): HTMLElement {
    return render(
        <WeeklyLimitsCard
            accounts={accounts}
            loading={false}
            notice={null}
            placeholder="Nothing here"
            onRefresh={() => {}}
        />,
    );
}

const marks = (el: HTMLElement) => el.querySelectorAll("[data-limit-mark]").length;
const layer = (el: HTMLElement, name: string) =>
    el.querySelector<HTMLElement>(`[data-limit-bar="${name}"]`);

describe("WeeklyLimitsCard", () => {
    test("a row shows its percent, plan, times, pace and six day marks", () => {
        const container = renderRows([account()]);

        expect(container.textContent).toContain("Codex");
        expect(container.textContent).toContain("Pro");
        expect(container.textContent).toContain("61%");
        expect(container.textContent).toContain("resets Thu 21:06");
        expect(container.textContent).toContain("as of 16:18");
        expect(marks(container)).toBe(6);
        expect(layer(container, "fill")?.style.width).toBe("61%");
        expect(layer(container, "ghost")).not.toBeNull();
        expect(layer(container, "over")).toBeNull();
    });

    test("the fill and the percent change colour at 70 and 90", () => {
        const colours = [69, 70, 90].map((usedPercent) => {
            const weekly = { usedPercent, resetsAt: null, windowMinutes: 10_080 };
            const container = renderRows([account({ weekly })]);
            const percent = container.querySelector("[data-limit-percent]");
            return [layer(container, "fill")?.className, percent?.className];
        });

        expect(colours[0]?.[0]).toContain("bg-accent");
        expect(colours[0]?.[1]).toContain("text-ansi-accent");
        expect(colours[1]?.[0]).toContain("bg-warning");
        expect(colours[1]?.[1]).toContain("text-ansi-yellow");
        expect(colours[2]?.[0]).toContain("bg-destructive");
        expect(colours[2]?.[1]).toContain("text-ansi-red");
    });

    test("use past today's mark is drawn over the fill, from the mark to the fill's end", () => {
        const weekly = {
            usedPercent: 50,
            resetsAt: new Date(NOW.getTime() + 6.5 * DAY_MS).toISOString(),
            windowMinutes: 10_080,
        };
        const over = layer(renderRows([account({ weekly })]), "over");

        expect(parseFloat(over?.style.left ?? "")).toBeCloseTo(100 / 7, 3);
        expect(parseFloat(over?.style.width ?? "")).toBeCloseTo(50 - 100 / 7, 3);
    });

    test("a signed-out row shows a dash and says so, without an error line", () => {
        const error = { kind: "signed-out", message: "Not signed in", retryAt: null } as const;
        const container = renderRows([account({ plan: null, weekly: null, readAt: null, error })]);

        expect(container.textContent).toContain("—");
        expect(container.textContent).toContain("Not signed in");
        expect(container.querySelector("[data-limit-errors]")).toBeNull();
        expect(marks(container)).toBe(0);
    });

    test("an account without a weekly limit says so, with the time it was read", () => {
        const container = renderRows([account({ weekly: null })]);

        expect(container.textContent).toContain("No weekly limit");
        expect(container.textContent).toContain("as of 16:18");
    });

    test("an account that was never read claims nothing about its limit", () => {
        const error = { kind: "failed", message: "Couldn't read limits", retryAt: null } as const;
        const container = renderRows([account({ weekly: null, readAt: null, error })]);

        expect(container.textContent).toContain("Codex: Couldn't read limits");
        expect(container.textContent).not.toContain("No weekly limit");
    });

    test("a reading without a reset time leaves only that label out", () => {
        const weekly = { usedPercent: 12, resetsAt: null, windowMinutes: 10_080 };
        const container = renderRows([account({ weekly })]);

        expect(container.textContent).not.toContain("resets");
        expect(container.textContent).toContain("as of 16:18");
    });

    test("a failed account keeps its percent and adds the error line", () => {
        const error = { kind: "failed", message: "Couldn't read limits", retryAt: null } as const;
        const container = renderRows([
            account({ error }),
            account({ id: "claude:default", agent: "claude", label: "Claude", weekly: null }),
        ]);

        expect(container.querySelector("[data-limit-errors]")?.textContent).toBe(
            "Codex: Couldn't read limits",
        );
        expect(container.textContent).toContain("61%");
    });

    test("without rows it shows the placeholder", () => {
        expect(renderRows([]).textContent).toContain("Nothing here");
    });

    test("refresh asks for a reading, and is disabled while one loads", () => {
        let refreshes = 0;
        const card = (loading: boolean) => (
            <WeeklyLimitsCard
                accounts={[account()]}
                loading={loading}
                notice={null}
                placeholder=""
                onRefresh={() => refreshes++}
            />
        );
        const button = (el: HTMLElement) =>
            el.querySelector<HTMLButtonElement>('[aria-label="Refresh limits"]');
        const idle = button(render(card(false)));
        act(() => idle?.click());
        expect(refreshes).toBe(1);

        const busy = button(render(card(true)));
        expect(busy?.disabled).toBe(true);
        act(() => busy?.click());
        expect(refreshes).toBe(1);
    });

    test("the pace and the marks go once the reset time passes, without a fetch", () => {
        const weekly = {
            usedPercent: 61,
            resetsAt: new Date(NOW.getTime() + 90_000).toISOString(),
            windowMinutes: 10_080,
        };
        const container = renderRows([account({ weekly })]);
        act(() => {
            jest.advanceTimersByTime(60_000);
        });
        expect(marks(container)).toBe(6);
        expect(layer(container, "ghost")).not.toBeNull();

        act(() => {
            jest.advanceTimersByTime(60_000);
        });
        expect(marks(container)).toBe(0);
        expect(layer(container, "ghost")).toBeNull();
        expect(container.textContent).toContain("61%");
    });
});
