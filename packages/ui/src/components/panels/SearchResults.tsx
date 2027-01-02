import { memo, useCallback, useState } from "react";
import type { SearchFileResult, SearchMatch } from "@taskflow/shared";
import { useSearchStore } from "@/stores/search-store";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import { FileIcon } from "./FileIcon";

interface SearchResultsProps {
    rootPath: string;
    results: SearchFileResult[];
    totalMatches: number;
    truncated: boolean;
    onFileClick: (path: string, line: number) => void;
}

function HighlightedLine({
    lineContent,
    column,
    matchLength,
}: {
    lineContent: string;
    column: number;
    matchLength: number;
}) {
    const before = lineContent.slice(0, column - 1);
    const match = lineContent.slice(column - 1, column - 1 + matchLength);
    const after = lineContent.slice(column - 1 + matchLength);

    return (
        <span className="whitespace-pre">
            {before}
            <span className="bg-accent/30 text-accent-foreground rounded-sm font-semibold">
                {match}
            </span>
            {after}
        </span>
    );
}

/**
 * Pen icons carry kilobytes of hand-drawn markup each, and a broad search can render thousands of
 * rows. A row's hidden hover actions keep their buttons (still keyboard-reachable) but draw their
 * icons only once the row is hovered or something in it takes focus.
 */
function useRevealOnHover() {
    const [revealed, setRevealed] = useState(false);
    const reveal = useCallback(() => setRevealed(true), []);
    return { revealed, revealProps: { onMouseEnter: reveal, onFocus: reveal } };
}

const MatchLine = memo(function MatchLine({
    match,
    filePath,
    onFileClick,
}: {
    match: SearchMatch;
    filePath: string;
    onFileClick: (path: string, line: number) => void;
}) {
    const replaceMatch = useSearchStore((s) => s.replaceMatch);
    const removeMatch = useSearchStore((s) => s.removeMatch);

    const handleReplace = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            void replaceMatch(filePath, match);
        },
        [replaceMatch, filePath, match],
    );

    const handleDismiss = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            removeMatch(filePath, match);
        },
        [removeMatch, filePath, match],
    );

    const { revealed, revealProps } = useRevealOnHover();

    return (
        <div
            className="group hover:bg-muted/50 relative flex cursor-pointer items-center gap-1 py-0.5 pr-1 pl-4"
            onClick={() => onFileClick(filePath, match.line)}
            {...revealProps}>
            <span className="text-muted-foreground w-8 shrink-0 text-right text-xs tabular-nums">
                {match.line}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs">
                <HighlightedLine
                    lineContent={match.lineContent}
                    column={match.column}
                    matchLength={match.matchLength}
                />
            </span>
            <div className="bg-card absolute right-1 flex items-center gap-0.5 px-2 opacity-0 group-hover:opacity-100">
                <Button
                    variant="ghost"
                    size="icon-2xs"
                    onClick={handleReplace}
                    aria-label="Replace this match"
                    tooltip="Replace"
                    tooltipSide="bottom">
                    {revealed && <PenIcon name="replace" className="h-3 w-3" />}
                </Button>
                <Button
                    variant="ghost"
                    size="icon-2xs"
                    onClick={handleDismiss}
                    aria-label="Dismiss this match"
                    tooltip="Dismiss"
                    tooltipSide="bottom">
                    {revealed && <PenIcon name="close" className="h-3 w-3" />}
                </Button>
            </div>
        </div>
    );
});

const FileGroup = memo(function FileGroup({
    file,
    rootPath,
    onFileClick,
}: {
    file: SearchFileResult;
    rootPath: string;
    onFileClick: (path: string, line: number) => void;
}) {
    const expanded = useSearchStore((s) => s.expandedFiles.has(file.path));
    const toggleFileExpanded = useSearchStore((s) => s.toggleFileExpanded);
    const replaceInFile = useSearchStore((s) => s.replaceInFile);
    const removeFile = useSearchStore((s) => s.removeFile);

    const normalRoot = rootPath.replace(/\\/g, "/");
    const normalFile = file.path.replace(/\\/g, "/");
    const relativePath = normalFile.startsWith(normalRoot + "/")
        ? normalFile.slice(normalRoot.length + 1)
        : normalFile;
    const fileName = relativePath.split("/").pop() ?? relativePath;
    const dirPath = relativePath.includes("/")
        ? relativePath.slice(0, relativePath.lastIndexOf("/"))
        : "";

    const handleToggle = useCallback(() => {
        toggleFileExpanded(file.path);
    }, [toggleFileExpanded, file.path]);

    const handleReplaceInFile = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            void replaceInFile(file.path);
        },
        [replaceInFile, file.path],
    );

    const handleDismissFile = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            removeFile(file.path);
        },
        [removeFile, file.path],
    );

    const { revealed, revealProps } = useRevealOnHover();

    return (
        <div>
            <div
                className="group hover:bg-muted/50 relative flex cursor-pointer items-center gap-1 px-1 py-0.5"
                onClick={handleToggle}
                {...revealProps}>
                {expanded ? (
                    <PenIcon name="chevron" turn="down" className="h-3 w-3 shrink-0" />
                ) : (
                    <PenIcon name="chevron" className="h-3 w-3 shrink-0" />
                )}
                <FileIcon name={fileName} isDirectory={false} className="h-4 w-4 shrink-0" />
                <span className="min-w-0 truncate text-xs font-medium">{fileName}</span>
                {dirPath && (
                    <span className="text-muted-foreground min-w-0 shrink truncate text-xs">
                        {dirPath}
                    </span>
                )}
                <span className="bg-muted text-muted-foreground ml-auto shrink-0 rounded-full px-1.5 text-xs tabular-nums">
                    {file.matches.length}
                </span>
                <div className="bg-card absolute right-1 flex items-center gap-0.5 px-2 opacity-0 group-hover:opacity-100">
                    <Button
                        variant="ghost"
                        size="icon-2xs"
                        onClick={handleReplaceInFile}
                        aria-label="Replace all in file"
                        tooltip="Replace all in file"
                        tooltipSide="bottom">
                        {revealed && <PenIcon name="replace-all" className="h-3 w-3" />}
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon-2xs"
                        onClick={handleDismissFile}
                        aria-label="Dismiss file"
                        tooltip="Dismiss file"
                        tooltipSide="bottom">
                        {revealed && <PenIcon name="close" className="h-3 w-3" />}
                    </Button>
                </div>
            </div>
            {expanded &&
                file.matches.map((match, idx) => (
                    <MatchLine
                        key={`${match.line}:${match.column}:${idx}`}
                        match={match}
                        filePath={file.path}
                        onFileClick={onFileClick}
                    />
                ))}
        </div>
    );
});

const SearchResults = memo(function SearchResults({
    rootPath,
    results,
    totalMatches,
    truncated,
    onFileClick,
}: SearchResultsProps) {
    if (results.length === 0) return null;

    return (
        <div className="flex flex-col">
            <div className="text-muted-foreground px-2 py-1 text-xs">
                {totalMatches} result{totalMatches !== 1 ? "s" : ""} in {results.length} file
                {results.length !== 1 ? "s" : ""}
                {truncated && ". There are more: narrow the search to see them."}
            </div>
            <div>
                {results.map((file) => (
                    <FileGroup
                        key={file.path}
                        file={file}
                        rootPath={rootPath}
                        onFileClick={onFileClick}
                    />
                ))}
            </div>
        </div>
    );
});

export { SearchResults };
