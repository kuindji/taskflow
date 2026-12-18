import { describe, expect, test } from "bun:test";
import { mediaResourceKey } from "./media";

describe("mediaResourceKey", () => {
    test("equal resources give equal keys", () => {
        expect(mediaResourceKey("s1", { kind: "file", path: "/tmp/a.png" })).toBe(
            mediaResourceKey("s1", { kind: "file", path: "/tmp/a.png" }),
        );
        expect(mediaResourceKey("s1", { kind: "tool-output", itemId: "i", index: 0 })).toBe(
            mediaResourceKey("s1", { kind: "tool-output", itemId: "i", index: 0 }),
        );
    });

    test("a different index, session or kind gives a different key", () => {
        const base = mediaResourceKey("s1", { kind: "tool-output", itemId: "i", index: 0 });
        expect(mediaResourceKey("s1", { kind: "tool-output", itemId: "i", index: 1 })).not.toBe(
            base,
        );
        expect(mediaResourceKey("s2", { kind: "tool-output", itemId: "i", index: 0 })).not.toBe(
            base,
        );
        expect(mediaResourceKey("s1", { kind: "attachment", attachmentId: "i" })).not.toBe(
            mediaResourceKey("s1", { kind: "file", path: "i" }),
        );
    });
});
