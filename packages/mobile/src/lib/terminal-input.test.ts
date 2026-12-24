import { describe, expect, test } from "bun:test";

import { applyModifier, encodeTerminalPaste, isPasteChord, terminalKeys } from "./terminal-input";

describe("applyModifier", () => {
    test.each([
        ["c", "\x03"],
        ["C", "\x03"],
        ["[", "\x1b"],
        [" ", "\x00"],
        ["/", "\x1f"],
        ["6", "\x1e"],
        ["\x1b[A", "\x1b[1;5A"],
        ["25\r", "25\r"],
        ["hello", "hello"],
    ])("ctrl+%j is %j", (data, expected) => {
        expect(applyModifier(data, "ctrl")).toBe(expected);
    });

    test.each([
        ["b", "\x1bb"],
        ["\x1b[D", "\x1b[1;3D"],
        ["\x7f", "\x1b\x7f"],
    ])("alt+%j is %j", (data, expected) => {
        expect(applyModifier(data, "meta")).toBe(expected);
    });
});

describe("isPasteChord", () => {
    test("is cmd+v on a Mac and ctrl+v elsewhere", () => {
        expect(isPasteChord("v", "meta", "darwin")).toBe(true);
        expect(isPasteChord("v", "ctrl", "darwin")).toBe(false);
        expect(isPasteChord("V", "ctrl", "linux")).toBe(true);
        expect(isPasteChord("v", "meta", "linux")).toBe(false);
        expect(isPasteChord("c", "meta", "darwin")).toBe(false);
    });
});

describe("encodeTerminalPaste", () => {
    test("a multi-line paste stays one paste", () => {
        expect(encodeTerminalPaste("a\nb", true)).toBe("\x1b[200~a\rb\x1b[201~");
        expect(encodeTerminalPaste("a\nb", false)).toBe("a\rb");
        expect(encodeTerminalPaste("a\r\nb\tc", false)).toBe("a\rb\tc");
    });

    test("a paste can't end the paste early", () => {
        expect(encodeTerminalPaste("safe\x1b[201~; rm\n", true)).toBe(
            "\x1b[200~safe [201~; rm\r\x1b[201~",
        );
    });
});

describe("terminalKeys", () => {
    test("come in order, with the machine's own modifier", () => {
        const keys = terminalKeys("darwin");
        expect(keys.map((key) => key.label)).toEqual([
            "esc",
            "ctrl",
            "cmd",
            "tab",
            "⇧tab",
            "⇧⏎",
            "↑",
            "↓",
            "←",
            "→",
            "~",
            "|",
            "/",
            "-",
        ]);
        expect(terminalKeys("linux")[2]?.label).toBe("alt");
        expect(terminalKeys("linux")[2]?.modifier).toBe("meta");
        const data = Object.fromEntries(keys.map((key) => [key.id, key.data]));
        expect(data).toMatchObject({
            esc: "\x1b",
            tab: "\t",
            "shift-tab": "\x1b[Z",
            newline: "\x1b\r",
            up: "\x1b[A",
            down: "\x1b[B",
            left: "\x1b[D",
            right: "\x1b[C",
        });
    });
});
