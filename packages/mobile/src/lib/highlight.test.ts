import { describe, expect, test } from "bun:test";
import { highlightCode } from "./highlight";

describe("highlightCode", () => {
    test("marks keywords and numbers", () => {
        const [line] = highlightCode("const a = 1;", "ts");
        expect(line?.find((s) => s.text === "const")?.role).toBe("keyword");
        expect(line?.find((s) => s.text === "1")?.role).toBe("number");
    });
    test("gives one array per line", () => {
        expect(highlightCode("a\nb", "ts")).toHaveLength(2);
    });
    test("round-trips the source text", () => {
        const code = "function f(x) {\n  return `a${x}`;\n}\n";
        const text = highlightCode(code, "javascript")
            .map((line) => line.map((s) => s.text).join(""))
            .join("\n");
        expect(text).toBe(code);
    });
    test("unknown or missing language is all plain", () => {
        for (const language of ["cobol", undefined]) {
            const lines = highlightCode("MOVE 1 TO X", language);
            expect(lines).toHaveLength(1);
            expect(lines[0]?.every((s) => s.role === "plain")).toBe(true);
        }
    });
    test("aliases resolve to a grammar", () => {
        const samples: [string, string, string][] = [
            ["ts", "const x = 1", "keyword"],
            ["typescript", "const x = 1", "keyword"],
            ["js", "const x = 1", "keyword"],
            ["sh", "if true; then echo hi; fi", "keyword"],
            ["bash", "if true; then echo hi; fi", "keyword"],
            ["shell", "if true; then echo hi; fi", "keyword"],
            ["json", '{"a": 1}', "number"],
            ["swift", "let x = 1", "keyword"],
            ["py", "def f(): pass", "keyword"],
        ];
        for (const [language, code, role] of samples) {
            const spans = highlightCode(code, language).flat();
            expect(spans.some((s) => s.role === role)).toBe(true);
        }
    });
    test("maps Prism token aliases used by Swift", () => {
        const code = [
            "@MainActor",
            "struct Counter: View {",
            "    func bump(_ delta: Int) -> Int? {",
            '        let label = "n=\\(delta)"',
            "        #if DEBUG",
            "        return nil",
            "        #endif",
            "    }",
            "}",
        ].join("\n");
        const spans = highlightCode(code, "swift").flat();
        const roleFor = (text: string) => spans.find((s) => s.text === text)?.role;
        expect(roleFor("@MainActor")).toBe("keyword");
        expect(roleFor("Counter")).toBe("type");
        expect(roleFor("bump")).toBe("function");
        expect(roleFor("_")).toBe("keyword");
        expect(roleFor("nil")).toBe("variable");
        expect(roleFor("#if")).toBe("variable");
        expect(roleFor('"n=')).toBe("string");
    });
});
