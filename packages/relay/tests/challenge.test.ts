import { beforeAll, describe, expect, test } from "bun:test";
import { checkChallenge, createChallenge } from "../src/challenge";
import { deriveKeys, type RelayKeys } from "../src/secrets";
import { randomSecret, withChangedCharacter } from "./helpers";

const NOW = Date.UTC(2026, 11, 31);
const FIVE_MINUTES = 5 * 60_000;

let keys: RelayKeys;
let challenge: string;

beforeAll(async () => {
    keys = await deriveKeys(randomSecret());
    challenge = await createChallenge(keys, NOW);
});

describe("deriveKeys", () => {
    test("refuses a secret under 32 bytes or that is no base64, without repeating it", async () => {
        for (const secret of [
            "",
            "AAAA",
            randomSecret(31),
            "not base64 at all, but long enough!!!",
        ]) {
            const error = await deriveKeys(secret).then(
                () => null,
                (reason: unknown) => reason,
            );
            expect(error).toBeInstanceOf(Error);
            if (secret) expect(String(error)).not.toContain(secret);
        }
    });

    test("accepts the line break `openssl rand -base64` ends with", async () => {
        const secret = randomSecret();
        const piped = await deriveKeys(`${secret}\n`);
        const typed = await deriveKeys(secret);
        expect(await checkChallenge(typed, await createChallenge(piped, NOW), NOW)).toBe(true);
    });
});

describe("challenge", () => {
    test("is accepted at once and for five minutes", async () => {
        expect(await checkChallenge(keys, challenge, NOW)).toBe(true);
        expect(await checkChallenge(keys, challenge, NOW + FIVE_MINUTES)).toBe(true);
    });

    test("is refused after five minutes", async () => {
        expect(await checkChallenge(keys, challenge, NOW + FIVE_MINUTES + 1)).toBe(false);
    });

    test("is refused when it comes from the future", async () => {
        expect(await checkChallenge(keys, challenge, NOW - 1)).toBe(false);
    });

    test("differs every time", async () => {
        expect(await createChallenge(keys, NOW)).not.toBe(challenge);
    });

    test("is refused with any character changed", async () => {
        for (let index = 0; index < challenge.length; index++) {
            for (const bit of ["highest", "lowest"] as const) {
                const changed = withChangedCharacter(challenge, index, bit);
                expect(await checkChallenge(keys, changed, NOW)).toBe(false);
            }
        }
    });

    test("is refused under another secret", async () => {
        const others = await deriveKeys(randomSecret());
        expect(await checkChallenge(others, challenge, NOW)).toBe(false);
    });

    test("is refused when it isn't one", async () => {
        const [time = "", random = ""] = challenge.split(".");
        for (const text of [
            "",
            "a.b",
            "..",
            "a.b.c.d",
            `${time}.${random}`,
            `${time}.${random}.`,
            `${challenge}.`,
            `${challenge}=`,
            `${challenge}\n`,
            "x".repeat(10_240),
            `${"x".repeat(5_000)}.${"y".repeat(5_000)}.zzzz`,
        ]) {
            expect(await checkChallenge(keys, text, NOW)).toBe(false);
        }
    });
});
