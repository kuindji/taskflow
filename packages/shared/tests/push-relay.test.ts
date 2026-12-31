import { describe, expect, test } from "bun:test";
import { attestedText, parsePushAddress } from "@taskflow/shared/push-relay";

const address = {
    token: "ab".repeat(32),
    bundleId: "com.example.app",
    environment: "production",
} as const;

describe("attestedText", () => {
    test("joins the challenge and the address with line breaks", () => {
        expect(attestedText("c", { token: "aa", bundleId: "b", environment: "production" })).toBe(
            "c\naa\nb\nproduction",
        );
    });
});

describe("parsePushAddress", () => {
    test("reads an address, lower-cases its token and drops other fields", () => {
        expect(
            parsePushAddress({ ...address, token: address.token.toUpperCase(), extra: 1 }),
        ).toEqual(address);
    });

    test("accepts tokens of 64 to 200 characters only", () => {
        expect(parsePushAddress({ ...address, token: "a".repeat(200) })).not.toBeNull();
        expect(parsePushAddress({ ...address, token: "a".repeat(63) })).toBeNull();
        expect(parsePushAddress({ ...address, token: "a".repeat(201) })).toBeNull();
    });

    test("refuses a token that isn't whole bytes", () => {
        expect(parsePushAddress({ ...address, token: `${address.token}a` })).toBeNull();
    });

    test("refuses a line break, so no field can pose as another", () => {
        expect(parsePushAddress({ ...address, token: `${address.token}\n` })).toBeNull();
        expect(parsePushAddress({ ...address, bundleId: "com.example\nproduction" })).toBeNull();
    });

    test("refuses a wrong environment", () => {
        expect(parsePushAddress({ ...address, environment: "sandbox" })).toBeNull();
    });

    test("refuses a missing field and anything that is no object", () => {
        for (const field of ["token", "bundleId", "environment"] as const) {
            expect(parsePushAddress({ ...address, [field]: undefined })).toBeNull();
        }
        for (const value of [null, undefined, "text", 1, []]) {
            expect(parsePushAddress(value)).toBeNull();
        }
    });
});
