import type { SdkFileSearchMatch } from "../types/sdk";

const SEARCH_EXTENSIONLESS_GROUP_HEADER_RE = /^([A-Za-z0-9._-]+):$/;
const SEARCH_GROUP_LINE_RE = /^Line (\d+):(.*)$/;
const SEARCH_FOUND_HEADER_RE = /^Found \d+ matches?$/;
const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:/;

/**
 * Matches a grouped search file header (`path:`) in linear time without overlapping quantifiers.
 * Supports Windows drive prefixes like `C:\foo\bar.ts:` while rejecting extra colons.
 */
function matchSearchGroupHeader(line: string): string | null {
    if (!line.endsWith(":") || line.length < 2 || line.includes("\r") || line.includes("\n")) {
        return null;
    }
    const candidate = line.slice(0, -1);
    const bodyStart = WINDOWS_DRIVE_PREFIX_RE.test(candidate) ? 2 : 0;
    if (candidate.indexOf(":", bodyStart) !== -1) return null;
    const body = candidate.slice(bodyStart);
    const slashIdx = Math.max(body.lastIndexOf("/"), body.lastIndexOf("\\"));
    if (slashIdx >= 0 && slashIdx < body.length - 1) return candidate;
    if (/\.[A-Za-z0-9]+$/.test(body)) return candidate;
    return null;
}

/**
 * Matches an unnumbered `path:preview` line in linear time where `path` has no whitespace
 * and looks like a file path (contains a path separator or extension).
 */
function matchUnnumberedSearchLine(line: string): { path: string; preview: string } | null {
    const start = WINDOWS_DRIVE_PREFIX_RE.test(line) ? 2 : 0;
    const colonIdx = line.indexOf(":", start);
    if (colonIdx <= start || colonIdx >= line.length - 1) return null;
    const pathPart = line.slice(0, colonIdx);
    if (/\s/.test(pathPart)) return null;
    const body = pathPart.slice(start);
    const slashIdx = Math.max(body.lastIndexOf("/"), body.lastIndexOf("\\"));
    const dotIdx = body.lastIndexOf(".");
    const hasPathSegment = slashIdx >= 0 && slashIdx < body.length - 1;
    const hasExtension = dotIdx >= 0 && dotIdx < body.length - 1;
    if (!hasPathSegment && !hasExtension) return null;
    return { path: pathPart, preview: line.slice(colonIdx + 1) };
}

export function isSearchGroupMatchLine(line: string): boolean {
    return SEARCH_GROUP_LINE_RE.test(line.trim());
}

export interface SearchGroupTrackState {
    activeGroup?: string;
    /**
     * Extensionless header candidate (e.g. `Dockerfile:`) awaiting the next complete
     * non-empty line to confirm whether a `Line N:` row follows it.
     */
    pendingGroup?: string;
    /** Pending incomplete line prefix when the previous delta did not end with `\n`. */
    partialLine: string;
    /** True when `partialLine` exceeded 4 KiB and was truncated to its leading prefix. */
    partialLineOversized: boolean;
}

/**
 * Advances the active grouped-grep file header state across a raw streamed search output chunk
 * without allocating a full line array, carrying partial lines and pending extensionless headers
 * across 4 KiB checkpoint boundaries so log compaction preserves the active file header even when
 * lines split across chunks.
 */
export function advanceSearchGroupState(
    prevState: SearchGroupTrackState | undefined,
    text: string,
): SearchGroupTrackState {
    let activeGroup = prevState?.activeGroup;
    let pendingGroup = prevState?.pendingGroup;
    let partialLine = prevState?.partialLine ?? "";
    let partialLineOversized = prevState?.partialLineOversized ?? false;
    let cursor = 0;
    const len = text.length;

    const processCompleteLine = (rawLine: string, oversized: boolean): void => {
        const line = rawLine.trim();
        if (line.length === 0 || line === "--") return;
        if (pendingGroup !== undefined) {
            if (SEARCH_GROUP_LINE_RE.test(line)) {
                activeGroup = pendingGroup;
                pendingGroup = undefined;
                return;
            }
            // The candidate extensionless header was not followed by a `Line N:` row;
            // discard it and classify this line normally.
            pendingGroup = undefined;
            activeGroup = undefined;
        }
        if (activeGroup !== undefined && SEARCH_GROUP_LINE_RE.test(line)) {
            return;
        }
        if (oversized) {
            activeGroup = undefined;
            return;
        }
        const headerPath = matchSearchGroupHeader(line);
        if (headerPath !== null) {
            activeGroup = headerPath.trim();
            return;
        }
        const extlessMatch = SEARCH_EXTENSIONLESS_GROUP_HEADER_RE.exec(line);
        if (extlessMatch) {
            // Defer deciding whether this extensionless `Name:` line is a group header until
            // the next complete non-empty line arrives (possibly in a later chunk).
            activeGroup = undefined;
            pendingGroup = extlessMatch[1].trim();
            return;
        }
        activeGroup = undefined;
    };

    while (cursor < len) {
        const nl = text.indexOf("\n", cursor);
        if (nl === -1) {
            const tail = text.slice(cursor);
            if (!partialLineOversized) {
                if (partialLine.length + tail.length <= 4096) {
                    partialLine += tail;
                } else {
                    partialLine = (partialLine + tail).slice(0, 64);
                    partialLineOversized = true;
                }
            }
            break;
        }
        const segment = text.slice(cursor, nl);
        cursor = nl + 1;
        if (partialLine.length > 0 || partialLineOversized) {
            const fullLine = partialLineOversized ? partialLine : partialLine + segment;
            const wasOversized = partialLineOversized;
            partialLine = "";
            partialLineOversized = false;
            processCompleteLine(fullLine, wasOversized);
        } else {
            processCompleteLine(segment, false);
        }
    }

    return {
        ...(activeGroup !== undefined ? { activeGroup } : {}),
        ...(pendingGroup !== undefined ? { pendingGroup } : {}),
        partialLine,
        partialLineOversized,
    };
}

/**
 * Parses structured SDK search output (OpenCode grouped grep, `path:line:preview`, `path:preview`,
 * and plain file-path listings) into canonical `SdkFileSearchMatch` entries. When `maxMatches` is
 * set, retains at most `maxMatches` preview entries while still counting exact `totalMatches`.
 */
export function parseStructuredSearchOutputText(
    rawOutput: string | undefined,
    maxMatches?: number,
): {
    matches?: SdkFileSearchMatch[];
    totalMatches?: number;
    unparsedOutput?: string;
} {
    const rawText = rawOutput?.trim();
    if (!rawText) return {};

    const lines = rawText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && line !== "--");
    if (lines.length === 0) return {};

    const matches: SdkFileSearchMatch[] = [];
    let totalMatches = 0;
    let hasUnparsedLine = false;
    let currentGroupPath: string | undefined;
    let currentGroupMatched = false;
    let lastMatchPath: string | undefined;

    const pushMatch = (entry: SdkFileSearchMatch): void => {
        totalMatches += 1;
        lastMatchPath = entry.path;
        if (maxMatches === undefined || matches.length < maxMatches) {
            matches.push(entry);
        }
    };

    const closePendingGroup = (): void => {
        if (currentGroupPath !== undefined && !currentGroupMatched) {
            hasUnparsedLine = true;
        }
        currentGroupPath = undefined;
        currentGroupMatched = false;
    };

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
        const line = lines[lineIdx];
        // 0. OpenCode grouped grep format: optional `Found N matches` header, followed by
        // `path:` headers and indented `Line N: preview` entries. If a checkpoint prefix was
        // reconstructed from earlier matches without repeating the `path:` header, inherit the
        // preceding match path for continuation `Line N:` entries.
        const activeGroupPath = currentGroupPath ?? lastMatchPath;
        if (activeGroupPath !== undefined) {
            const groupedLineMatch = SEARCH_GROUP_LINE_RE.exec(line);
            if (groupedLineMatch) {
                const preview = groupedLineMatch[2].trim();
                pushMatch({
                    path: activeGroupPath,
                    line: Number(groupedLineMatch[1]),
                    ...(preview.length > 0 ? { preview } : {}),
                });
                if (currentGroupPath !== undefined) {
                    currentGroupMatched = true;
                }
                continue;
            }
        }
        const groupHeaderPath =
            matchSearchGroupHeader(line) ??
            (lineIdx + 1 < lines.length && SEARCH_GROUP_LINE_RE.test(lines[lineIdx + 1])
                ? (SEARCH_EXTENSIONLESS_GROUP_HEADER_RE.exec(line)?.[1] ?? null)
                : null);
        if (groupHeaderPath !== null) {
            closePendingGroup();
            currentGroupPath = groupHeaderPath.trim();
            currentGroupMatched = false;
            continue;
        }
        if (SEARCH_FOUND_HEADER_RE.test(line)) {
            closePendingGroup();
            lastMatchPath = undefined;
            continue;
        }

        closePendingGroup();

        // 1. `path:line:preview` (preserving Windows drive prefixes like `C:\...` and keeping
        // numeric prefixes in previews such as `12:34:56 Service started` verbatim).
        const lineMatch = /^((?:[A-Za-z]:)?[^:\s][^:]*):(\d+):(.*)$/.exec(line);
        if (lineMatch) {
            const preview = lineMatch[3].trim();
            pushMatch({
                path: lineMatch[1],
                line: Number(lineMatch[2]),
                ...(preview.length > 0 ? { preview } : {}),
            });
            continue;
        }
        // 2. Unnumbered `path:preview` where `path` looks like a file path.
        const unnumberedMatch = matchUnnumberedSearchLine(line);
        if (unnumberedMatch) {
            const preview = unnumberedMatch.preview.trim();
            pushMatch({
                path: unnumberedMatch.path,
                ...(preview.length > 0 ? { preview } : {}),
            });
            continue;
        }
        // 3. Plain file path (glob / files-with-matches listing), including absolute or relative
        // paths containing spaces (e.g. `/Users/alice/My Documents/notes.md`).
        const isExplicitRootedPath = /^(?:\/|\.\.?[/\\]|[A-Za-z]:[/\\])/.test(line);
        const isSpacedRelativePath =
            !line.includes(":") &&
            !/[()[\],;?!"]/.test(line) &&
            !/\. /.test(line) &&
            /\.[A-Za-z0-9_-]{1,16}$/.test(line) &&
            !/^(?:Found|No|Error|Warning|Total|Showing|Searching)\s/i.test(line);
        if (
            !line.endsWith(":") &&
            !/[\t\r\n]/.test(line) &&
            (isExplicitRootedPath ||
                isSpacedRelativePath ||
                (!/\s/.test(line) &&
                    (line.includes("/") || line.includes("\\") || /\.[A-Za-z0-9]+$/.test(line))))
        ) {
            pushMatch({ path: line });
            continue;
        }
        hasUnparsedLine = true;
        lastMatchPath = undefined;
    }

    closePendingGroup();

    if (hasUnparsedLine) {
        return {
            ...(totalMatches > 0 ? { matches, totalMatches } : {}),
            unparsedOutput: rawOutput,
        };
    }

    return {
        ...(totalMatches > 0 ? { matches, totalMatches } : {}),
    };
}
