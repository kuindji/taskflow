import { describe, expect, test } from "bun:test";
import type { SdkSecretRequestItem, SecretRequestField } from "@taskflow/shared";
import { secretRequestInputs } from "@taskflow/shared";
import { secretRequestOutcome, secretSaveReply } from "./secret-requests";

const inputs = (fields?: SecretRequestField[]) =>
    secretRequestInputs({ label: "KEY", reason: "Needed.", ...(fields ? { fields } : {}) });

describe("secretSaveReply", () => {
    test("a single value goes out as typed, under the key `value`", () => {
        expect(secretSaveReply(inputs(), { value: " made up " })).toEqual({
            type: "save",
            values: { value: " made up " },
        });
    });

    test("nothing typed, or only blanks, can't be saved", () => {
        expect(secretSaveReply(inputs(), {})).toBeNull();
        expect(secretSaveReply(inputs(), { value: "  " })).toBeNull();
    });

    test("every required field needs a value; empty optional ones are left out", () => {
        const fields = inputs([
            { name: "id", label: "ID" },
            { name: "secret", label: "Secret" },
            { name: "note", label: "Note", optional: true },
        ]);
        expect(secretSaveReply(fields, { id: "a", note: "n" })).toBeNull();
        expect(secretSaveReply(fields, { id: "a", secret: "b", note: "" })).toEqual({
            type: "save",
            values: { id: "a", secret: "b" },
        });
    });

    test("with optional fields only, one of them needs a value", () => {
        const fields = inputs([
            { name: "a", label: "A", optional: true },
            { name: "b", label: "B", optional: true },
        ]);
        expect(secretSaveReply(fields, {})).toBeNull();
        expect(secretSaveReply(fields, { b: "x" })).toEqual({ type: "save", values: { b: "x" } });
    });

    test("a field named like something every object has is empty until typed", () => {
        expect(
            secretSaveReply(inputs([{ name: "constructor", label: "Constructor" }]), {}),
        ).toBeNull();
    });
});

describe("secretRequestOutcome", () => {
    const outcome = (item: Partial<SdkSecretRequestItem>, readOnly = false) =>
        secretRequestOutcome(
            {
                id: "secret-1",
                turnId: "turn-1",
                createdAt: "2026-12-23T00:00:00.000Z",
                kind: "secret_request",
                label: "KEY",
                reason: "Needed.",
                status: "pending",
                ...item,
            },
            readOnly,
        );

    test("says how it ended", () => {
        expect(outcome({ status: "saved", delivery: "sent" })).toBe("Saved");
        expect(outcome({ status: "saved", delivery: "sending" })).toBe("Saved");
        expect(outcome({ status: "saved" })).toBe("Saved");
        expect(outcome({ status: "declined", delivery: "sent" })).toBe("Declined");
        expect(outcome({ status: "cancelled" })).toBe("Closed");
    });

    test("says that an answer still waits for its turn", () => {
        expect(outcome({ status: "saved", delivery: "queued" })).toBe(
            "Saved, not sent to the agent yet",
        );
        expect(outcome({ status: "declined", delivery: "queued" }, true)).toBe(
            "Declined, not sent to the agent yet",
        );
    });

    test("is nothing while the card in a live chat says it", () => {
        expect(outcome({})).toBeNull();
        expect(outcome({ status: "saved", delivery: "unconfirmed" })).toBeNull();
    });

    test("says in a transcript what the card would", () => {
        expect(outcome({}, true)).toBe("Not answered");
        expect(outcome({ status: "saved", delivery: "unconfirmed" }, true)).toBe(
            "Saved, may not have reached the agent",
        );
        // The chat stopped while the answer was on its way.
        expect(outcome({ status: "saved", delivery: "sending" }, true)).toBe(
            "Saved, may not have reached the agent",
        );
    });
});
