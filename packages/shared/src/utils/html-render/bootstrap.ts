// Ported from t3code (MIT): packages/shared/src/htmlRender.ts at 6e8a3394 (page theme and bridge helpers).
import type { HtmlRenderTheme } from "../../types/html-render";
import { base as baseCss, bootstrap } from "./assets.generated";
function rootRule(theme: HtmlRenderTheme): string {
    const declarations = Object.entries(theme.variables)
        .map(([name, value]) => `${name}:${value};`)
        .join("");
    return `:root{color-scheme:${theme.appearance};${declarations}}`;
}

// Consume complete tags, including quoted attributes, so tag-like attribute text is inert.
const HTML_TAG = /<(\/?)([a-z][a-z0-9:-]*)(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;

// The tag patterns below stop at the next `<` outside a quoted value, so matching stays linear in
// the length of the document.
function hasViewportMeta(markup: string): boolean {
    for (const [, closing, name, attrs = ""] of markup.matchAll(HTML_TAG)) {
        if (closing || name.toLowerCase() !== "meta") continue;
        for (const [, attrName, doubleQuoted, singleQuoted, unquoted] of attrs.matchAll(
            /([^\s"'/<=>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
        )) {
            if (attrName?.toLowerCase() === "name") {
                const value = doubleQuoted ?? singleQuoted ?? unquoted;
                if (value?.toLowerCase() === "viewport") return true;
                break;
            }
        }
    }
    return false;
}

function bootstrapMarkup(
    markup: string,
    { dark, light }: { dark: HtmlRenderTheme; light: HtmlRenderTheme },
): string {
    const defaultCss = `${rootRule(dark)}@media (prefers-color-scheme: light){${rootRule(light)}}`;
    return [
        /<meta\s[^<>]*charset/i.test(markup.slice(0, 4096)) ? "" : '<meta charset="utf-8">',
        hasViewportMeta(markup)
            ? ""
            : '<meta name="viewport" content="width=device-width, initial-scale=1">',
        `<style id="taskflow-theme">${defaultCss}</style>`,
        `<style>${baseCss}</style>`,
        `<script>${bootstrap}</script>`,
    ].join("");
}

// Blank inert content without shifting offsets so it cannot receive the bootstrap.
const blankNonMarkup = (html: string) => {
    const scan = html.replace(
        /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$|<\/?[a-z][a-z0-9:-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi,
        (match, raw: string | undefined) =>
            match.startsWith("<!--") || raw || /^<plaintext\b/i.test(match)
                ? " ".repeat(match.length)
                : match,
    );
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    let at = 0;
    for (const match of scan.matchAll(HTML_TAG)) {
        if (match[2].toLowerCase() !== "template") continue;
        if (!match[1]) {
            if (depth++ === 0) start = match.index;
        } else if (depth > 0 && --depth === 0) {
            const end = match.index + match[0].length;
            parts.push(scan.slice(at, start), " ".repeat(end - start));
            at = end;
        }
    }
    if (depth > 0) {
        parts.push(scan.slice(at, start), " ".repeat(scan.length - start));
        at = scan.length;
    }
    parts.push(scan.slice(at));
    return parts.join("");
};

export function injectHtmlRenderBootstrap(
    html: string,
    baseline: { dark: HtmlRenderTheme; light: HtmlRenderTheme },
): string {
    const scan = blankNonMarkup(html);
    const markup = bootstrapMarkup(scan, baseline);
    const tags = [...scan.matchAll(HTML_TAG)];
    const headOpen = tags.find((match) => !match[1] && match[2].toLowerCase() === "head");
    if (headOpen) {
        const at = headOpen.index + headOpen[0].length;
        return html.slice(0, at) + markup + html.slice(at);
    }
    const htmlOpen = tags.find((match) => !match[1] && match[2].toLowerCase() === "html");
    if (htmlOpen) {
        const at = htmlOpen.index + htmlOpen[0].length;
        return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
    }
    const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
    if (doctype) {
        const at = doctype[0].length;
        return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
    }
    return `<!doctype html><head>${markup}</head>${html}`;
}
