import { describe, expect, it } from "bun:test";
import {
    formatAutoCompactTokens,
    normalizeAutoCompactTokens,
    parseAutoCompactTokens,
} from "./auto-compact";

describe("auto-compact limit", () => {
    it("reads the ways people write a token count", () => {
        for (const text of ["200k", "200K", "200", "200000", "200,000", " 200 k ", "0.2M"]) {
            expect([text, parseAutoCompactTokens(text)]).toEqual([text, 200_000]);
        }
        for (const text of ["", "lots", "-5", "20x"]) {
            expect([text, parseAutoCompactTokens(text)]).toEqual([text, null]);
        }
    });

    it("raises a limit that is too low for the agent and drops what isn't one", () => {
        expect(normalizeAutoCompactTokens("claude", 60_000)).toBe(100_000);
        expect(normalizeAutoCompactTokens("codex", 60_000)).toBe(60_000);
        for (const value of [0, -1, Number.NaN, "200000", null, undefined]) {
            expect(normalizeAutoCompactTokens("claude", value)).toBeUndefined();
        }
    });

    it("shows a limit the way it is typed", () => {
        expect(formatAutoCompactTokens(200_000)).toBe("200k");
        expect(formatAutoCompactTokens(200_500)).toBe("200500");
        expect(formatAutoCompactTokens(undefined)).toBe("");
    });
});
