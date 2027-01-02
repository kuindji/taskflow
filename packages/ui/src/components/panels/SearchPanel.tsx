import { useCallback, useEffect, useRef, useState } from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useSearchStore } from "@/stores/search-store";
import { useUIStore } from "@/stores/ui-store";
import { useActiveWorkspace } from "@/hooks/useActiveWorkspace";
import { useWorkspaceBackend } from "@/hooks/useWorkspaceBackend";
import { openFileInApp } from "@/lib/open-file";
import { Button } from "@/components/ui/button";
import { Toolbar } from "@/components/ui/toolbar";
import useIsElectron from "@/hooks/useIsElectron";
import { SearchResults } from "./SearchResults";

function SearchPanel() {
    const workspace = useActiveWorkspace();
    const workingDir = workspace.workingDir;
    const backendId = useWorkspaceBackend();
    const taskId = workspace.task?.id;
    const projectId = workspace.project?.id;
    const workspaceKey = workspace.workspaceKey;
    const isElectron = useIsElectron();
    const toggleSearchPanel = useUIStore((s) => s.toggleSearchPanel);

    const query = useSearchStore((s) => s.query);
    const replacement = useSearchStore((s) => s.replacement);
    const caseSensitive = useSearchStore((s) => s.caseSensitive);
    const wholeWord = useSearchStore((s) => s.wholeWord);
    const useRegex = useSearchStore((s) => s.useRegex);
    const includePattern = useSearchStore((s) => s.includePattern);
    const excludePattern = useSearchStore((s) => s.excludePattern);
    const results = useSearchStore((s) => s.results);
    const totalMatches = useSearchStore((s) => s.totalMatches);
    const truncated = useSearchStore((s) => s.truncated);
    const searchRoot = useSearchStore((s) => s.searchRoot);
    const searchBackendId = useSearchStore((s) => s.searchBackendId);
    const searching = useSearchStore((s) => s.searching);
    const error = useSearchStore((s) => s.error);

    const setQuery = useSearchStore((s) => s.setQuery);
    const setReplacement = useSearchStore((s) => s.setReplacement);
    const toggleCaseSensitive = useSearchStore((s) => s.toggleCaseSensitive);
    const toggleWholeWord = useSearchStore((s) => s.toggleWholeWord);
    const toggleUseRegex = useSearchStore((s) => s.toggleUseRegex);
    const setIncludePattern = useSearchStore((s) => s.setIncludePattern);
    const setExcludePattern = useSearchStore((s) => s.setExcludePattern);
    const search = useSearchStore((s) => s.search);
    const replaceAll = useSearchStore((s) => s.replaceAll);
    const clearResults = useSearchStore((s) => s.clearResults);
    const clear = useSearchStore((s) => s.clear);

    const [showFilters, setShowFilters] = useState(false);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Clear stale results when workspace changes so old results never linger beside a new workspace.
    useEffect(() => {
        const state = useSearchStore.getState();
        if (
            state.searchRoot !== null &&
            (state.searchRoot !== workingDir || state.searchBackendId !== backendId)
        ) {
            clearResults();
        }
    }, [workingDir, backendId, clearResults]);

    // Auto-search with debounce
    useEffect(() => {
        if (debounceRef.current) {
            clearTimeout(debounceRef.current);
            debounceRef.current = null;
        }

        if (!workingDir || !backendId || !query) {
            if (!query) clearResults();
            return;
        }

        if (query.length >= 3) {
            debounceRef.current = setTimeout(() => {
                debounceRef.current = null;
                void search(backendId, workingDir);
            }, 300);
        }

        return () => {
            if (debounceRef.current) {
                clearTimeout(debounceRef.current);
                debounceRef.current = null;
            }
        };
    }, [
        query,
        caseSensitive,
        wholeWord,
        useRegex,
        includePattern,
        excludePattern,
        workingDir,
        backendId,
        search,
        clearResults,
    ]);

    // Focus search input on mount
    useEffect(() => {
        searchInputRef.current?.focus();
    }, []);

    const handleSearchKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (e.key === "Enter" && workingDir && backendId) {
                e.preventDefault();
                if (debounceRef.current) {
                    clearTimeout(debounceRef.current);
                    debounceRef.current = null;
                }
                void search(backendId, workingDir);
            }
            if (e.key === "Escape") {
                if (results.length > 0 || query) {
                    clear();
                } else {
                    toggleSearchPanel();
                }
            }
        },
        [workingDir, backendId, search, results.length, query, clear, toggleSearchPanel],
    );

    const handleReplaceKeyDown = useCallback(
        (e: React.KeyboardEvent) => {
            if (e.key === "Escape") {
                if (results.length > 0 || query) {
                    clear();
                } else {
                    toggleSearchPanel();
                }
            }
        },
        [results.length, query, clear, toggleSearchPanel],
    );

    // Acts on the shown results, on the machine and root they came from.
    const handleReplaceAll = useCallback(() => {
        void replaceAll();
    }, [replaceAll]);

    const handleFileClick = useCallback(
        (path: string, line: number) => {
            // A result's path means that file only on the machine it was found on.
            if (searchBackendId !== backendId) return;
            const owner = taskId ? { taskId } : projectId ? { projectId } : undefined;
            void openFileInApp(path, workspaceKey, owner, line);
        },
        [searchBackendId, backendId, taskId, projectId, workspaceKey],
    );

    return (
        <div className="flex h-full flex-col">
            <Toolbar className={`gap-2 ${isElectron ? "[-webkit-app-region:drag]" : ""}`}>
                <span className="text-muted-foreground ml-2 flex h-6 items-center text-xs font-medium">
                    Search
                </span>
                <div className="flex-1" />
                <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={toggleSearchPanel}
                    aria-label="Hide search panel"
                    tooltip="Hide search panel"
                    tooltipSide="bottom"
                    className="[-webkit-app-region:no-drag]">
                    <PenIcon name="close" className="h-3 w-3" />
                </Button>
            </Toolbar>

            <div className="flex flex-col gap-1.5 p-2">
                {/* Search input */}
                <div className="border-border bg-background flex items-center rounded-md border pr-1">
                    <input
                        ref={searchInputRef}
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={handleSearchKeyDown}
                        placeholder="Search"
                        className="min-w-0 flex-1 bg-transparent px-2 py-1 text-xs outline-none"
                    />
                    <Button
                        variant={caseSensitive ? "secondary" : "ghost"}
                        size="icon-2xs"
                        onClick={toggleCaseSensitive}
                        aria-label="Match case"
                        tooltip="Match case"
                        tooltipSide="bottom">
                        <PenIcon name="case-sensitive" className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                        variant={wholeWord ? "secondary" : "ghost"}
                        size="icon-2xs"
                        onClick={toggleWholeWord}
                        aria-label="Match whole word"
                        tooltip="Match whole word"
                        tooltipSide="bottom">
                        <PenIcon name="whole-word" className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                        variant={useRegex ? "secondary" : "ghost"}
                        size="icon-2xs"
                        onClick={toggleUseRegex}
                        aria-label="Use regular expression"
                        tooltip="Use regular expression"
                        tooltipSide="bottom">
                        <PenIcon name="regex" className="h-3.5 w-3.5" />
                    </Button>
                </div>

                {/* Replace input */}
                <div className="border-border bg-background flex items-center rounded-md border pr-1">
                    <input
                        type="text"
                        value={replacement}
                        onChange={(e) => setReplacement(e.target.value)}
                        onKeyDown={handleReplaceKeyDown}
                        placeholder="Replace"
                        className="min-w-0 flex-1 bg-transparent px-2 py-1 text-xs outline-none"
                    />
                    <Button
                        variant="ghost"
                        size="icon-2xs"
                        onClick={handleReplaceAll}
                        disabled={results.length === 0}
                        aria-label="Replace all"
                        tooltip="Replace all"
                        tooltipSide="bottom">
                        <PenIcon name="replace-all" className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                        variant={showFilters ? "secondary" : "ghost"}
                        size="icon-2xs"
                        onClick={() => setShowFilters(!showFilters)}
                        aria-label="Toggle file filters"
                        tooltip="Toggle file filters"
                        tooltipSide="bottom">
                        <PenIcon name="filter" className="h-3.5 w-3.5" />
                    </Button>
                </div>

                {/* File filters */}
                {showFilters && (
                    <div className="flex flex-col gap-1">
                        <input
                            type="text"
                            value={includePattern}
                            onChange={(e) => setIncludePattern(e.target.value)}
                            placeholder="Files to include (e.g. *.ts, src/**)"
                            className="border-border bg-background rounded-md border px-2 py-1 text-xs outline-none"
                        />
                        <input
                            type="text"
                            value={excludePattern}
                            onChange={(e) => setExcludePattern(e.target.value)}
                            placeholder="Files to exclude (e.g. *.test.ts, dist/**)"
                            className="border-border bg-background rounded-md border px-2 py-1 text-xs outline-none"
                        />
                    </div>
                )}

                {/* Status */}
                {searching && <div className="text-muted-foreground text-xs">Searching...</div>}
                {error && <div className="text-destructive text-xs">{error}</div>}
            </div>

            {/* Results */}
            <div className="flex-1 overflow-x-auto overflow-y-auto">
                {workingDir && (
                    <SearchResults
                        rootPath={searchRoot ?? workingDir}
                        results={results}
                        totalMatches={totalMatches}
                        truncated={truncated}
                        onFileClick={handleFileClick}
                    />
                )}
                {!searching && query && results.length === 0 && !error && (
                    <div className="text-muted-foreground px-2 py-1 text-xs">No results found</div>
                )}
            </div>
        </div>
    );
}

export { SearchPanel };
