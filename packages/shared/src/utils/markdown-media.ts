// Ported from t3code (MIT): packages/shared/src/markdownLinks.ts:342-474, fileLinks.ts
// (`parseFileUrlHref`) and path.ts at 9fee7d719e. Relative paths stay relative: the backend
// resolves them against the session cwd, so clients need no workspace root.
import { mediaKindFromPath, mediaKindFromUrl } from "./media-kind";

export type MarkdownMediaSource =
    | { kind: "direct"; uri: string }
    /** `path` is decoded; absolute, or relative to the session cwd. `fragment` keeps its `#`. */
    | { kind: "file"; path: string; fragment: string }
    | { kind: "blocked" };

const DIRECT_SOURCE_PATTERN = /^(?:https?:|data:|blob:|\/\/)/i;
const URI_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN = /^\/[A-Za-z]:[\\/]/;
const BLOCKED: MarkdownMediaSource = { kind: "blocked" };

function safeDecodeURIComponent(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

// Markdown whitespace is ASCII, so a path may end in U+00A0.
function trimAscii(value: string): string {
    let end = value.length;
    while (/[ \t\r\n]/.test(value[end - 1] ?? "")) end--;
    return value.slice(0, end).replace(/^[ \t\r\n]+/, "");
}

function normalizeDestination(value: string): string {
    const trimmed = trimAscii(value);
    return trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
}

function splitSearchAndHash(value: string): { path: string; hash: string } {
    const hashIndex = value.indexOf("#");
    const pathWithSearch = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
    const hash = hashIndex >= 0 ? value.slice(hashIndex) : "";
    const queryIndex = pathWithSearch.indexOf("?");
    return {
        path: queryIndex >= 0 ? pathWithSearch.slice(0, queryIndex) : pathWithSearch,
        hash,
    };
}

function stripSlashPrefixedWindowsDrive(path: string): string {
    return SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN.test(path) ? path.slice(1) : path;
}

function isWindowsDrivePath(value: string): boolean {
    return /^[a-zA-Z]:([/\\]|$)/.test(value);
}

/**
 * Windows treats `/` and `\` alike, so any two leading separators name a UNC or device path.
 * Touching one makes Windows sign in to that host, so rendering never resolves one.
 */
function isNetworkPath(value: string): boolean {
    return /^[\\/]{2}/.test(value);
}

// URL parsing keeps a literal `%` (`100%/`), which would stop the escapes beside it decoding.
function quoteStrayPercents(path: string): string {
    const quoted = path.replace(/%(?![0-9A-Fa-f]{2})/g, "%25");
    try {
        decodeURIComponent(quoted);
        return quoted;
    } catch {
        return path;
    }
}

/** A `file:` URL's still-encoded path and hash, or null when it does not parse or names a host. */
function parseFileUrl(href: string): { path: string; hash: string } | null {
    try {
        const parsed = new URL(href);
        if (parsed.protocol.toLowerCase() !== "file:") return null;
        const host = parsed.hostname.toLowerCase();
        if (host !== "" && host !== "localhost") return null;
        if (parsed.pathname.length === 0) return null;
        return { path: quoteStrayPercents(parsed.pathname), hash: parsed.hash };
    } catch {
        return null;
    }
}

function fileSource(path: string, fragment: string): MarkdownMediaSource {
    if (path.length === 0 || isNetworkPath(path)) return BLOCKED;
    return { kind: "file", path, fragment };
}

/**
 * Classifies a raw, undecoded markdown image or link destination once. Query and fragment are
 * split off first and only the path is percent-decoded, so `%23` and `%3F` stay literal
 * characters of the file name.
 */
export function classifyMarkdownMediaSource(src: string): MarkdownMediaSource {
    const source = normalizeDestination(src);
    if (source.length === 0 || source.startsWith("#") || source.startsWith("?")) return BLOCKED;
    if (DIRECT_SOURCE_PATTERN.test(source)) return { kind: "direct", uri: source };

    if (/^file:/i.test(source)) {
        const target = parseFileUrl(source);
        if (target === null) return BLOCKED;
        return fileSource(
            stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(target.path)),
            target.hash,
        );
    }

    const { path: rawPath, hash } = splitSearchAndHash(source);
    const path = stripSlashPrefixedWindowsDrive(safeDecodeURIComponent(rawPath));
    if (path.length === 0) return BLOCKED;
    if (path.startsWith("/") || isWindowsDrivePath(path)) {
        return fileSource(path, hash);
    }
    if (URI_SCHEME_PATTERN.test(path) || path.startsWith("~/") || path.startsWith("~\\")) {
        return BLOCKED;
    }
    return fileSource(path, hash);
}

/** True when a link points at an image, video or audio file a client can show in its viewer. */
export function isMediaLinkTarget(href: string): boolean {
    const source = classifyMarkdownMediaSource(href);
    switch (source.kind) {
        case "file":
            return mediaKindFromPath(source.path) !== null;
        case "direct":
            return mediaKindFromUrl(source.uri) !== null;
        case "blocked":
            return false;
    }
}
