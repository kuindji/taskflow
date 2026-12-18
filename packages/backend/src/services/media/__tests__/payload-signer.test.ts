import { describe, expect, test } from "bun:test";
import { createPayloadSigner } from "../payload-signer";

interface Claims {
    sid: string;
    exp: number;
}

function isClaims(value: unknown): value is Claims {
    return (
        typeof value === "object" &&
        value !== null &&
        "sid" in value &&
        typeof value.sid === "string" &&
        "exp" in value &&
        typeof value.exp === "number"
    );
}

const KEY = "k".repeat(43);

function flipLastChar(value: string): string {
    const last = value.at(-1) === "A" ? "B" : "A";
    return value.slice(0, -1) + last;
}

describe("createPayloadSigner", () => {
    test("verifies what it signed", () => {
        const signer = createPayloadSigner(KEY);
        const token = signer.sign({ sid: "s1", exp: 42 });
        expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
        expect(signer.verify(token, isClaims)).toEqual({ sid: "s1", exp: 42 });
    });

    test("a different key does not verify", () => {
        const token = createPayloadSigner(KEY).sign({ sid: "s1", exp: 1 });
        expect(createPayloadSigner("x".repeat(43)).verify(token, isClaims)).toBeNull();
    });

    test("a flipped signature byte is refused", () => {
        const signer = createPayloadSigner(KEY);
        const token = signer.sign({ sid: "s1", exp: 1 });
        const [payload, signature] = token.split(".");
        const bytes = Buffer.from(signature, "base64url");
        bytes[0] ^= 0x01;
        expect(signer.verify(`${payload}.${bytes.toString("base64url")}`, isClaims)).toBeNull();
        expect(signer.verify(flipLastChar(token), isClaims)).toBeNull();
    });

    test("edited claims are refused", () => {
        const signer = createPayloadSigner(KEY);
        const token = signer.sign({ sid: "s1", exp: 1 });
        const signature = token.split(".")[1];
        const forged = Buffer.from(JSON.stringify({ sid: "s2", exp: 1 })).toString("base64url");
        expect(signer.verify(`${forged}.${signature}`, isClaims)).toBeNull();
    });

    test("validly signed claims of the wrong shape are null", () => {
        const signer = createPayloadSigner(KEY);
        expect(signer.verify(signer.sign({ sid: 1 }), isClaims)).toBeNull();
        expect(signer.verify(signer.sign("text"), isClaims)).toBeNull();
    });

    test("malformed tokens are null", () => {
        const signer = createPayloadSigner(KEY);
        const valid = signer.sign({ sid: "s1", exp: 1 });
        const [payload, signature] = valid.split(".");
        for (const token of [
            "",
            ".",
            "a.b.c",
            "a.b",
            `${valid}.x`,
            payload,
            `.${signature}`,
            `${payload}.`,
            "!!!.???",
        ]) {
            expect(signer.verify(token, isClaims)).toBeNull();
        }
    });
});
