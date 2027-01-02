import { describe, expect, it } from "bun:test";
import { extractOutline } from "./outline";

describe("extractOutline", () => {
    it("collects ATX headings with depth, text and slug", () => {
        expect(extractOutline("# Money\n\ntext\n\n## Currency notes\n")).toEqual([
            { depth: 1, text: "Money", id: "money" },
            { depth: 2, text: "Currency notes", id: "currency-notes" },
        ]);
    });

    it("strips inline markup before slugging, matching rehype-slug", () => {
        expect(extractOutline("## The `rates` *table*\n")).toEqual([
            { depth: 2, text: "The rates table", id: "the-rates-table" },
        ]);
    });

    it("uses the link text of a heading link", () => {
        expect(extractOutline("## See [the glossary](./g.md)\n")).toEqual([
            { depth: 2, text: "See the glossary", id: "see-the-glossary" },
        ]);
    });

    it("deduplicates repeated headings the way github-slugger does", () => {
        expect(extractOutline("# Notes\n# Notes\n").map((h) => h.id)).toEqual(["notes", "notes-1"]);
    });

    it("ignores headings inside fenced code blocks", () => {
        expect(extractOutline("```\n# not a heading\n```\n\n# real\n")).toEqual([
            { depth: 1, text: "real", id: "real" },
        ]);
    });

    it("ignores a leading frontmatter block", () => {
        expect(extractOutline("---\ntitle: x\n---\n\n# Real\n")).toEqual([
            { depth: 1, text: "Real", id: "real" },
        ]);
    });

    it("ignores trailing closing hashes", () => {
        expect(extractOutline("## Money ##\n")).toEqual([{ depth: 2, text: "Money", id: "money" }]);
    });

    it("counts setext headings, so a later ATX duplicate gets the rendered suffix", () => {
        expect(extractOutline("Notes\n=====\n\n## Notes\n")).toEqual([
            { depth: 1, text: "Notes", id: "notes" },
            { depth: 2, text: "Notes", id: "notes-1" },
        ]);
    });

    it("slugs a multi-line setext heading the way rehype-slug does", () => {
        expect(extractOutline("Two\nlines\n---\n")).toEqual([
            { depth: 2, text: "Two lines", id: "twolines" },
        ]);
    });

    it("treats --- after a list item, quote or code block as a thematic break", () => {
        expect(extractOutline("- item\n---\n\n> quote\n---\n\n    code\n---\n")).toEqual([]);
    });

    it("does not underline a lazy list continuation into a heading", () => {
        expect(extractOutline("para\n- item\nlazy\n===\n")).toEqual([]);
    });

    it("returns an empty list for a document with no headings", () => {
        expect(extractOutline("just prose\n")).toEqual([]);
    });

    it("preserves trailing # in titles like C# and underscores in snake_case", () => {
        expect(extractOutline("## C#\n## my_var_name\n## `foo_bar` and *baz*\n")).toEqual([
            { depth: 2, text: "C#", id: "c" },
            { depth: 2, text: "my_var_name", id: "my_var_name" },
            { depth: 2, text: "foo_bar and baz", id: "foo_bar-and-baz" },
        ]);
    });

    it("respects fence character and length for nested fenced blocks", () => {
        const md = "````md\n```\n# inside fence\n```\n````\n# outside\n";
        expect(extractOutline(md)).toEqual([{ depth: 1, text: "outside", id: "outside" }]);
    });

    it("handles CRLF line endings for ATX, setext, thematic breaks, frontmatter, and fences", () => {
        const md = [
            "---",
            "title: crlf",
            "---",
            "",
            "# Top Heading ##",
            "",
            "Setext One",
            "==========",
            "",
            "Setext Two",
            "----------",
            "",
            "- list item",
            "---",
            "",
            "```md",
            "# Inside Fence",
            "```",
            "",
            "## Final Heading",
            "",
        ].join("\r\n");
        expect(extractOutline(md)).toEqual([
            { depth: 1, text: "Top Heading", id: "top-heading" },
            { depth: 1, text: "Setext One", id: "setext-one" },
            { depth: 2, text: "Setext Two", id: "setext-two" },
            { depth: 2, text: "Final Heading", id: "final-heading" },
        ]);
    });
});
