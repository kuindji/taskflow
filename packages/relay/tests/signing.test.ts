import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { apnsToken } from "../src/signing";

const STEP = 40 * 60_000;
/** The start of a step. */
const START = Math.floor(Date.UTC(2026, 11, 31) / STEP) * STEP;

const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
const key = {
    p8: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    keyId: "ABC1234567",
    teamId: "TEAM123456",
};

function decodePart(part: string | undefined): unknown {
    return JSON.parse(Buffer.from(part ?? "", "base64url").toString());
}

function isSigned(token: string): boolean {
    const [header, claims, signature = ""] = token.split(".");
    return verify(
        "sha256",
        Buffer.from(`${header}.${claims}`),
        { key: pair.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
    );
}

describe("apnsToken", () => {
    test("says what Apple expects and nothing else", async () => {
        const [header, claims, , ...rest] = (await apnsToken(key, START + 1234)).split(".");
        expect(decodePart(header)).toStrictEqual({ alg: "ES256", kid: "ABC1234567" });
        expect(decodePart(claims)).toStrictEqual({ iss: "TEAM123456", iat: START / 1000 });
        expect(rest).toEqual([]);
    });

    test("is signed with the key", async () => {
        // About half of all signatures have a high S, so several steps cover both kinds.
        for (let step = 0; step < 8; step++) {
            expect(isSigned(await apnsToken(key, START + step * STEP))).toBe(true);
        }
    });

    test("is the same text for a whole step, and another in the next one", async () => {
        const first = await apnsToken(key, START);
        expect(await apnsToken({ ...key }, START + STEP - 1)).toBe(first);
        expect(await apnsToken(key, START + STEP)).not.toBe(first);
    });

    test("accepts a key with the line breaks of any system", async () => {
        const first = await apnsToken(key, START);
        for (const p8 of [key.p8.trim(), key.p8.replaceAll("\n", "\r\n")]) {
            expect(await apnsToken({ ...key, p8 }, START)).toBe(first);
        }
    });

    test("refuses a key it can't read, without repeating it", async () => {
        const middle = Math.floor(key.p8.length / 2);
        for (const p8 of [
            "",
            "broken-key-text",
            key.p8.slice(0, middle),
            `${key.p8.slice(0, middle)}!${key.p8.slice(middle)}`,
            generateKeyPairSync("ed25519")
                .privateKey.export({ type: "pkcs8", format: "pem" })
                .toString(),
        ]) {
            const error = await apnsToken({ ...key, p8 }, START).then(
                () => null,
                (reason: unknown) => reason,
            );
            expect(error).toBeInstanceOf(Error);
            const shown = Bun.inspect(error);
            for (const line of p8.split("\n")) {
                if (line && !line.startsWith("-----")) expect(shown).not.toContain(line);
            }
        }
    });
});
