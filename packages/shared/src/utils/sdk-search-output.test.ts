import { describe, expect, it } from "bun:test";
import { parseStructuredSearchOutputText } from "./sdk-search-output";

describe("parseStructuredSearchOutputText", () => {
    it("parses grouped and unnumbered lines including Windows paths", () => {
        const result = parseStructuredSearchOutputText(
            "C:\\repo\\src\\index.ts:\nLine 12: const x = 1;\nsrc/app.ts:export default app;",
        );
        expect(result.matches).toEqual([
            { path: "C:\\repo\\src\\index.ts", line: 12, preview: "const x = 1;" },
            { path: "src/app.ts", preview: "export default app;" },
        ]);
    });

    it("handles pathological long lines without quadratic backtracking", () => {
        const longPrefix = `${"a/".repeat(4000)}file`;
        const started = Date.now();
        const result = parseStructuredSearchOutputText(`${longPrefix}:preview\n${longPrefix}:`);
        expect(Date.now() - started).toBeLessThan(200);
        expect(result.totalMatches).toBe(1);
    });
});
