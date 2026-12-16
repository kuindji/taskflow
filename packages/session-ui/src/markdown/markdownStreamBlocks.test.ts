import { describe, expect, test } from "bun:test";
import { githubHeadingSlug } from "./headingSlug";
import { normalizeMarkdownFragmentId } from "./markdownFragments";
import { splitMarkdownBlocks } from "./markdownStreamBlocks";

describe("splitMarkdownBlocks", () => {
    test("splits only between closed blocks and preserves exact concatenation at every prefix", () => {
        const samples = [
            "# Title\n\nFirst paragraph with `code` and **bold**.\n\nSecond [link](https://example.com).",
            "- one\n- two\n\n- loose three\n\n  continued\n\nAfter the list.",
            "```ts\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter\n\n~~~\nx\n\n~~~~\n\ny\n~~~\n\nend",
            "| a | b |\n| - | - |\n| 1 | 2 |\n\nAfter the table.",
            "intro\n\n★ Insight ─────\nfirst\n\n```\n─────\n```\n\n- point\n─────\n\nafter",
        ];

        for (const text of samples) {
            for (let end = 0; end <= text.length; end += 1) {
                const source = text.slice(0, end);
                const blocks = splitMarkdownBlocks(source) ?? [source];
                expect(blocks.join("")).toBe(source);
            }
        }
    });

    test("splits closed fences, thematic breaks, and inline HTML code spans properly", () => {
        expect(splitMarkdownBlocks("a\n\n```\nb\n\nc\n```\n\n- d\n\n- e\n\nf")).toEqual([
            "a\n\n",
            "```\nb\n\nc\n```\n\n- d\n\n- e\n\n",
            "f",
        ]);
        expect(splitMarkdownBlocks("a\n\n---\n\nb")).toEqual(["a\n\n", "---\n\n", "b"]);
        expect(splitMarkdownBlocks("Use `<details>`\n\nb")).toEqual(["Use `<details>`\n\n", "b"]);
    });

    test("keeps splitting headings with prose punctuation and rejects duplicate heading slugs", () => {
        expect(splitMarkdownBlocks("## Step 1: Install\n\nNext paragraph.")).toEqual([
            "## Step 1: Install\n\n",
            "Next paragraph.",
        ]);
        expect(splitMarkdownBlocks("## Overview\n\nBody\n\n## Overview\n\nMore")).toBeNull();
    });

    test("returns null for document-wide syntax (reference links, raw HTML blocks, display math, footnotes, CRLF)", () => {
        const wholeDocSamples = [
            "[ref]\n\n[ref]: /later",
            "<details>\n\nbody\n\n</details>",
            "$$\na\n\nb\n$$",
            "Note[^1]\n\n[^1]: footnote",
            "Line 1\r\n\r\nLine 2",
        ];

        for (const sample of wholeDocSamples) {
            expect(splitMarkdownBlocks(sample)).toBeNull();
        }
    });

    test("computes GitHub-compatible heading slugs and normalizes fragment IDs", () => {
        expect(githubHeadingSlug("Step 1: Install & Run")).toBe("step-1-install--run");
        expect(normalizeMarkdownFragmentId("#user-content-step-1")).toBe("step-1");
        expect(normalizeMarkdownFragmentId("user-content-user-content-intro")).toBe("intro");
    });
});
