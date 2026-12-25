import { describe, expect, test } from "bun:test";

import {
    attentionOf,
    attentionReasonText,
    sortByAttention,
    type Attention,
    type AttentionFacts,
} from "./attention";

const SDK = { mode: "sdk", state: "live" } as const;
const T1 = "2026-12-23T10:00:00.000Z";
const T2 = "2026-12-23T11:00:00.000Z";

const facts = (over: Partial<AttentionFacts> = {}): AttentionFacts => ({
    status: undefined,
    pendingCount: 0,
    pendingKind: null,
    pendingSince: null,
    pendingApproval: null,
    outcome: undefined,
    unsentSince: null,
    ...over,
});

describe("attentionOf", () => {
    test("a request wins over an unseen outcome", () => {
        expect(
            attentionOf(
                SDK,
                facts({
                    status: "attention",
                    pendingCount: 1,
                    pendingKind: "plan",
                    pendingSince: T1,
                    outcome: { id: "o", at: T2 },
                }),
            ),
        ).toEqual({ reason: "plan", since: T1 });
    });

    test("a request without a kind", () => {
        expect(attentionOf(SDK, facts({ status: "attention", pendingCount: 1 }))).toEqual({
            reason: "input",
            since: null,
        });
    });

    test("a finished chat, with and without a time, and without an outcome", () => {
        const finished = (at: string | null) =>
            attentionOf(SDK, facts({ status: "attention", outcome: { id: "o", at } }));
        expect(finished(T2)).toEqual({ reason: "finished", since: T2 });
        expect(finished(null)).toEqual({ reason: "finished", since: null });
        expect(attentionOf(SDK, facts({ status: "attention" }))).toBeNull();
    });

    test("a legacy record without a state counts as live", () => {
        expect(attentionOf({ mode: "sdk" }, facts({ pendingCount: 1 }))?.reason).toBe("input");
    });

    test("nothing to list", () => {
        const outcome = { id: "o", at: T1 };
        for (const status of [undefined, "working", "initializing"] as const) {
            expect(attentionOf(SDK, facts({ status, outcome }))).toBeNull();
        }
        const waiting = facts({ status: "attention", pendingCount: 1, outcome });
        expect(attentionOf({ mode: "cli" }, waiting)).toBeNull();
        expect(attentionOf({}, waiting)).toBeNull();
        expect(attentionOf({ mode: "sdk", state: "interrupted" }, waiting)).toBeNull();
    });

    test("an unsent answer is listed for an idle and for a working chat", () => {
        for (const status of [undefined, "working"] as const) {
            expect(attentionOf(SDK, facts({ status, unsentSince: T1 }))).toEqual({
                reason: "unsent",
                since: T1,
            });
        }
    });

    test("a request, then a finished turn, come before an unsent answer", () => {
        const outcome = { id: "o", at: T2 };
        expect(attentionOf(SDK, facts({ pendingCount: 1, unsentSince: T1 }))?.reason).toBe("input");
        expect(
            attentionOf(SDK, facts({ status: "attention", outcome, unsentSince: T1 }))?.reason,
        ).toBe("finished");
    });

    test("an interrupted chat is listed for an unsent answer only", () => {
        const interrupted = { mode: "sdk", state: "interrupted" } as const;
        expect(attentionOf(interrupted, facts({ pendingCount: 1 }))).toBeNull();
        expect(
            attentionOf(interrupted, facts({ pendingCount: 1, pendingSince: T2, unsentSince: T1 })),
        ).toEqual({ reason: "unsent", since: T1 });
    });

    test("a CLI session never is", () => {
        expect(attentionOf({ mode: "cli", state: "live" }, facts({ unsentSince: T1 }))).toBeNull();
    });
});

describe("sortByAttention", () => {
    const row = (sessionId: string, reason: Attention["reason"], since: string | null) => ({
        sessionId,
        attention: { reason, since },
    });
    const ids = (rows: { sessionId: string }[]) => rows.map((r) => r.sessionId);

    test("requests first, newest first, without a valid time last in the group", () => {
        const rows = [
            row("finished-new", "finished", T2),
            row("question-old", "question", T1),
            row("finished-untimed", "finished", null),
            row("approval-new", "approval", T2),
            row("plan-garbage", "plan", "garbage"),
        ];
        const before = [...rows];
        expect(ids(sortByAttention(rows))).toEqual([
            "approval-new",
            "question-old",
            "plan-garbage",
            "finished-new",
            "finished-untimed",
        ]);
        expect(rows).toEqual(before);
    });

    test("unsent answers come last, whatever their time", () => {
        const rows = [
            row("unsent-new", "unsent", T2),
            row("unsent-old", "unsent", T1),
            row("finished-old", "finished", T1),
            row("approval-old", "approval", T1),
        ];
        expect(ids(sortByAttention(rows))).toEqual([
            "approval-old",
            "finished-old",
            "unsent-new",
            "unsent-old",
        ]);
    });

    test("ties don't depend on the order given", () => {
        const rows = [
            row("b", "finished", T1),
            row("a", "finished", T1),
            row("d", "finished", null),
            row("c", "finished", null),
        ];
        expect(ids(sortByAttention(rows))).toEqual(["a", "b", "c", "d"]);
        expect(ids(sortByAttention([...rows].reverse()))).toEqual(["a", "b", "c", "d"]);
    });
});

test("attentionReasonText", () => {
    expect(
        (["approval", "question", "plan", "input", "finished", "unsent"] as const).map(
            attentionReasonText,
        ),
    ).toEqual([
        "needs approval",
        "has a question",
        "plan ready",
        "needs input",
        "your turn",
        "unsent answer",
    ]);
});
