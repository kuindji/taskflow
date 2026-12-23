import { describe, expect, it } from "bun:test";
import { createInputReader } from "../../src/services/terminal-input";

/** What the reader makes of all this, typed one piece after the other. */
function read(...pieces: string[]) {
    const reader = createInputReader();
    const seen = pieces.map((piece) => reader(piece));
    return {
        isSent: seen.some((input) => input.isSent),
        mayLeaveConversation: seen.some((input) => input.mayLeaveConversation),
    };
}

describe("createInputReader", () => {
    it("notices Enter", () => {
        expect(read("h", "i").isSent).toBe(false);
        expect(read("h", "i", "\r").isSent).toBe(true);
        expect(read("hi", "\x1b[13u").isSent).toBe(true);
    });

    it("takes Shift+Enter and Alt+Enter for a new line", () => {
        expect(read("h", "i", "\x1b\r").isSent).toBe(false);
        expect(read("h", "\x1b\r", "i", "\r").isSent).toBe(true);
        expect(read("/new", "\x1b\r", "\r").mayLeaveConversation).toBe(true);
        // Escape and then Enter are two keys.
        expect(read("\x1b", "\r").isSent).toBe(true);
    });

    it("notices commands that open another conversation", () => {
        for (const pieces of [
            ["/new\r"],
            ["/", "n", "e", "w", "\r"],
            // The menu completes it.
            ["/ne", "\r"],
            ["/", "\x1b[B", "\r"],
            ["/resume 123\r"],
            ["\x1b[200~/clear\x1b[201~", "\r"],
            ["x", "\x7f", "/new", "\r"],
            ["hello\r/new\r"],
            // The slash goes in front afterwards.
            ["new", "\x1b[H", "/", "\r"],
            ["new", "\x01", "/", "\r"],
            ["ew", "\x1b[D", "\x1b[D", "/n", "\r"],
            // Deleted at the cursor, which is not where the text ends.
            ["newx", "\x1b[H", "/", "\x1b[F", "\x7f", "\r"],
            ["new x", "\x1b[H", "/", "\x1b[F", "\x17", "\r"],
            // OpenCode's leader key.
            ["\x18", "n"],
        ]) {
            expect([pieces, read(...pieces).mayLeaveConversation]).toEqual([pieces, true]);
        }
    });

    it("doesn't take anything else for one", () => {
        for (const pieces of [
            ["/new"],
            ["/model\r"],
            ["hello /new\r"],
            ["a new one\r"],
            ["/new", "\x15", "hello\r"],
            ["a new one", "\x1b[H", "this is ", "\r"],
            // An answer picked from a list.
            ["\x1b[B", "\r"],
            ["\x1b[I", "\x1b[<0;10;5M", "\r"],
        ]) {
            expect([pieces, read(...pieces).mayLeaveConversation]).toEqual([pieces, false]);
        }
    });
});
