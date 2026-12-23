import { describe, expect, test } from "bun:test";
import type { SecretRequestField } from "@taskflow/shared";
import { secretRequestInputs } from "@taskflow/shared";
import { secretSaveReply } from "./secret-requests";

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
