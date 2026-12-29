import { memo, useEffect, useState } from "react";
import type { SdkItemDeltaField, SdkItemStatus, SdkTodoListItem } from "@taskflow/shared";
import { CommandOutputPanel } from "./CommandOutputPanel";
import { DiffStatLabel } from "./DiffStatLabel";
import { FileReadResult } from "./FileReadResult";
import { FileSearchResults } from "./FileSearchResults";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import { cn, formatWorkspaceRelativePath } from "../utils/cn";
import type { SdkToolItem } from "../timeline/segments";
import { ChatThumbnail, PendingThumbnail } from "../media/ChatThumbnail";
import { messageMediaItems, type MediaItem } from "../media/media-items";
import { viewedImageItem } from "../media/work-group-media";

export type { SdkToolItem };

export interface SdkToolCallCardProps {
    item: SdkToolItem;
    workspaceRoot?: string;
    fileSearchFullOutput?: string;
    fileSearchStreamOutput?: string;
    loadingField?: SdkItemDeltaField | null;
    defaultExpanded?: boolean;
    onOpenFile?: (path: string, line?: number) => void;
    onOpenDiff?: (path: string) => void;
    onLoadDetail?: (itemId: string, field: SdkItemDeltaField) => void;
    /** The work group's media; a thumbnail opens the viewer within it (else within this item's). */
    mediaGallery?: MediaItem[];
}

/** Viewed and tool-output images are drawn at most 16rem tall. */
const TOOL_IMAGE_MAX_PX = 256;

function StatusGlyph({ status }: { status: SdkItemStatus }) {
    if (status === "running") {
        return (
            <span
                aria-label="Running"
                className="bg-accent inline-block size-2 animate-pulse rounded-full"
            />
        );
    }
    if (status === "failed") {
        return (
            <span aria-label="Failed" className="text-destructive text-xs leading-none font-bold">
                !
            </span>
        );
    }
    return (
        <span aria-label="Completed" className="text-success text-xs leading-none font-bold">
            ✓
        </span>
    );
}

function UnifiedDiffPreview({
    diff,
    truncated,
    loadingDetail,
    onLoadFullDiff,
}: {
    diff: string;
    truncated?: boolean;
    loadingDetail?: boolean;
    onLoadFullDiff?: () => void;
}) {
    const lines = diff.split(/\r\n?|\n/);
    return (
        <div className="border-border/60 bg-card/80 overflow-hidden rounded-md border font-mono text-xs">
            <div className="max-h-72 overflow-auto py-1.5 select-text">
                {lines.map((line, idx) => {
                    const isAdd = line.startsWith("+") && !line.startsWith("+++");
                    const isDel = line.startsWith("-") && !line.startsWith("---");
                    const isHunk = line.startsWith("@@");
                    return (
                        <div
                            key={idx}
                            className={cn(
                                "px-2.5 leading-relaxed whitespace-pre",
                                isAdd && "bg-success/10 text-success",
                                isDel && "bg-destructive/10 text-destructive",
                                isHunk && "bg-secondary/50 text-accent",
                                !isAdd && !isDel && !isHunk && "text-foreground/85",
                            )}>
                            {line || " "}
                        </div>
                    );
                })}
            </div>
            {truncated ? (
                <div className="border-border/60 bg-secondary/30 flex items-center justify-between gap-2 border-t px-2.5 py-1.5 font-sans text-xs">
                    <span className="text-muted-foreground italic">Diff truncated</span>
                    {onLoadFullDiff ? (
                        <button
                            type="button"
                            disabled={loadingDetail}
                            onClick={onLoadFullDiff}
                            className="text-accent hover:text-accent/80 font-medium disabled:opacity-50">
                            {loadingDetail ? "Loading…" : "Load full diff"}
                        </button>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

function TodoListCard({ item }: { item: SdkTodoListItem }) {
    const completedCount = item.items.filter((entry) => entry.status === "completed").length;
    return (
        <div className="border-border/60 bg-card/70 rounded-md border px-3 py-2">
            <div className="mb-1.5 flex items-center justify-between text-xs font-medium">
                <span className="text-foreground">Tasks</span>
                <span className="text-muted-foreground tabular-nums">
                    {completedCount}/{item.items.length}
                </span>
            </div>
            <ul className="m-0 list-none space-y-1 p-0 text-xs">
                {item.items.map((entry, idx) => (
                    <li
                        key={entry.id ?? `${idx}-${entry.text}`}
                        className="flex items-start gap-2 leading-relaxed">
                        <span
                            aria-hidden="true"
                            className={cn(
                                "mt-0.5 shrink-0 font-mono",
                                entry.status === "completed"
                                    ? "text-success"
                                    : entry.status === "in_progress"
                                      ? "text-accent"
                                      : "text-muted-foreground",
                            )}>
                            {entry.status === "completed"
                                ? "✓"
                                : entry.status === "in_progress"
                                  ? "●"
                                  : "○"}
                        </span>
                        <span
                            className={cn(
                                entry.status === "completed"
                                    ? "text-muted-foreground line-through"
                                    : "text-foreground",
                            )}>
                            {entry.text}
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export const SdkToolCallCard = memo(function SdkToolCallCard({
    item,
    workspaceRoot,
    fileSearchFullOutput,
    fileSearchStreamOutput,
    loadingField = null,
    defaultExpanded = false,
    onOpenFile,
    onOpenDiff,
    onLoadDetail,
    mediaGallery,
}: SdkToolCallCardProps) {
    const [expanded, setExpanded] = useState(defaultExpanded);
    const { id } = item;
    const isOutputDeferred =
        (item.kind === "command_execution" || item.kind === "tool_call") &&
        item.outputDeferred === true;
    useEffect(() => {
        if (expanded && isOutputDeferred) onLoadDetail?.(id, "output");
    }, [expanded, isOutputDeferred, id, onLoadDetail]);

    if (item.kind === "todo_list") {
        return <TodoListCard item={item} />;
    }

    const toggleHeaderProps = {
        role: "button" as const,
        tabIndex: 0,
        "aria-expanded": expanded,
        onClick: () => setExpanded((prev) => !prev),
        onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setExpanded((prev) => !prev);
            }
        },
    };

    switch (item.kind) {
        case "command_execution": {
            const exitBadge =
                item.exitCode !== undefined && item.exitCode !== null ? (
                    <span
                        className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums",
                            item.exitCode === 0
                                ? "bg-success/15 text-success"
                                : "bg-destructive/15 text-destructive",
                        )}>
                        exit {item.exitCode}
                    </span>
                ) : null;

            return (
                <WorkLogRow
                    icon={<StatusGlyph status={item.status} />}
                    label={
                        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-xs">
                            <span className="shrink-0 rounded border border-[color-mix(in_srgb,var(--ansi-yellow,var(--warning))_28%,transparent)] bg-[color-mix(in_srgb,var(--ansi-yellow,var(--warning))_14%,var(--card))] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ansi-yellow,var(--warning))]">
                                $
                            </span>
                            <span className="text-foreground truncate">
                                {item.command || "Command"}
                            </span>
                        </span>
                    }
                    trailing={
                        <div className="flex shrink-0 items-center gap-1.5">
                            {exitBadge}
                            <span className="text-muted-foreground text-xs">
                                {expanded ? "▾" : "▸"}
                            </span>
                        </div>
                    }
                    toggle={toggleHeaderProps}>
                    {expanded ? (
                        <WorkLogDetails kind="panel" followLive={item.status === "running"}>
                            <CommandOutputPanel
                                output={item.output}
                                running={item.status === "running"}
                                truncated={item.outputTruncated}
                                loadingDetail={loadingField === "output"}
                                onLoadFullOutput={
                                    item.status !== "running" && onLoadDetail
                                        ? () => onLoadDetail(item.id, "output")
                                        : undefined
                                }
                            />
                        </WorkLogDetails>
                    ) : null}
                </WorkLogRow>
            );
        }

        case "file_change": {
            const displayPath = formatWorkspaceRelativePath(item.path, workspaceRoot);
            const opLabel =
                item.operation === "create"
                    ? "Created"
                    : item.operation === "delete"
                      ? "Deleted"
                      : item.operation === "rename"
                        ? "Renamed"
                        : "Edited";
            const isDelete = item.operation === "delete";
            return (
                <WorkLogRow
                    icon={<StatusGlyph status={item.status} />}
                    label={
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs">
                            <span
                                className={cn(
                                    "shrink-0 rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold",
                                    isDelete
                                        ? "border-[color-mix(in_srgb,var(--ansi-red,var(--destructive))_28%,transparent)] bg-[color-mix(in_srgb,var(--ansi-red,var(--destructive))_14%,var(--card))] text-[var(--ansi-red,var(--destructive))]"
                                        : "border-[color-mix(in_srgb,var(--ansi-green,var(--success))_28%,transparent)] bg-[color-mix(in_srgb,var(--ansi-green,var(--success))_14%,var(--card))] text-[var(--ansi-green,var(--success))]",
                                )}>
                                {opLabel}
                            </span>
                            <span className="text-foreground truncate font-mono">
                                {displayPath}
                            </span>
                        </span>
                    }
                    trailing={
                        <div className="flex shrink-0 items-center gap-2">
                            {item.additions !== undefined || item.deletions !== undefined ? (
                                <DiffStatLabel
                                    additions={item.additions ?? 0}
                                    deletions={item.deletions ?? 0}
                                    layout="inline"
                                    className="text-xs"
                                />
                            ) : null}
                            {onOpenDiff ? (
                                <button
                                    type="button"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        onOpenDiff(item.path);
                                    }}
                                    className="text-accent text-xs font-medium hover:underline">
                                    Open diff
                                </button>
                            ) : null}
                            <span className="text-muted-foreground text-xs">
                                {expanded ? "▾" : "▸"}
                            </span>
                        </div>
                    }
                    toggle={toggleHeaderProps}>
                    {expanded ? (
                        <WorkLogDetails kind="panel">
                            {onOpenFile ? (
                                <div className="mb-1 flex items-center gap-2 text-xs">
                                    <button
                                        type="button"
                                        onClick={() => onOpenFile(item.path)}
                                        className="text-accent font-mono hover:underline">
                                        {displayPath}
                                    </button>
                                </div>
                            ) : null}
                            {item.diff || item.diffTruncated ? (
                                item.diff ? (
                                    <UnifiedDiffPreview
                                        diff={item.diff}
                                        truncated={item.diffTruncated}
                                        loadingDetail={loadingField === "diff"}
                                        onLoadFullDiff={
                                            item.status !== "running" && onLoadDetail
                                                ? () => onLoadDetail(item.id, "diff")
                                                : undefined
                                        }
                                    />
                                ) : (
                                    <div className="border-border/60 bg-secondary/30 flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                                        <span className="text-muted-foreground italic">
                                            Diff truncated
                                        </span>
                                        {item.status !== "running" && onLoadDetail ? (
                                            <button
                                                type="button"
                                                disabled={loadingField === "diff"}
                                                onClick={() => onLoadDetail(item.id, "diff")}
                                                className="text-accent hover:text-accent/80 font-medium disabled:opacity-50">
                                                {loadingField === "diff"
                                                    ? "Loading…"
                                                    : "Load full diff"}
                                            </button>
                                        ) : null}
                                    </div>
                                )
                            ) : (
                                <div className="text-muted-foreground text-xs italic">
                                    No diff preview available.
                                </div>
                            )}
                        </WorkLogDetails>
                    ) : null}
                </WorkLogRow>
            );
        }

        case "file_read": {
            const displayPath = formatWorkspaceRelativePath(item.path, workspaceRoot);
            const viewedImage = item.status === "failed" ? null : viewedImageItem(item.path);
            const lineRange =
                item.startLine !== undefined
                    ? item.endLine !== undefined && item.endLine !== item.startLine
                        ? `L${item.startLine}-${item.endLine}`
                        : `L${item.startLine}`
                    : null;
            return (
                <WorkLogRow
                    icon={<StatusGlyph status={item.status} />}
                    label={
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs">
                            <span className="shrink-0 rounded border border-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_28%,transparent)] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_14%,var(--card))] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ansi-cyan,var(--accent))]">
                                Read
                            </span>
                            <span className="text-foreground truncate font-mono">
                                {displayPath}
                            </span>
                        </span>
                    }
                    trailing={
                        <div className="flex shrink-0 items-center gap-2">
                            {lineRange ? (
                                <span className="text-muted-foreground font-mono text-xs tabular-nums">
                                    {lineRange}
                                </span>
                            ) : null}
                            <span className="text-muted-foreground text-xs">
                                {expanded ? "▾" : "▸"}
                            </span>
                        </div>
                    }
                    toggle={toggleHeaderProps}>
                    {expanded && viewedImage ? (
                        <WorkLogDetails kind="media">
                            {/* The file may not exist until the read completes: mint nothing. */}
                            {item.status === "running" ? (
                                <PendingThumbnail size={TOOL_IMAGE_MAX_PX} label={displayPath} />
                            ) : (
                                <ChatThumbnail
                                    item={viewedImage}
                                    gallery={mediaGallery ?? [viewedImage]}
                                    maxHeight={TOOL_IMAGE_MAX_PX}
                                />
                            )}
                        </WorkLogDetails>
                    ) : expanded ? (
                        <WorkLogDetails kind="panel">
                            <FileReadResult
                                path={item.path}
                                workspaceRoot={workspaceRoot}
                                startLine={item.startLine}
                                endLine={item.endLine}
                                content={item.content}
                                contentTruncated={item.contentTruncated}
                                loadingDetail={loadingField === "content"}
                                onOpenFile={onOpenFile}
                                onLoadFullContent={
                                    item.status !== "running" && onLoadDetail
                                        ? () => onLoadDetail(item.id, "content")
                                        : undefined
                                }
                            />
                        </WorkLogDetails>
                    ) : null}
                </WorkLogRow>
            );
        }

        case "file_search": {
            const matchCount = item.totalMatches ?? item.matches?.length ?? 0;
            return (
                <WorkLogRow
                    icon={<StatusGlyph status={item.status} />}
                    label={
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs">
                            <span className="shrink-0 rounded border border-[color-mix(in_srgb,var(--ansi-blue,var(--accent))_28%,transparent)] bg-[color-mix(in_srgb,var(--ansi-blue,var(--accent))_14%,var(--card))] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ansi-blue,var(--accent))]">
                                Search
                            </span>
                            <span className="text-foreground truncate font-mono">
                                {item.pattern ?? item.query}
                            </span>
                        </span>
                    }
                    trailing={
                        <div className="flex shrink-0 items-center gap-2">
                            <span className="text-muted-foreground text-xs tabular-nums">
                                {matchCount} {matchCount === 1 ? "match" : "matches"}
                            </span>
                            <span className="text-muted-foreground text-xs">
                                {expanded ? "▾" : "▸"}
                            </span>
                        </div>
                    }
                    toggle={toggleHeaderProps}>
                    {expanded ? (
                        <WorkLogDetails kind="panel">
                            <FileSearchResults
                                pattern={item.pattern ?? item.query}
                                matches={item.matches}
                                totalMatches={item.totalMatches}
                                outputTruncated={item.outputTruncated}
                                fullOutput={fileSearchFullOutput}
                                streamedOutput={fileSearchStreamOutput}
                                running={item.status === "running"}
                                loadingDetail={loadingField === "output"}
                                workspaceRoot={workspaceRoot}
                                onOpenFile={onOpenFile}
                                onLoadFullOutput={
                                    item.status !== "running" && onLoadDetail
                                        ? () => onLoadDetail(item.id, "output")
                                        : undefined
                                }
                            />
                        </WorkLogDetails>
                    ) : null}
                </WorkLogRow>
            );
        }

        case "tool_call": {
            const outputImages = item.outputImages?.length
                ? messageMediaItems({
                      outputImages: [{ itemId: item.id, images: item.outputImages }],
                  })
                : [];
            return (
                <WorkLogRow
                    icon={<StatusGlyph status={item.status} />}
                    label={
                        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs">
                            <span className="shrink-0 rounded border border-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_28%,transparent)] bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_14%,var(--card))] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ansi-magenta,var(--accent))]">
                                {item.toolName}
                            </span>
                            {item.inputSummary ? (
                                <span className="text-muted-foreground truncate font-mono">
                                    {item.inputSummary}
                                </span>
                            ) : null}
                        </span>
                    }
                    trailing={
                        <span className="text-muted-foreground shrink-0 text-xs">
                            {expanded ? "▾" : "▸"}
                        </span>
                    }
                    toggle={toggleHeaderProps}>
                    {expanded ? (
                        <WorkLogDetails kind="panel">
                            <div className="space-y-2">
                                {item.inputJson ? (
                                    <div className="border-border/60 bg-card/80 overflow-hidden rounded-md border">
                                        <div className="border-border/60 bg-secondary/30 text-muted-foreground border-b px-2.5 py-1 text-[11px] font-medium">
                                            Input
                                        </div>
                                        <pre className="text-foreground/85 m-0 max-h-48 overflow-auto px-2.5 py-1.5 font-mono text-xs break-words whitespace-pre-wrap">
                                            {item.inputJson}
                                        </pre>
                                    </div>
                                ) : null}
                                {item.output !== undefined ? (
                                    <CommandOutputPanel
                                        output={item.output}
                                        running={item.status === "running"}
                                        truncated={item.outputTruncated}
                                        loadingDetail={loadingField === "output"}
                                        onLoadFullOutput={
                                            onLoadDetail
                                                ? () => onLoadDetail(item.id, "output")
                                                : undefined
                                        }
                                    />
                                ) : null}
                                {outputImages.length > 0 ? (
                                    <div className="flex flex-wrap items-start gap-2">
                                        {outputImages.map((image) => (
                                            <ChatThumbnail
                                                key={image.key}
                                                item={image}
                                                gallery={mediaGallery ?? outputImages}
                                                maxHeight={TOOL_IMAGE_MAX_PX}
                                            />
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                        </WorkLogDetails>
                    ) : null}
                </WorkLogRow>
            );
        }
    }
});
