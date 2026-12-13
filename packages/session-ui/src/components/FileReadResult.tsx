// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/FileReadResult.tsx
import { memo, useMemo } from "react";
import { cn, formatWorkspaceRelativePath } from "../utils/cn";

export interface FileReadResultProps {
    path: string;
    workspaceRoot?: string;
    startLine?: number;
    endLine?: number;
    content?: string;
    contentTruncated?: boolean;
    loadingDetail?: boolean;
    onOpenFile?: (path: string, line?: number) => void;
    onLoadFullContent?: () => void;
    className?: string;
}

export const FileReadResult = memo(function FileReadResult({
    path,
    workspaceRoot,
    startLine,
    endLine,
    content,
    contentTruncated = false,
    loadingDetail = false,
    onOpenFile,
    onLoadFullContent,
    className,
}: FileReadResultProps) {
    const displayPath = formatWorkspaceRelativePath(path, workspaceRoot);
    const lines = useMemo(() => (content ? content.split(/\r\n?|\n/) : []), [content]);
    const effectiveStart = startLine ?? (lines.length > 0 ? 1 : null);
    const effectiveEnd =
        endLine ??
        (effectiveStart !== null && lines.length > 0 ? effectiveStart + lines.length - 1 : null);
    const isSingleLine = effectiveStart !== null && effectiveStart === effectiveEnd;

    return (
        <section
            className={cn(
                "border-border/60 bg-card/80 overflow-hidden rounded-md border font-mono text-xs",
                className,
            )}>
            <div className="border-border/60 flex min-w-0 items-baseline justify-between gap-2 border-b px-2.5 py-1.5">
                {onOpenFile ? (
                    <button
                        type="button"
                        onClick={() => onOpenFile(path, startLine)}
                        title={path}
                        className="text-accent min-w-0 truncate text-left font-medium hover:underline">
                        {displayPath}
                    </button>
                ) : (
                    <span title={path} className="text-foreground/90 min-w-0 truncate font-medium">
                        {displayPath}
                    </span>
                )}
                {effectiveStart !== null && effectiveEnd !== null ? (
                    <span className="text-muted-foreground shrink-0 tabular-nums">
                        <span aria-hidden="true">
                            {isSingleLine
                                ? `L${effectiveStart}`
                                : `L${effectiveStart}-${effectiveEnd}`}
                        </span>
                        <span className="sr-only">
                            {isSingleLine
                                ? `Line ${effectiveStart}`
                                : `Lines ${effectiveStart} to ${effectiveEnd}`}
                        </span>
                    </span>
                ) : null}
            </div>
            {lines.length > 0 ? (
                <div
                    role="region"
                    aria-label="File contents"
                    tabIndex={0}
                    dir="ltr"
                    className="focus-visible:outline-ring max-h-64 cursor-text overflow-auto overscroll-contain px-2.5 py-1.5 select-text focus-visible:outline-2 focus-visible:-outline-offset-2">
                    <div
                        className={
                            effectiveStart === null
                                ? "grid grid-cols-1"
                                : "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3"
                        }>
                        {lines.map((lineText, index) => (
                            <div key={index} className="contents">
                                {effectiveStart !== null ? (
                                    <span
                                        aria-hidden="true"
                                        className="text-muted-foreground/70 text-right tabular-nums select-none">
                                        {effectiveStart + index}
                                    </span>
                                ) : null}
                                <code className="text-foreground/90 block min-h-[1lh] font-mono break-words whitespace-pre-wrap">
                                    {lineText}
                                </code>
                            </div>
                        ))}
                    </div>
                </div>
            ) : (
                <div className="text-muted-foreground px-2.5 py-1.5 italic">
                    Empty file excerpt.
                </div>
            )}
            {contentTruncated ? (
                <div className="border-border/60 bg-secondary/30 flex items-center justify-between gap-2 border-t px-2.5 py-1.5 font-sans text-xs">
                    <span className="text-muted-foreground italic">Content truncated</span>
                    {onLoadFullContent ? (
                        <button
                            type="button"
                            disabled={loadingDetail}
                            onClick={onLoadFullContent}
                            className="text-accent hover:text-accent/80 font-medium disabled:opacity-50">
                            {loadingDetail ? "Loading…" : "Load full content"}
                        </button>
                    ) : null}
                </div>
            ) : null}
        </section>
    );
});
