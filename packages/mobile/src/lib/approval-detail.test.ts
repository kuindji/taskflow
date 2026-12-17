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
});
