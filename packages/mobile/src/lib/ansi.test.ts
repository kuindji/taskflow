import { describe, expect, test } from "bun:test";
import { parseAnsi } from "./ansi";

describe("parseAnsi", () => {
    test("colours a span and resets", () => {
        expect(parseAnsi("\u001b[31mred\u001b[0m ok")).toEqual([
            [
                { text: "red", fg: "red", bold: false },
                { text: " ok", fg: null, bold: false },
            ],
        ]);
    });
    test("1;92 is bold bright green", () => {
        expect(parseAnsi("\u001b[1;92mgo")).toEqual([
            [{ text: "go", fg: "brightGreen", bold: true }],
        ]);
    });
    test("22 clears bold and 39 clears the colour", () => {
        expect(parseAnsi("\u001b[1;31ma\u001b[22mb\u001b[39mc")).toEqual([
            [
                { text: "a", fg: "red", bold: true },
                { text: "b", fg: "red", bold: false },
                { text: "c", fg: null, bold: false },
            ],
        ]);
    });
    test("drops cursor, OSC and 256-colour sequences but keeps the text", () => {
        expect(parseAnsi("\u001b[2K\u001b[1Aa\u001b]0;title\u0007b\u001b[38;5;200mc")).toEqual([
            [{ text: "abc", fg: null, bold: false }],
        ]);
    });
    test("splits on \\r\\n and bare \\n, carrying style across lines", () => {
        expect(parseAnsi("\u001b[32mone\r\ntwo\nthree")).toEqual([
            [{ text: "one", fg: "green", bold: false }],
            [{ text: "two", fg: "green", bold: false }],
            [{ text: "three", fg: "green", bold: false }],
        ]);
    });
    test("empty input is one empty line", () => {
        expect(parseAnsi("")).toEqual([[]]);
    });
});
