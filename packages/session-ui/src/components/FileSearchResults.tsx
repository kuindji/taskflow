// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/FileSearchResults.tsx
import { useMemo } from "react";
import { parseStructuredSearchOutputText, type SdkFileSearchMatch } from "@taskflow/shared";
import { cn, formatWorkspaceRelativePath } from "../utils/cn";

const MAX_HIGHLIGHTS_PER_LINE = 20;
const MAX_HIGHLIGHTED_LINE_CHARS = 1_000;

interface SearchRange {
    start: number;
    end: number;
}

// JavaScript backtracks where ripgrep runs in linear time. Keep regex highlighting bounded.
function backtracksSafely(pattern: string): boolean {
    const unescaped = pattern.replace(/\\./g, "");
    return (
        (unescaped.match(/[*+?{]/g) ?? []).length <= 1 &&
        (unescaped.match(/\|/g) ?? []).length <= 3 &&
        !/\)[*+{]/.test(unescaped)
    );
}

function compilePattern(pattern: string, flags: string): RegExp {
    try {
        return new RegExp(pattern, `${flags}u`);
    } catch {
        return new RegExp(pattern, flags);
    }
}

function matchRanges(text: string, matcher: RegExp | undefined): readonly SearchRange[] {
    if (!matcher || text.length > MAX_HIGHLIGHTED_LINE_CHARS) return [];
    const ranges: SearchRange[] = [];
    for (const match of text.matchAll(matcher)) {
        if (match[0].length === 0 || match.index === undefined) continue;
        ranges.push({ start: match.index, end: match.index + match[0].length });
        if (ranges.length === MAX_HIGHLIGHTS_PER_LINE) break;
    }
    return ranges;
}

function patternMatcher(pattern: string | undefined, lines: readonly string[]): RegExp | undefined {
    if (!pattern?.trim() || !backtracksSafely(pattern)) return undefined;
    try {
        const caseSensitive = compilePattern(pattern, "g");
        const ignoreCase = compilePattern(pattern, "gi");
        const ignoredCase = lines.some(
            (text) =>
                matchRanges(text, caseSensitive).length === 0 &&
                matchRanges(text, ignoreCase).length > 0,
        );
        return ignoredCase ? ignoreCase : caseSensitive;
    } catch {
        return undefined;
    }
}

function splitHighlightedText(
    text: string,
    ranges: readonly SearchRange[],
): Array<{ start: number; text: string; highlighted: boolean }> {
    const parts: Array<{ start: number; text: string; highlighted: boolean }> = [];
    let cursor = 0;
    for (const range of ranges) {
        if (range.start > cursor) {
            parts.push({
                start: cursor,
                text: text.slice(cursor, range.start),
                highlighted: false,
            });
        }
        if (range.end > range.start) {
            parts.push({
                start: range.start,
                text: text.slice(range.start, range.end),
                highlighted: true,
            });
        }
        cursor = Math.max(cursor, range.end);
    }
    if (cursor < text.length) {
        parts.push({ start: cursor, text: text.slice(cursor), highlighted: false });
    }
    return parts;
}

function MatchedLine({ text, matcher }: { text: string; matcher: RegExp | undefined }) {
    const ranges = matchRanges(text, matcher);
    if (ranges.length === 0) return text;
    return splitHighlightedText(text, ranges).map((part) =>
        part.highlighted ? (
            <mark key={part.start} className="bg-warning/25 text-foreground rounded-xs px-0.5">
                {part.text}
            </mark>
        ) : (
            part.text
        ),
    );
}

interface GroupedMatches {
    path: string;
    results: SdkFileSearchMatch[];
}

function groupMatchesByPath(results: readonly SdkFileSearchMatch[]): GroupedMatches[] {
    const byPath = new Map<string, SdkFileSearchMatch[]>();
    for (const result of results) {
        const list = byPath.get(result.path);
        if (list) {
            list.push(result);
        } else {
            byPath.set(result.path, [result]);
        }
    }
    return Array.from(byPath, ([path, groupResults]) => ({ path, results: groupResults }));
}

export interface FileSearchResultsProps {
    pattern?: string;
    matches?: readonly SdkFileSearchMatch[];
    totalMatches?: number;
    outputTruncated?: boolean;
    fullOutput?: string;
    streamedOutput?: string;
    running?: boolean;
    loadingDetail?: boolean;
    workspaceRoot?: string;
    onOpenFile?: (path: string, line?: number) => void;
    onLoadFullOutput?: () => void;
    className?: string;
}

export function FileSearchResults({
    pattern,
    matches,
    totalMatches,
    outputTruncated = false,
    fullOutput,
    streamedOutput,
    running = false,
    loadingDetail = false,
    workspaceRoot,
    onOpenFile,
    onLoadFullOutput,
    className,
}: FileSearchResultsProps) {
    const rawDetailText =
        fullOutput !== undefined
            ? fullOutput
            : streamedOutput !== undefined && (matches?.length ?? 0) === 0
              ? streamedOutput
              : undefined;
    const isFullOutputLoaded = fullOutput !== undefined;

    const parsedFullOutput = useMemo(() => {
        if (rawDetailText === undefined) return null;
        return parseStructuredSearchOutputText(rawDetailText);
    }, [rawDetailText]);

    const rawUnparsedOutput =
        parsedFullOutput?.unparsedOutput !== undefined ? parsedFullOutput.unparsedOutput : null;

    const effectiveMatches = useMemo(() => {
        if (parsedFullOutput !== null) {
            return parsedFullOutput.matches ?? [];
        }
        return matches ?? [];
    }, [parsedFullOutput, matches]);

    const groups = useMemo(() => groupMatchesByPath(effectiveMatches), [effectiveMatches]);
    const matcher = useMemo(
        () =>
            patternMatcher(
                pattern,
                effectiveMatches.flatMap((result) =>
                    result.line === undefined ? [] : [result.preview?.trim() ?? ""],
                ),
            ),
        [pattern, effectiveMatches],
    );

    const hasTruncatedMatches =
        fullOutput === undefined &&
        (outputTruncated || (totalMatches !== undefined && totalMatches > effectiveMatches.length));

    if (rawUnparsedOutput !== null) {
        return (
            <div
                className={cn(
                    "border-border/60 bg-card/80 overflow-hidden rounded-md border font-mono text-xs",
                    className,
                )}>
                <pre className="text-foreground/85 m-0 max-h-80 overflow-auto px-2.5 py-2 break-words whitespace-pre-wrap select-text">
                    {rawUnparsedOutput}
                </pre>
            </div>
        );
    }

    if (effectiveMatches.length === 0 && !hasTruncatedMatches) {
        return (
            <div className="text-muted-foreground px-2.5 py-1.5 text-xs italic">
                {running ? "Searching…" : "No matches."}
            </div>
        );
    }

    const filesOnly =
        effectiveMatches.length > 0 &&
        effectiveMatches.every((result) => result.line === undefined && !result.preview?.trim());

    return (
        <div
            className={cn(
                "border-border/60 bg-card/80 overflow-hidden rounded-md border font-mono text-xs",
                className,
            )}>
            {effectiveMatches.length === 0 ? null : filesOnly ? (
                <ul className="m-0 max-h-80 list-none space-y-1 overflow-y-auto px-2.5 py-2">
                    {groups.map(({ path }) => {
                        const displayPath = formatWorkspaceRelativePath(path, workspaceRoot);
                        return (
                            <li key={path} className="break-words">
                                {onOpenFile ? (
                                    <button
                                        type="button"
                                        onClick={() => onOpenFile(path)}
                                        className="text-accent text-left hover:underline">
                                        {displayPath}
                                    </button>
                                ) : (
                                    <span className="text-foreground/90">{displayPath}</span>
                                )}
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <div className="divide-border/60 max-h-80 divide-y overflow-y-auto">
                    {groups.map((group) => {
                        const lines = group.results.filter((result) => result.line !== undefined);
                        const notes = group.results.flatMap((result) =>
                            result.line === undefined && result.preview?.trim()
                                ? [result.preview.trimEnd()]
                                : [],
                        );
                        const displayPath = formatWorkspaceRelativePath(group.path, workspaceRoot);
                        return (
                            <section key={group.path} className="min-w-0 px-2.5 py-1.5">
                                <div className="flex min-w-0 items-baseline justify-between gap-2">
                                    {onOpenFile ? (
                                        <button
                                            type="button"
                                            onClick={() => onOpenFile(group.path, lines[0]?.line)}
                                            className="text-accent min-w-0 truncate text-left font-medium hover:underline">
                                            {displayPath}
                                        </button>
                                    ) : (
                                        <span className="text-foreground/90 min-w-0 truncate font-medium">
                                            {displayPath}
                                        </span>
                                    )}
                                    {lines.length > 1 ? (
                                        <span className="text-muted-foreground shrink-0 tabular-nums">
                                            {lines.length} matches
                                        </span>
                                    ) : null}
                                </div>
                                {lines.length > 0 ? (
                                    <div className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5">
                                        {lines.map((result, idx) => (
                                            <div
                                                key={`${result.line}:${result.column ?? idx}`}
                                                className="contents">
                                                {onOpenFile ? (
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            onOpenFile(group.path, result.line)
                                                        }
                                                        className="text-muted-foreground hover:text-accent text-right tabular-nums">
                                                        {result.line}
                                                    </button>
                                                ) : (
                                                    <span className="text-muted-foreground text-right tabular-nums">
                                                        {result.line}
                                                    </span>
                                                )}
                                                <span
                                                    className={cn(
                                                        "text-muted-foreground break-words whitespace-pre-wrap",
                                                        !isFullOutputLoaded && "line-clamp-3",
                                                    )}>
                                                    <MatchedLine
                                                        text={result.preview?.trim() ?? ""}
                                                        matcher={matcher}
                                                    />
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                                {notes.length > 0 ? (
                                    <pre className="text-muted-foreground m-0 mt-1 break-words whitespace-pre-wrap">
                                        {notes.join("\n")}
                                    </pre>
                                ) : null}
                            </section>
                        );
                    })}
                </div>
            )}
            {hasTruncatedMatches ? (
                <div
                    className={cn(
                        "bg-secondary/30 flex items-center justify-between gap-2 px-2.5 py-1.5 font-sans text-xs",
                        effectiveMatches.length > 0 && "border-border/60 border-t",
                    )}>
                    <span className="text-muted-foreground italic">
                        {totalMatches !== undefined && totalMatches > effectiveMatches.length
                            ? `Showing ${effectiveMatches.length} of ${totalMatches} matches`
                            : "Search output truncated"}
                    </span>
                    {onLoadFullOutput ? (
                        <button
                            type="button"
                            disabled={loadingDetail}
                            onClick={onLoadFullOutput}
                            className="text-accent hover:text-accent/80 font-medium disabled:opacity-50">
                            {loadingDetail ? "Loading…" : "Load full output"}
                        </button>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
