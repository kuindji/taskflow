import { describe, expect, test } from "bun:test";
import type { UsageLimitAccount } from "@taskflow/shared";

import { isUpdatingLimits, limitRowLabel, limitsNotice, limitsPlaceholder } from "./limits-view";
import type { UsageLimitsLoad } from "./usage-limits-load";

const NONE: UsageLimitsLoad = { accounts: null, status: "idle" };
const LOADING: UsageLimitsLoad = { accounts: null, status: "loading" };
const FAILED: UsageLimitsLoad = { accounts: null, status: "failed" };
const UNSUPPORTED: UsageLimitsLoad = { accounts: null, status: "unsupported" };

function account(patch: Partial<UsageLimitAccount> = {}): UsageLimitAccount {
    return {
        id: "codex:default",
        agent: "codex",
        label: "Codex",
        plan: "Pro",
        weekly: null,
        readAt: null,
        error: null,
        ...patch,
    };
}

describe("limitsPlaceholder", () => {
    const text = (...args: Parameters<typeof limitsPlaceholder>) => limitsPlaceholder(...args).text;

    test("connecting: waits for the handshake, then follows the load", () => {
        expect(text("connecting", false, NONE)).toBe("Connecting…");
        expect(text("connecting", true, NONE)).toBe("Connecting…");
        expect(text("connecting", true, LOADING)).toBe("Reading limits…");
        expect(limitsPlaceholder("connecting", true, FAILED)).toEqual({
            text: "Connecting…",
            action: null,
        });
        expect(text("connecting", true, UNSUPPORTED)).toBe(
            "Update Taskflow on this machine to see limits.",
        );
    });

    test("connected: reading, failed, unsupported, no agents", () => {
        expect(text("connected", true, NONE)).toBe("Reading limits…");
        expect(text("connected", true, LOADING)).toBe("Reading limits…");
        expect(limitsPlaceholder("connected", true, FAILED)).toEqual({
            text: "Couldn't load limits.",
            action: "reload",
        });
        expect(limitsPlaceholder("connected", true, UNSUPPORTED)).toEqual({
            text: "Update Taskflow on this machine to see limits.",
            action: null,
        });
    });

    test("no accounts stays put while it is read again, whatever the projects do", () => {
        const noAgents = "Install and sign in to Claude, Codex or Antigravity to see limits.";
        expect(text("connected", true, { accounts: [], status: "idle" })).toBe(noAgents);
        expect(text("connected", true, { accounts: [], status: "loading" })).toBe(noAgents);
        expect(text("connecting", true, { accounts: [], status: "idle" })).toBe(noAgents);
    });

    test("a drop is reconnecting until the next handshake is done", () => {
        const none: UsageLimitsLoad = { accounts: [], status: "failed" };
        for (const load of [NONE, LOADING, FAILED, UNSUPPORTED, none]) {
            expect(limitsPlaceholder("connected", false, load)).toEqual({
                text: "Reconnecting…",
                action: null,
            });
        }
    });

    test("unreachable offers a retry; revoked and incompatible don't", () => {
        for (const load of [NONE, LOADING, FAILED, UNSUPPORTED]) {
            expect(limitsPlaceholder("unreachable", false, load)).toEqual({
                text: "Can't reach this machine.",
                action: "reconnect",
            });
        }
        for (const kind of ["revoked", "incompatible"] as const) {
            expect(limitsPlaceholder(kind, false, NONE)).toEqual({
                text: "Can't reach this machine.",
                action: null,
            });
        }
    });
});

describe("limitsNotice", () => {
    const rows = [account()];

    test("says nothing while the rows are fine or being read", () => {
        expect(limitsNotice("connected", true, { accounts: rows, status: "idle" })).toBeNull();
        expect(limitsNotice("connected", true, { accounts: rows, status: "loading" })).toBeNull();
    });

    test("a refresh cut off by a drop is not a failure while the machine reconnects", () => {
        expect(limitsNotice("connected", false, { accounts: rows, status: "failed" })).toBeNull();
        expect(limitsNotice("connecting", false, { accounts: rows, status: "failed" })).toBeNull();
    });

    test("names what is wrong with rows that stay", () => {
        expect(limitsNotice("unreachable", false, { accounts: rows, status: "idle" })).toBe(
            "Can't reach this machine.",
        );
        expect(limitsNotice("connected", true, { accounts: rows, status: "failed" })).toBe(
            "Couldn't load limits.",
        );
        expect(limitsNotice("connected", true, { accounts: rows, status: "unsupported" })).toBe(
            "Update Taskflow on this machine to see limits.",
        );
    });
});

describe("isUpdatingLimits", () => {
    const rows = [account()];

    test("only while rows on screen are being read again", () => {
        expect(isUpdatingLimits(true, { accounts: rows, status: "loading" })).toBe(true);
        for (const status of ["idle", "failed", "unsupported"] as const) {
            expect(isUpdatingLimits(true, { accounts: rows, status })).toBe(false);
        }
    });

    test("without rows the placeholder says it", () => {
        expect(isUpdatingLimits(true, LOADING)).toBe(false);
        expect(isUpdatingLimits(true, { accounts: [], status: "loading" })).toBe(false);
    });

    test("not while the machine reconnects: nothing can arrive", () => {
        expect(isUpdatingLimits(false, { accounts: rows, status: "loading" })).toBe(false);
    });
});

describe("limitRowLabel", () => {
    const readAt = new Date(2026, 11, 22, 16, 18).toISOString();
    const resetsAt = new Date(2026, 11, 26, 21, 11).toISOString();
    const now = new Date(2026, 11, 22, 16, 30);

    test("reads a row as one sentence", () => {
        const weekly = { usedPercent: 60.6, resetsAt, windowMinutes: 10_080 };
        expect(limitRowLabel(account({ weekly, readAt }), now)).toBe(
            "Codex Pro, 61 percent used, resets Sat 21:11, as of 16:18",
        );
    });

    test("without a reading it says why", () => {
        expect(limitRowLabel(account({ plan: null, readAt }), now)).toBe(
            "Codex, No weekly limit, as of 16:18",
        );
        const error = { kind: "signed-out", message: "Not signed in", retryAt: null } as const;
        expect(limitRowLabel(account({ error }), now)).toBe("Codex Pro, Not signed in");
        expect(limitRowLabel(account(), now)).toBe("Codex Pro, no reading yet");
    });
});
