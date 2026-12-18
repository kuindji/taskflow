/**
 * String-level SVG sanitiser for untrusted chat media (design: "Client-side untrusted media").
 * The output is re-serialised from parsed tags, so nothing the parser did not understand passes
 * through as markup: stray `<` becomes text, DOCTYPEs, comments and processing instructions go.
 */

export const MAX_SVG_BYTES = 1024 * 1024;

/** Elements dropped with everything inside them. */
const DROPPED_ELEMENTS = new Set(["script", "foreignobject", "image"]);
/** SMIL elements, dropped when they would animate an href or an event handler. */
const ANIMATION_ELEMENTS = new Set(["set", "animate", "animatemotion", "animatetransform"]);

const NAME_PATTERN = /[A-Za-z_][\w:.-]*/y;
const ATTR_NAME_PATTERN = /[A-Za-z_:][\w:.-]*/y;
const WHITESPACE_PATTERN = /\s*/y;
const EQUALS_PATTERN = /\s*=\s*/y;
const UNQUOTED_VALUE_PATTERN = /[^\s>]+/y;
const CLOSE_TAG_PATTERN = /<\/\s*([A-Za-z_][\w:.-]*)\s*>/y;
const STYLE_END_PATTERN = /<\/\s*(?:[\w.-]+:)?style\s*>/gi;

interface Attribute {
    name: string;
    /** Entity-decoded. */
    value: string;
}

type Token =
    | { kind: "text"; text: string; end: number }
    /** Comments, processing instructions, DOCTYPE: never emitted. */
    | { kind: "skip"; end: number }
    | { kind: "cdata"; text: string; end: number }
    | { kind: "close"; name: string; end: number }
    | { kind: "open"; name: string; attrs: Attribute[]; selfClosing: boolean; end: number };

function exceedsUtf8Bytes(text: string, max: number): boolean {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i++;
            } else bytes += 3;
        } else bytes += 3;
        if (bytes > max) return true;
    }
    return false;
}

function localName(name: string): string {
    return name.slice(name.lastIndexOf(":") + 1).toLowerCase();
}

const NAMED_ENTITIES: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
};

function decodeEntities(value: string): string {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match: string, body: string) => {
        if (body.startsWith("#")) {
            const code = /^#x/i.test(body)
                ? parseInt(body.slice(2), 16)
                : parseInt(body.slice(1), 10);
            return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
        }
        return NAMED_ENTITIES[body.toLowerCase()] ?? match;
    });
}

function escapeAttribute(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

function escapeText(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/** Replaces every `url(...)` that is not a same-document `url(#…)` with `none`. */
function neutralizeUrls(text: string): string {
    const pattern = /url\(/gi;
    let out = "";
    let index = 0;
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
        const after = match.index + match[0].length;
        if (/^\s*['"]?\s*#/.test(text.slice(after))) continue;
        const close = text.indexOf(")", after);
        const end = close < 0 ? text.length : close + 1;
        out += `${text.slice(index, match.index)}none`;
        index = end;
        pattern.lastIndex = end;
    }
    return out + text.slice(index);
}

/** Null when the CSS can't be made safe (escapes can spell `url(` or `@import`). */
function sanitizeCss(css: string): string | null {
    if (css.includes("\\")) return null;
    const withoutComments = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
    const withoutImports = withoutComments.replace(/@import\b[^;]*(?:;|$)/gi, "");
    return neutralizeUrls(withoutImports);
}

/** The attribute as it may be emitted, or null to drop it. */
function sanitizeAttribute(attr: Attribute): Attribute | null {
    const name = localName(attr.name);
    if (name.startsWith("on") || name === "base") return null;
    if (name === "href") return attr.value.trim().startsWith("#") ? attr : null;
    if (name === "style") {
        const css = sanitizeCss(attr.value);
        return css === null ? null : { name: attr.name, value: css };
    }
    // Presentation attributes are CSS values too: an escaped `url(` must not survive.
    if (attr.value.includes("\\") && attr.value.includes("(")) return null;
    return { name: attr.name, value: neutralizeUrls(attr.value) };
}

function matchAt(pattern: RegExp, src: string, at: number): string | null {
    pattern.lastIndex = at;
    const match = pattern.exec(src);
    return match === null ? null : match[0];
}

/** Skips a `<!...>` declaration, including a DOCTYPE's bracketed internal subset. */
function declarationEnd(src: string, from: number): number {
    let bracket = 0;
    let quote: string | null = null;
    for (let i = from; i < src.length; i++) {
        const char = src[i];
        if (quote !== null) {
            if (char === quote) quote = null;
        } else if (char === '"' || char === "'") quote = char;
        else if (char === "[") bracket++;
        else if (char === "]") bracket = Math.max(0, bracket - 1);
        else if (char === ">" && bracket === 0) return i + 1;
    }
    return src.length;
}

function readOpenTag(src: string, lt: number): Token | null {
    const name = matchAt(NAME_PATTERN, src, lt + 1);
    if (name === null) return null;
    let i = lt + 1 + name.length;
    const attrs: Attribute[] = [];
    while (i < src.length) {
        i += matchAt(WHITESPACE_PATTERN, src, i)?.length ?? 0;
        if (src.startsWith("/>", i)) {
            return { kind: "open", name, attrs, selfClosing: true, end: i + 2 };
        }
        if (src[i] === ">") return { kind: "open", name, attrs, selfClosing: false, end: i + 1 };
        const attrName = matchAt(ATTR_NAME_PATTERN, src, i);
        if (attrName === null) {
            // Not an XML name (a stray quote, `=`, `/` or `<`): step over it.
            i++;
            continue;
        }
        i += attrName.length;
        const equals = matchAt(EQUALS_PATTERN, src, i);
        if (equals === null) {
            attrs.push({ name: attrName, value: "" });
            continue;
        }
        i += equals.length;
        const quote = src[i];
        let raw: string;
        if (quote === '"' || quote === "'") {
            const close = src.indexOf(quote, i + 1);
            const end = close < 0 ? src.length : close;
            raw = src.slice(i + 1, end);
            i = end + 1;
        } else {
            raw = matchAt(UNQUOTED_VALUE_PATTERN, src, i) ?? "";
            i += raw.length;
            if (raw.endsWith("/") && src[i] === ">") {
                raw = raw.slice(0, -1);
                i--;
            }
        }
        attrs.push({ name: attrName, value: decodeEntities(raw) });
    }
    return { kind: "open", name, attrs, selfClosing: false, end: src.length };
}

function readToken(src: string, at: number): Token {
    const lt = src.indexOf("<", at);
    if (lt !== at) {
        const end = lt < 0 ? src.length : lt;
        return { kind: "text", text: src.slice(at, end), end };
    }
    if (src.startsWith("<!--", at)) {
        const close = src.indexOf("-->", at + 4);
        return { kind: "skip", end: close < 0 ? src.length : close + 3 };
    }
    if (src.startsWith("<![CDATA[", at)) {
        const close = src.indexOf("]]>", at + 9);
        const end = close < 0 ? src.length : close;
        return { kind: "cdata", text: src.slice(at + 9, end), end: close < 0 ? end : end + 3 };
    }
    if (src.startsWith("<?", at)) {
        const close = src.indexOf("?>", at + 2);
        return { kind: "skip", end: close < 0 ? src.length : close + 2 };
    }
    if (src.startsWith("<!", at)) return { kind: "skip", end: declarationEnd(src, at + 2) };
    if (src.startsWith("</", at)) {
        CLOSE_TAG_PATTERN.lastIndex = at;
        const match = CLOSE_TAG_PATTERN.exec(src);
        if (match !== null) {
            return { kind: "close", name: match[1] ?? "", end: at + match[0].length };
        }
    } else {
        const open = readOpenTag(src, at);
        if (open !== null) return open;
    }
    // Not markup: a literal `<`.
    return { kind: "text", text: "<", end: at + 1 };
}

/** The index after the element opened just before `from` closes (nesting of the same name counted). */
function skipElement(src: string, from: number, name: string): number {
    const wanted = localName(name);
    let depth = 1;
    let i = from;
    while (i < src.length) {
        const token = readToken(src, i);
        i = token.end;
        if (token.kind === "open" && !token.selfClosing && localName(token.name) === wanted) {
            depth++;
        } else if (token.kind === "close" && localName(token.name) === wanted) {
            depth--;
            if (depth === 0) return i;
        }
    }
    return src.length;
}

function isDroppedElement(name: string, attrs: Attribute[]): boolean {
    if (DROPPED_ELEMENTS.has(name)) return true;
    if (!ANIMATION_ELEMENTS.has(name)) return false;
    const target = attrs.find((attr) => localName(attr.name) === "attributename");
    if (target === undefined) return false;
    const animated = localName(target.value.trim());
    return animated === "href" || animated.startsWith("on");
}

/**
 * The SVG with everything that could fetch or run removed, or null when it is over 1 MiB of
 * UTF-8 or its root element is not `<svg>`. Drops `script`, `foreignObject` and `image` elements
 * with their content, `href`/`xlink:href` not starting with `#`, `on*` attributes, external
 * `url(...)` (in attributes and `<style>`), `@import`, and CSS written with escapes.
 */
export function sanitizeSvg(xml: string): string | null {
    if (exceedsUtf8Bytes(xml, MAX_SVG_BYTES)) return null;
    let out = "";
    let rootSeen = false;
    /** Qualified names of the elements open at this point, outermost first. */
    const open: string[] = [];
    let i = 0;
    while (i < xml.length) {
        const token = readToken(xml, i);
        i = token.end;
        switch (token.kind) {
            case "skip":
                break;
            case "text":
                // Whitespace or junk before the root is not part of the document.
                if (rootSeen) out += token.text === "<" ? "&lt;" : token.text;
                break;
            case "cdata":
                if (rootSeen) out += escapeText(token.text);
                break;
            case "close":
                // Only the innermost open element closes; stray close tags are dropped.
                if (open.at(-1) === token.name) {
                    open.pop();
                    out += `</${token.name}>`;
                    if (open.length === 0) return out;
                }
                break;
            case "open": {
                const name = localName(token.name);
                if (!rootSeen) {
                    if (name !== "svg") return null;
                    rootSeen = true;
                }
                if (isDroppedElement(name, token.attrs)) {
                    if (!token.selfClosing) i = skipElement(xml, i, token.name);
                    break;
                }
                const attrs = token.attrs
                    .map(sanitizeAttribute)
                    .filter((attr): attr is Attribute => attr !== null)
                    .map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`)
                    .join("");
                out += `<${token.name}${attrs}${token.selfClosing ? "/>" : ">"}`;
                if (token.selfClosing) {
                    if (open.length === 0) return out;
                } else if (name === "style") {
                    STYLE_END_PATTERN.lastIndex = i;
                    const end = STYLE_END_PATTERN.exec(xml);
                    const textEnd = end === null ? xml.length : end.index;
                    const css = decodeEntities(
                        xml.slice(i, textEnd).replace(/<!\[CDATA\[|\]\]>/g, ""),
                    );
                    out += `${escapeText(sanitizeCss(css) ?? "")}</${token.name}>`;
                    i = end === null ? xml.length : textEnd + end[0].length;
                    if (open.length === 0) return out;
                } else open.push(token.name);
                break;
            }
        }
    }
    if (!rootSeen) return null;
    // A truncated document: close what is still open.
    return out + open.reduceRight((tail, name) => `${tail}</${name}>`, "");
}

const DEFAULT_SVG_SIZE = { width: 300, height: 150 };

function svgLength(tag: string, name: string): number | null {
    const match = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)\\s*(px)?\\s*["']`, "i").exec(
        tag,
    );
    const value = match ? Number(match[1]) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The size a (sanitised) SVG draws at, and its text with a `viewBox` added when it has none, so
 * drawing it into a frame scales the picture instead of clipping it. Sizes come from `width` and
 * `height` (plain or px), else the `viewBox`, else 300×150 (the browser default). Null without
 * an `<svg>` root.
 */
export function svgViewport(xml: string): { xml: string; width: number; height: number } | null {
    const root = /<svg\b[^>]*>/i.exec(xml);
    if (!root) return null;
    const tag = root[0];
    const viewBox =
        /\sviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(
            tag,
        );
    const boxWidth = viewBox ? Number(viewBox[1]) : null;
    const boxHeight = viewBox ? Number(viewBox[2]) : null;
    const width = svgLength(tag, "width") ?? (boxWidth || null);
    const height = svgLength(tag, "height") ?? (boxHeight || null);
    const size = width !== null && height !== null ? { width, height } : { ...DEFAULT_SVG_SIZE };
    if (/\sviewBox\s*=/i.test(tag)) return { xml, ...size };
    const withBox = tag.replace(/^<svg\b/i, `<svg viewBox="0 0 ${size.width} ${size.height}"`);
    // Sliced, not `replace`: the tag's text may hold `$` patterns.
    const start = root.index;
    return { xml: xml.slice(0, start) + withBox + xml.slice(start + tag.length), ...size };
}
