// Ported from t3code (MIT): apps/server/src/htmlRender/HtmlRender.ts at 6e8a3394 (local page preparation).
import { HTML_RENDER_MAX_IMAGE_BYTES } from "@taskflow/shared";
import { readLocalFile } from "./local-file";
import { HtmlRenderError } from "./errors";
import { decodeHtmlAttribute } from "./html-attribute";
const safeDecodeURIComponent = (value: string): string => {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
};
const isNetworkPath = (value: string): boolean => /^[\\/]{2}/.test(value);
const IMAGE_MIME_TYPES: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    avif: "image/avif",
    svg: "image/svg+xml",
    bmp: "image/bmp",
    ico: "image/x-icon",
};
const IMAGE_EXTENSIONS = Object.keys(IMAGE_MIME_TYPES).join("|");
const ABSOLUTE_PATH = String.raw`(?:file:\/\/(?=\/(?![\\/]))|file:\/\/\/(?=[a-z]:[\\/]))?(?:/(?![\\/])|[a-z]:[\\/])`;
const LOCAL_IMAGE_PATTERN = new RegExp(
    String.raw`(["'\x60])(${ABSOLUTE_PATH}(?:(?!\1)[^\r\n]){0,2048}?\.(?:${IMAGE_EXTENSIONS}))(?:(?<=\.svg)#(?:(?!\1)[^\r\n]){0,2048})?\1` +
        String.raw`|url\(\s*(${ABSOLUTE_PATH}[^\r\n"'\x60()]{0,2048}?\.(?:${IMAGE_EXTENSIONS}))(?:(?<=\.svg)#[^\s"'\x60()]{0,2048})?\s*\)`,
    "gid",
);
const HTML_TAG_END = String.raw`(?:[^"'<>]|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)`;
const HTML_COMMENT_CONTEXT = new RegExp(
    String.raw`<!--(?:-?>|[\s\S]*?(?:--!?>|$))|(<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)(?=[\s/>])${HTML_TAG_END})[\s\S]*?(?:</\2(?=[\s/>])${HTML_TAG_END}|$)|<plaintext(?=[\s/>])[\s\S]*$|<[a-z!/]${HTML_TAG_END}`,
    "gi",
);
const isStartTag = (source: string) => /^<(?!plaintext(?=[\s/>]))[a-z]/i.test(source);
// HTML attribute delimiters are ASCII whitespace; Unicode spaces belong to names/values.
const HTML_TAG_ATTR =
    /([^\t\n\f\r "'<>/=]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*("[^"]*(?:"|$)|'[^']*(?:'|$)|[^\t\n\f\r >]*))?/dg;
const PLAIN_TEXT_ATTR = /^(?:title|alt|placeholder|aria-label|aria-description)$/i;
const blank = (source: string) => source.replace(/[^\r\n]+/g, (run) => " ".repeat(run.length));
const blankPlainTextAttrs = (tag: string) =>
    tag.replace(HTML_TAG_ATTR, (attr, name: string, value: string | undefined) =>
        value && PLAIN_TEXT_ATTR.test(name) ? attr.slice(0, -value.length) + blank(value) : attr,
    );

// Map decoded UTF-16 boundaries to raw markup so entities remain intact outside URLs.
const decodedAttribute = (raw: string) => {
    const offsets: number[] = [];
    let cursor = 0;
    const value = decodeHtmlAttribute(raw, true, (start, end, decoded) => {
        while (cursor < start) offsets.push(cursor++);
        for (let i = 0; i < decoded.length; i++) offsets.push(start);
        cursor = end;
    });
    while (cursor < raw.length) offsets.push(cursor++);
    offsets.push(raw.length);
    return { value, offsets };
};

// Attribute spans include unquoted src and each srcset URL, without its descriptor.
const imageAttributeReferences = (html: string) => {
    const references: { start: number; end: number; path: string }[] = [];
    for (const context of html.matchAll(HTML_COMMENT_CONTEXT)) {
        const tag = context[1] ?? context[0];
        if (!isStartTag(tag)) continue;
        for (const attr of tag.matchAll(HTML_TAG_ATTR)) {
            if (!/^(?:src|srcset)$/i.test(attr[1] ?? "")) continue;
            const span = attr.indices?.[2];
            if (!span) continue;
            const raw = attr[2] ?? "";
            const quoted = raw.startsWith('"') || raw.startsWith("'");
            const { value, offsets } = decodedAttribute(quoted ? raw.slice(1, -1) : raw);
            const base = context.index + span[0] + (quoted ? 1 : 0);
            const add = (start: number, end: number) => {
                const fragment = value.slice(start, end).match(/\.svg(#.*)$/i);
                if (fragment?.[1]) end -= fragment[1].length;
                const path = value.slice(start, end);
                if (!new RegExp(`\\.(?:${IMAGE_EXTENSIONS})$`, "i").test(path)) return;
                if (/^(?:\/(?![\\/])|[a-z]:[\\/]|file:\/\/\/)/i.test(path) && !isNetworkPath(path))
                    references.push({
                        start: base + (offsets[start] ?? 0),
                        end: base + (offsets[end] ?? 0),
                        path,
                    });
            };
            if (attr[1]?.toLowerCase() === "src") {
                add(0, value.length);
                continue;
            }
            let cursor = 0;
            while (cursor < value.length) {
                while (/[\t\n\f\r ,]/.test(value.charAt(cursor)) && cursor < value.length) cursor++;
                const start = cursor;
                while (cursor < value.length && !/[\t\n\f\r ]/.test(value.charAt(cursor))) cursor++;
                let end = cursor;
                while (end > start && value[end - 1] === ",") end--;
                if (end > start) add(start, end);
                if (end < cursor) continue;
                // Skip width/density descriptors to the next candidate.
                while (cursor < value.length && value[cursor] !== ",") cursor++;
            }
        }
    }
    return references;
};

// A path in text content or a text attribute like `title` is visible text, never an image reference.
const findLocalImages = (html: string) => {
    const contexts = html.matchAll(HTML_COMMENT_CONTEXT);
    let context = contexts.next().value;
    const matched = Array.from(
        // Blank comments and text attribute values without shifting offsets; keep everything else.
        html
            .replace(HTML_COMMENT_CONTEXT, (source, openTag: string | undefined) =>
                source.startsWith("<!--")
                    ? blank(source)
                    : openTag
                      ? blankPlainTextAttrs(openTag) + source.slice(openTag.length)
                      : isStartTag(source)
                        ? blankPlainTextAttrs(source)
                        : source,
            )
            .matchAll(LOCAL_IMAGE_PATTERN),
    ).flatMap((match) => {
        const span = match.indices?.[2] ?? match.indices?.[3];
        if (!span) return [];
        const [start, end] = span;
        const rawPath = html.slice(start, end);
        while (context && context.index + context[0].length <= start)
            context = contexts.next().value;
        if (!context || start < context.index) return [];
        const [source, , rawText] = context;
        const path =
            !rawText && isStartTag(source) && end <= context.index + source.length
                ? decodeHtmlAttribute(rawPath, true)
                : rawPath;
        return path !== rawPath && isNetworkPath(path) ? [] : [{ start, end, path }];
    });
    const attributes = imageAttributeReferences(html);
    // Attribute-aware matches replace overlapping generic quoted-path matches.
    return [
        ...matched.filter(
            (ref) => !attributes.some((attr) => ref.start < attr.end && attr.start < ref.end),
        ),
        ...attributes,
    ].sort((a, b) => a.start - b.start);
};

// Inside a JS string literal a Windows path's backslashes are escaped.
const filePathFor = (reference: string) => {
    const local = /^file:\/\/\/[a-z]:[\\/]/i.test(reference)
        ? reference.slice("file:///".length)
        : /^file:\/\/\/(?![\\/])/i.test(reference)
          ? reference.slice("file://".length)
          : reference;
    return /^[a-z]:/i.test(local) ? local.replaceAll("\\\\", "\\") : local;
};

// Try the literal path first so raw filesystem strings keep working, then percent-decode URL paths.
const filePathCandidatesFor = (reference: string) => {
    const literal = filePathFor(reference);
    if (/^file:/i.test(literal)) return [];
    const decoded = safeDecodeURIComponent(literal);
    return [literal, ...(decoded !== literal ? [decoded] : [])].filter(
        (candidate) => !candidate.includes("\0") && !isNetworkPath(candidate),
    );
};

const dataUriPrefix = (path: string) =>
    `data:${IMAGE_MIME_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream"};base64,`;

const latin1 = (bytes: Uint8Array, start: number, end: number) =>
    String.fromCharCode(...bytes.subarray(start, end));

// Validate bytes, not filenames, so renamed files or symlinks cannot inline secrets.
const isImageBytes = (bytes: Uint8Array) => {
    const head = latin1(bytes, 0, 12);
    if (
        head.startsWith("\x89PNG") ||
        head.startsWith("\xff\xd8\xff") ||
        head.startsWith("GIF8") ||
        head.startsWith("\0\0\x01\0") ||
        (head.startsWith("BM") && head.slice(6, 10) === "\0\0\0\0") ||
        (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") ||
        /^ftyp(?:avif|avis|mif1)$/.test(head.slice(4, 12))
    ) {
        return true;
    }
    return hasSvgRoot(new TextDecoder().decode(bytes.subarray(0, 4096)));
};

const after = (text: string, token: string, from: number) => {
    const at = text.indexOf(token, from);
    return at === -1 ? -1 : at + token.length;
};

const hasSvgRoot = (text: string) => {
    let at = 0;
    while (at !== -1) {
        while (/\s/.test(text.charAt(at))) at += 1;
        if (text.startsWith("<?", at)) at = after(text, "?>", at + 2);
        else if (text.startsWith("<!--", at)) at = after(text, "-->", at + 4);
        else if (text.slice(at, at + 9).toLowerCase() === "<!doctype")
            at = afterDoctype(text, at + 9);
        // XML names are case-sensitive, and only these characters can end one here.
        else return /^<svg[ \t\r\n/>]/.test(text.slice(at, at + 5));
    }
    return false;
};

const afterDoctype = (text: string, from: number) => {
    let inSubset = false;
    let at = from;
    while (at !== -1 && at < text.length) {
        const char = text[at];
        if (char === '"' || char === "'") at = after(text, char, at + 1);
        else if (inSubset && text.startsWith("<!--", at)) at = after(text, "-->", at + 4);
        else if (inSubset && text.startsWith("<?", at)) at = after(text, "?>", at + 2);
        else if (char === ">" && !inSubset) return at + 1;
        else {
            if (char === "[") inSubset = true;
            else if (char === "]") inSubset = false;
            at += 1;
        }
    }
    return -1;
};

export async function inlineLocalImages(
    html: string,
    opts: { forbiddenRoots: readonly string[]; pageBytesBudget: number },
): Promise<{ html: string; missing: string[] }> {
    const references = findLocalImages(html);
    const dataUris = new Map<string, string>();
    let size = Buffer.byteLength(html);
    if (size > opts.pageBytesBudget)
        throw new HtmlRenderError("too_large", "Prepared page exceeds byte budget");
    for (const path of new Set(references.map((ref) => ref.path))) {
        for (const candidate of filePathCandidatesFor(path)) {
            const file = await readLocalFile(candidate, {
                forbiddenRoots: opts.forbiddenRoots,
                maxBytes: HTML_RENDER_MAX_IMAGE_BYTES,
            });
            if (!file.ok) {
                if (file.reason === "too_large")
                    throw new HtmlRenderError("too_large", "Local image exceeds 10 MiB");
                continue;
            }
            if (isImageBytes(file.bytes)) {
                const uri = dataUriPrefix(path) + Buffer.from(file.bytes).toString("base64");
                for (const ref of references)
                    if (ref.path === path)
                        size +=
                            Buffer.byteLength(uri) -
                            Buffer.byteLength(html.slice(ref.start, ref.end));
                if (size > opts.pageBytesBudget)
                    throw new HtmlRenderError("too_large", "Prepared page exceeds byte budget");
                dataUris.set(path, uri);
            }
            break;
        }
    }
    const parts: string[] = [];
    let cursor = 0;
    for (const ref of references) {
        const uri = dataUris.get(ref.path);
        if (!uri) continue;
        parts.push(html.slice(cursor, ref.start), uri);
        cursor = ref.end;
    }
    parts.push(html.slice(cursor));
    return {
        html: parts.join(""),
        missing: [...new Set(references.map((ref) => ref.path))].filter(
            (path) => !dataUris.has(path),
        ),
    };
}
