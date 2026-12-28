import { describe, expect, test } from "bun:test";
import type { UsageLimitAccount, UsageLimitWeekly } from "../types/usage-limits";
import {
    usageAccountsKey,
    usageAsOfLabel,
    usageBand,
    usageErrorLine,
    usageMeter,
    usagePercentLabel,
    usageStatusLabel,
    withoutMovedAccounts,
} from "./usage-limits";

const RESETS_AT = "2026-12-27T07:00:00.000Z";
const HALFWAY = new Date("2026-12-23T19:00:00.000Z");
const SEVENTHS = [1, 2, 3, 4, 5, 6].map((day) => day / 7);

function weekly(usedPercent: number, resetsAt: string | null = RESETS_AT): UsageLimitWeekly {
    return { usedPercent, resetsAt, windowMinutes: 10_080 };
}

function account(patch: Partial<UsageLimitAccount>): UsageLimitAccount {
    return {
        id: "claude:default",
        agent: "claude",
        label: "Claude",
        plan: null,
        weekly: null,
        readAt: null,
        error: null,
        ...patch,
    };
}

function expectSevenths(fractions: number[]) {
    expect(fractions).toHaveLength(6);
    fractions.forEach((fraction, index) => expect(fraction).toBeCloseTo(SEVENTHS[index], 10));
}

describe("usageAccountsKey", () => {
    const work = { id: "1", name: "Work", homeDir: "/work" };
    const claude = (...accounts: (typeof work)[]) => usageAccountsKey({ claude: { accounts } });

    test("changes with an account's folder and name", () => {
        expect(claude({ ...work })).toBe(claude(work));
        expect(claude({ ...work, name: "Job" })).not.toBe(claude(work));
        expect(claude({ ...work, homeDir: "/other" })).not.toBe(claude(work));
        expect(claude()).not.toBe(claude(work));
        expect(usageAccountsKey({ codex: { accounts: [work] } })).not.toBe(claude(work));
    });

    test("settings that haven't arrived count as no accounts", () => {
        expect(usageAccountsKey(null)).toBe(claude());
    });
});

describe("withoutMovedAccounts", () => {
    const key = (homeDir: string, name = "Work") =>
        usageAccountsKey({
            claude: { accounts: [{ id: "work", name, homeDir }] },
            codex: { accounts: [{ id: "work", name: "Work", homeDir: "/codex" }] },
        });
    const rows = ["claude:default", "claude:work", "codex:work"].map((id) => account({ id }));
    const ids = (kept: UsageLimitAccount[] | null) => kept?.map(({ id }) => id) ?? null;

    test("drops only the account that moved or went", () => {
        expect(ids(withoutMovedAccounts(rows, key("/a"), key("/b")))).toEqual([
            "claude:default",
            "codex:work",
        ]);
        expect(ids(withoutMovedAccounts(rows, key("/a"), usageAccountsKey(null)))).toEqual([
            "claude:default",
        ]);
        expect(ids(withoutMovedAccounts(rows, key("/a"), key("/a", "Job")))).toEqual(ids(rows));
    });

    test("nothing left is no answer, not a machine without agents", () => {
        const only = [account({ id: "claude:work" })];
        expect(withoutMovedAccounts(only, key("/a"), key("/b"))).toBeNull();
        expect(withoutMovedAccounts([], key("/a"), key("/b"))).toBeNull();
        expect(withoutMovedAccounts(null, key("/a"), key("/b"))).toBeNull();
    });
});

describe("usageBand", () => {
    test("changes at 70 and 90", () => {
        expect(usageBand(69.9)).toBe("normal");
        expect(usageBand(70)).toBe("warning");
        expect(usageBand(89.9)).toBe("warning");
        expect(usageBand(90)).toBe("critical");
    });
});

describe("usageMeter", () => {
    test("shows the even pace and one mark per day while behind it", () => {
        const meter = usageMeter(weekly(32), HALFWAY);
        expect(meter.fill).toBeCloseTo(0.32, 10);
        expect(meter.ghost).toBeCloseTo(0.5, 10);
        expect(meter.overBudgetFrom).toBeNull();
        expectSevenths(meter.markers.map((marker) => marker.fraction));
        expect(meter.markers.map((marker) => marker.phase)).toEqual([
            "past",
            "past",
            "past",
            "current",
            "future",
            "future",
        ]);
    });

    test("hides the ghost past even pace, inside today's share", () => {
        const meter = usageMeter(weekly(55), HALFWAY);
        expect(meter.ghost).toBeNull();
        expect(meter.overBudgetFrom).toBeNull();
    });

    test("marks where fill goes past today's share", () => {
        const meter = usageMeter(weekly(60), HALFWAY);
        expect(meter.ghost).toBeNull();
        expect(meter.overBudgetFrom).toBeCloseTo(4 / 7, 10);
    });

    test("has no budget line on the last day", () => {
        const meter = usageMeter(weekly(99), new Date("2026-12-26T19:00:00.000Z"));
        expect(meter.markers.map((marker) => marker.phase)).toEqual(SEVENTHS.map(() => "past"));
        expect(meter.overBudgetFrom).toBeNull();
    });

    test("keeps only the fill once the window has reset or has no reset time", () => {
        const bare = { fill: 0.6, ghost: null, overBudgetFrom: null, markers: [] };
        expect(usageMeter(weekly(60), new Date(RESETS_AT))).toEqual(bare);
        expect(usageMeter(weekly(60), new Date("2026-12-28T00:00:00.000Z"))).toEqual(bare);
        expect(usageMeter(weekly(60, null), HALFWAY)).toEqual(bare);
        expect(usageMeter(weekly(60, "soon"), HALFWAY)).toEqual(bare);
    });

    test("treats a time before the window as its first day", () => {
        const meter = usageMeter(weekly(0), new Date("2026-12-19T00:00:00.000Z"));
        expect(meter.ghost).toBeNull();
        expect(meter.markers[0].phase).toBe("current");
    });

    test("fills to the nearest end outside 0-100 and keeps the marks", () => {
        const over = usageMeter(weekly(140), HALFWAY);
        expect(over.fill).toBe(1);
        expect(over.ghost).toBeNull();
        expect(over.markers).toHaveLength(6);

        const under = usageMeter(weekly(-5), HALFWAY);
        expect(under.fill).toBe(0);
        expect(under.ghost).toBeCloseTo(0.5, 10);
        expect(under.markers).toHaveLength(6);

        expect(usageMeter(weekly(Number.NaN), HALFWAY).fill).toBe(0);
    });

    test("is empty without a reading", () => {
        expect(usageMeter(null, HALFWAY)).toEqual({
            fill: 0,
            ghost: null,
            overBudgetFrom: null,
            markers: [],
        });
    });
});

describe("labels", () => {
    test("rounds the percentage", () => {
        expect(usagePercentLabel(60.6)).toBe("61%");
        expect(usagePercentLabel(-0.2)).toBe("0%");
        expect(usagePercentLabel(null)).toBe("—");
        expect(usagePercentLabel(Number.NaN)).toBe("—");
    });

    test("shows local 24-hour times", () => {
        const resetsAt = new Date(2026, 11, 26, 21, 11).toISOString();
        expect(usageStatusLabel(account({ weekly: weekly(61, resetsAt) }))).toBe(
            "resets Sat 21:11",
        );
        const readAt = new Date(2026, 11, 22, 9, 7).toISOString();
        expect(usageAsOfLabel(readAt, new Date(2026, 11, 22, 23, 59))).toBe("as of 09:07");
    });

    test("names the day of a reading that isn't from today", () => {
        const readAt = new Date(2026, 11, 22, 23, 50).toISOString();
        expect(usageAsOfLabel(readAt, new Date(2026, 11, 23, 0, 5))).toBe("as of Tue 23:50");
        expect(usageAsOfLabel(readAt, new Date(2026, 11, 29, 23, 50))).toBe("as of Tue 23:50");
    });
});

describe("usageStatusLabel", () => {
    const readAt = "2026-12-22T15:18:00.000Z";

    test("says nothing about a reading without a reset, or without a reading", () => {
        expect(usageStatusLabel(account({ weekly: weekly(61, null), readAt }))).toBeNull();
        expect(usageStatusLabel(account({}))).toBeNull();
    });

    test("tells a missing limit from a missing sign-in", () => {
        const error = { kind: "signed-out", message: "Not signed in", retryAt: null } as const;
        expect(usageStatusLabel(account({ readAt }))).toBe("No weekly limit");
        expect(usageStatusLabel(account({ error, readAt }))).toBe("Not signed in");
    });
});

describe("usageErrorLine", () => {
    test("says nothing without a failure", () => {
        expect(usageErrorLine([account({})], HALFWAY)).toBeNull();
        const error = { kind: "signed-out", message: "Not signed in", retryAt: null } as const;
        expect(usageErrorLine([account({ error })], HALFWAY)).toBeNull();
    });

    test("joins failures and says when the next try is allowed", () => {
        const message = "Couldn't read limits";
        const retryAt = new Date(2026, 11, 22, 17, 5).toISOString();
        const failed = [
            account({ error: { kind: "failed", message, retryAt } }),
            account({
                id: "codex:default",
                agent: "codex",
                label: "Codex",
                error: { kind: "failed", message, retryAt: null },
            }),
        ];
        expect(usageErrorLine(failed, new Date(2026, 11, 22, 17, 4))).toBe(
            "Claude: Couldn't read limits. Next try at 17:05 · Codex: Couldn't read limits",
        );
        // The next try is allowed now.
        expect(usageErrorLine(failed, new Date(retryAt))).toBe(
            "Claude: Couldn't read limits · Codex: Couldn't read limits",
        );
    });
});
