import { describe, expect, test } from "bun:test";
import { PAIR_CODE_ALPHABET, formatPairingLink, normalizePairCode } from "./pairing";

describe("pairing helpers", () => {
    test("normalizePairCode uppercases and drops spaces and dashes", () => {
        expect(normalizePairCode(" ab12-cd34 ")).toBe("AB12CD34");
        expect(normalizePairCode("ab 12\tcd-34")).toBe("AB12CD34");
    });

    test("formatPairingLink encodes the origin into the host param", () => {
        expect(formatPairingLink("https://studio.tail4c21.ts.net:8443", "AB12CD34")).toBe(
            "taskflow://pair?host=https%3A%2F%2Fstudio.tail4c21.ts.net%3A8443&code=AB12CD34",
        );
    });

    test("the code alphabet is Crockford base 32", () => {
        expect(PAIR_CODE_ALPHABET).toHaveLength(32);
        expect(PAIR_CODE_ALPHABET).not.toMatch(/[ILOU]/);
    });
});
