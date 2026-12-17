import { describe, expect, test } from "bun:test";
import { formatPairCodeInput } from "./pair-input";

describe("formatPairCodeInput", () => {
    test("upper-cases, drops spaces and inserts the dash after 4", () => {
        expect(formatPairCodeInput("ab12 cd34")).toBe("AB12-CD34");
        expect(formatPairCodeInput("ab1")).toBe("AB1");
        expect(formatPairCodeInput("AB12-")).toBe("AB12");
        expect(formatPairCodeInput("ab12c")).toBe("AB12-C");
    });
    test("caps at 8 characters and drops punctuation", () => {
        expect(formatPairCodeInput("ab12cd34ef")).toBe("AB12-CD34");
        expect(formatPairCodeInput("ab.12")).toBe("AB12");
    });
});
