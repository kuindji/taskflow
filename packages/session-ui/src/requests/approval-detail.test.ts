import { describe, expect, test } from "bun:test";

import { detailMayClip } from "./approval-detail";

describe("detailMayClip", () => {
    test("a short single-line detail fits", () => {
        expect(detailMayClip("Edit a.ts", 4)).toBe(false);
    });
    test("more newline-separated lines than the limit may clip, however short", () => {
        expect(detailMayClip("Files:\na.ts\nb.ts\nc.ts\nd.ts", 4)).toBe(true);
    });
    test("exactly the limit of short lines fits", () => {
        expect(detailMayClip("Files:\na.ts\nb.ts\nc.ts", 4)).toBe(false);
    });
    test("one long line that wraps past the limit may clip", () => {
        expect(detailMayClip("x".repeat(200), 4)).toBe(true);
    });
    test("blank lines count as lines", () => {
        expect(detailMayClip("a\n\n\n\nb", 4)).toBe(true);
    });
    test("other line terminators count as breaks", () => {
        expect(detailMayClip("a\rb\rc\rd\re", 4)).toBe(true);
        expect(detailMayClip("a\u2028b\u2028c\u2028d\u2028e", 4)).toBe(true);
    });
    test("wide characters take two cells", () => {
        expect(detailMayClip("あ".repeat(70), 4)).toBe(true);
        expect(detailMayClip("あ".repeat(50), 4)).toBe(false);
    });
});
