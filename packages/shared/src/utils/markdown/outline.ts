import GithubSlugger from "github-slugger";

interface OutlineEntry {
    depth: number;
    text: string;
    id: string;
}

const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A line that opens a list item or blockquote; lazy lines after it belong to that container. */
const CONTAINER_START = /^ {0,3}(?:>|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$))/;
const INDENTED_CODE = /^(?: {4}|\t)/;

/** Strip optional CommonMark ATX closing hash sequence (`## title ##`, `## ##`, but keep `## C#`). */
function stripClosingHashes(raw: string): string {
    const trimmed = raw.trimEnd();
    if (/^#+$/.test(trimmed)) return "";
    return trimmed.replace(/[ \t]+#+$/, "").trimEnd();
}

/** Reduce inline markdown to the plain text rehype-slug would see. */
function stripInline(text: string): string {
    const codeSpans: string[] = [];
    const protectedText = text.replace(/`([^`]*)`/g, (_match, inner: string) => {
        const token = `\0CODE${codeSpans.length}\0`;
        codeSpans.push(inner);
        return token;
    });
    const stripped = protectedText
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
        .replace(/\[\[([^\]]+)\]\]/g, "$1")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/(?<![\p{L}\p{N}])__(?!\s)(.+?)(?<!\s)__(?![\p{L}\p{N}])/gu, "$1")
        .replace(/\*(.*?)\*/g, "$1")
        .replace(/(?<![\p{L}\p{N}])_(?!\s)(.+?)(?<!\s)_(?![\p{L}\p{N}])/gu, "$1")
        .replace(/~~(.*?)~~/g, "$1");
    return stripped
        .replace(/\0CODE(\d+)\0/g, (_match, idx: string) => codeSpans[Number(idx)] ?? "")
        .trim();
}

/**
 * Extract the heading outline from markdown source, skipping fenced code and a
 * leading frontmatter block. Ids come from `github-slugger`, the same generator
 * `rehype-slug` uses, so they match the rendered DOM including its `-1`, `-2`
 * disambiguation suffixes. Setext headings (a paragraph underlined with `===`
 * or `---`) count too, or every later duplicate would get the wrong suffix.
 */
function extractOutline(source: string): OutlineEntry[] {
    const lines = source.split(/\r\n|\r|\n/);
    const slugger = new GithubSlugger();
    const out: OutlineEntry[] = [];
    let fence: { char: string; length: number } | null = null;
    let start = 0;

    if (lines[0]?.trimEnd() === "---") {
        const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === "---");
        if (end > 0) start = end + 1;
    }

    // Lines of the open top-level paragraph, which a setext underline turns
    // into a heading; null while inside a list item or blockquote, whose lazy
    // continuation lines cannot be underlined into a top-level heading.
    let paragraph: string[] | null = [];
    const pushHeading = (depth: number, raw: string, display: string) => {
        const text = stripInline(display);
        if (text === "") return;
        out.push({ depth, text, id: slugger.slug(stripInline(raw)) });
    };

    for (let i = start; i < lines.length; i++) {
        const line = lines[i];
        if (fence !== null) {
            const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
            if (
                closeMatch &&
                closeMatch[1][0] === fence.char &&
                closeMatch[1].length >= fence.length
            ) {
                fence = null;
                paragraph = [];
            }
            continue;
        }
        const openMatch = FENCE_OPEN.exec(line);
        if (openMatch) {
            const marker = openMatch[1];
            const info = openMatch[2];
            // CommonMark: backtick fence info strings cannot contain backticks.
            if (marker[0] !== "`" || !info.includes("`")) {
                fence = { char: marker[0], length: marker.length };
                paragraph = [];
                continue;
            }
        }

        if (line.trim() === "") {
            paragraph = [];
            continue;
        }

        const heading = HEADING.exec(line);
        if (heading) {
            const body = stripClosingHashes(heading[2] ?? "");
            pushHeading(heading[1].length, body, body);
            paragraph = [];
            continue;
        }

        const underline = SETEXT_UNDERLINE.exec(line);
        if (underline && paragraph !== null && paragraph.length > 0) {
            const depth = underline[1].startsWith("=") ? 1 : 2;
            const parts = paragraph.map((part) => part.trim());
            pushHeading(depth, parts.join("\n"), parts.join(" "));
            paragraph = [];
            continue;
        }

        if (THEMATIC_BREAK.test(line)) {
            paragraph = [];
            continue;
        }
        if (paragraph === null) continue;
        if (CONTAINER_START.test(line)) {
            paragraph = null;
            continue;
        }
        if (paragraph.length === 0 && INDENTED_CODE.test(line)) continue;
        paragraph.push(line);
    }

    return out;
}

export type { OutlineEntry };
export { extractOutline };
