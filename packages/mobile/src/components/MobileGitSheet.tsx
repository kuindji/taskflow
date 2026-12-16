import { useCallback, useEffect, useRef, useState } from "react";
import {
    MSG,
    type GitCommitResult,
    type GitDiffFileContentResult,
    type GitDiffFileResult,
    type GitFileStatus,
    type GitStatusResponse,
    type GitStatusResult,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import { BottomSheet } from "./BottomSheet";

export interface MobileGitSheetProps {
    open: boolean;
    onClose: () => void;
    transport: SdkTransport;
    repoPath: string;
    title?: string;
}

interface SelectedDiffState {
    file: GitFileStatus;
    loading: boolean;
    patch: string | null;
    specialState: "binary" | "tooLarge" | null;
    error: string | null;
}

function statusBadge(status: GitFileStatus["status"]): { letter: string; className: string } {
    switch (status) {
        case "new":
            return { letter: "A", className: "bg-success/20 text-success border-success/35" };
        case "deleted":
            return {
                letter: "D",
                className: "bg-destructive/20 text-destructive border-destructive/35",
            };
        case "renamed":
            return { letter: "R", className: "bg-info/20 text-info border-info/35" };
        case "untracked":
            return { letter: "?", className: "bg-muted text-muted-foreground border-border" };
        case "modified":
        default:
            return { letter: "M", className: "bg-warning/20 text-warning border-warning/35" };
    }
}

function renderUnifiedDiff(patch: string) {
    const lines = patch.split("\n");
    return (
        <pre className="bg-background border-border overflow-x-auto rounded-xl border p-2.5 font-mono text-xs leading-relaxed">
            {lines.map((line, index) => {
                let lineClass = "text-secondary-foreground";
                if (line.startsWith("+") && !line.startsWith("+++")) {
                    lineClass = "bg-success/15 text-success";
                } else if (line.startsWith("-") && !line.startsWith("---")) {
                    lineClass = "bg-destructive/15 text-destructive";
                } else if (line.startsWith("@@")) {
                    lineClass = "bg-accent/15 text-accent";
                }
                return (
                    <div key={index} className={`px-1 whitespace-pre ${lineClass}`}>
                        {line || " "}
                    </div>
                );
            })}
        </pre>
    );
}

/** Drops reviewed patches for files no longer listed. */
function keepReviewsFor(reviewed: Map<string, string>, files: readonly { path: string }[]): void {
    const listed = new Set(files.map((file) => file.path));
    for (const path of [...reviewed.keys()]) {
        if (!listed.has(path)) reviewed.delete(path);
    }
}

export function MobileGitSheet({
    open,
    onClose,
    transport,
    repoPath,
    title = "Git Changes",
}: MobileGitSheetProps) {
    const [status, setStatus] = useState<GitStatusResult | null>(null);
    const [statusForRepoPath, setStatusForRepoPath] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [mutatingPath, setMutatingPath] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [feedback, setFeedback] = useState<string | null>(null);

    const [commitMessage, setCommitMessage] = useState("");
    const [stageAllAndCommit, setStageAllAndCommit] = useState(false);
    const [committing, setCommitting] = useState(false);
    const [pushing, setPushing] = useState(false);

    const [selectedDiff, setSelectedDiff] = useState<SelectedDiffState | null>(null);
    const statusRequestGenRef = useRef(0);
    const diffRequestGenRef = useRef(0);
    const activeRepoPathRef = useRef(repoPath);
    const reviewedStagedPatchesRef = useRef<Map<string, string>>(new Map());
    const reviewedUnstagedPatchesRef = useRef<Map<string, string>>(new Map());

    useEffect(() => {
        activeRepoPathRef.current = repoPath;
    }, [repoPath]);

    /** The sheet's own staging changes a file's patches; its earlier review no longer applies. */
    const forgetReviews = (path?: string) => {
        for (const reviewed of [
            reviewedStagedPatchesRef.current,
            reviewedUnstagedPatchesRef.current,
        ]) {
            if (path === undefined) reviewed.clear();
            else reviewed.delete(path);
        }
    };

    const refreshStatus = useCallback(async () => {
        if (!repoPath) return;
        const targetPath = repoPath;
        const gen = ++statusRequestGenRef.current;
        setLoading(true);
        setError(null);
        try {
            const res = await transport.sendRequest<GitStatusResponse>(MSG.GIT_STATUS, {
                path: targetPath,
            });
            if (gen !== statusRequestGenRef.current || activeRepoPathRef.current !== targetPath) {
                return;
            }
            // Keep reviews of files still listed on the same side so the commit preflight
            // still catches contents that changed after the user looked at them.
            keepReviewsFor(reviewedStagedPatchesRef.current, res.status.stagedFiles);
            keepReviewsFor(reviewedUnstagedPatchesRef.current, res.status.unstagedFiles);
            setStatus(res.status);
            setStatusForRepoPath(targetPath);
        } catch (err) {
            if (gen !== statusRequestGenRef.current || activeRepoPathRef.current !== targetPath) {
                return;
            }
            setError(err instanceof Error ? err.message : "Failed to load git status");
        } finally {
            if (gen === statusRequestGenRef.current) {
                setLoading(false);
            }
        }
    }, [transport, repoPath]);

    useEffect(() => {
        statusRequestGenRef.current += 1;
        diffRequestGenRef.current += 1;
        reviewedStagedPatchesRef.current.clear();
        reviewedUnstagedPatchesRef.current.clear();
        setStatus(null);
        setStatusForRepoPath(null);
        setSelectedDiff(null);
        setFeedback(null);
        setError(null);
        if (!open) {
            setLoading(false);
            return;
        }
        void refreshStatus();
    }, [open, repoPath, refreshStatus]);

    const isCheckoutReady = Boolean(status) && statusForRepoPath === repoPath;
    const isMutating = loading || mutatingPath !== null || committing || pushing;

    const handleToggleStage = async (file: GitFileStatus) => {
        if (!isCheckoutReady || isMutating) return;
        const targetPath = repoPath;
        setMutatingPath(file.path);
        setError(null);
        setFeedback(null);
        try {
            if (file.staged) {
                await transport.sendRequest(MSG.GIT_UNSTAGE, {
                    repoPath: targetPath,
                    filePath: file.path,
                });
            } else {
                await transport.sendRequest(MSG.GIT_STAGE, {
                    repoPath: targetPath,
                    filePath: file.path,
                });
            }
            forgetReviews(file.path);
            if (activeRepoPathRef.current === targetPath) {
                await refreshStatus();
            }
        } catch (err) {
            if (activeRepoPathRef.current === targetPath) {
                setError(err instanceof Error ? err.message : "Failed to update staging state");
            }
        } finally {
            setMutatingPath(null);
        }
    };

    const handleStageAll = async () => {
        if (!isCheckoutReady || isMutating) return;
        const targetPath = repoPath;
        setMutatingPath("__all__");
        setError(null);
        try {
            await transport.sendRequest(MSG.GIT_STAGE, { repoPath: targetPath });
            forgetReviews();
            if (activeRepoPathRef.current === targetPath) {
                await refreshStatus();
            }
        } catch (err) {
            if (activeRepoPathRef.current === targetPath) {
                setError(err instanceof Error ? err.message : "Failed to stage all files");
            }
        } finally {
            setMutatingPath(null);
        }
    };

    const handleUnstageAll = async () => {
        if (!isCheckoutReady || isMutating) return;
        const targetPath = repoPath;
        setMutatingPath("__all__");
        setError(null);
        try {
            await transport.sendRequest(MSG.GIT_UNSTAGE, { repoPath: targetPath });
            forgetReviews();
            if (activeRepoPathRef.current === targetPath) {
                await refreshStatus();
            }
        } catch (err) {
            if (activeRepoPathRef.current === targetPath) {
                setError(err instanceof Error ? err.message : "Failed to unstage files");
            }
        } finally {
            setMutatingPath(null);
        }
    };

    const handleSelectFile = async (file: GitFileStatus) => {
        if (!isCheckoutReady) return;
        const targetPath = repoPath;
        const diffGen = ++diffRequestGenRef.current;
        setSelectedDiff({
            file,
            loading: true,
            patch: null,
            specialState: null,
            error: null,
        });
        try {
            const [diffRes, contentRes] = await Promise.all([
                transport.sendRequest<GitDiffFileResult>(MSG.GIT_DIFF_FILE, {
                    repoPath: targetPath,
                    filePath: file.path,
                }),
                transport
                    .sendRequest<GitDiffFileContentResult>(MSG.GIT_DIFF_FILE_CONTENT, {
                        repoPath: targetPath,
                        filePath: file.path,
                    })
                    .catch(() => null),
            ]);
            if (diffGen !== diffRequestGenRef.current || activeRepoPathRef.current !== targetPath) {
                return;
            }

            if (diffRes.state === "tooLarge") {
                setSelectedDiff({
                    file,
                    loading: false,
                    patch: null,
                    specialState: "tooLarge",
                    error: null,
                });
                return;
            }

            const sideContent = contentRes
                ? file.staged
                    ? contentRes.staged
                    : contentRes.unstaged
                : null;
            if (sideContent?.state === "binary") {
                setSelectedDiff({
                    file,
                    loading: false,
                    patch: null,
                    specialState: "binary",
                    error: null,
                });
                return;
            }
            if (sideContent?.state === "tooLarge") {
                setSelectedDiff({
                    file,
                    loading: false,
                    patch: null,
                    specialState: "tooLarge",
                    error: null,
                });
                return;
            }

            const patch =
                (file.staged ? diffRes.staged : diffRes.unstaged) ??
                diffRes.unstaged ??
                diffRes.staged ??
                "";

            if (file.staged && diffRes.staged !== undefined) {
                reviewedStagedPatchesRef.current.set(file.path, diffRes.staged);
            } else if (!file.staged && diffRes.unstaged !== undefined) {
                reviewedUnstagedPatchesRef.current.set(file.path, diffRes.unstaged);
            }

            setSelectedDiff({
                file,
                loading: false,
                patch,
                specialState: null,
                error: null,
            });
        } catch (err) {
            if (diffGen !== diffRequestGenRef.current || activeRepoPathRef.current !== targetPath) {
                return;
            }
            setSelectedDiff({
                file,
                loading: false,
                patch: null,
                specialState: null,
                error: err instanceof Error ? err.message : "Failed to load file diff",
            });
        }
    };

    const fileListKey = (files: readonly GitFileStatus[]) =>
        files
            .map((f) => `${f.status}:${f.path}:${f.previousPath ?? ""}`)
            .sort()
            .join("\0");

    const handleCommit = async () => {
        const message = commitMessage.trim();
        if (!message || !isCheckoutReady || isMutating || !status) return;
        const targetPath = repoPath;
        const expectedBranch = status.branch;
        const expectedStagedKey = fileListKey(status.stagedFiles);
        const expectedUnstagedKey = fileListKey(status.unstagedFiles);
        setCommitting(true);
        setError(null);
        setFeedback(null);
        try {
            // Preflight: verify the host's branch and staged/working tree files still match
            // what the user reviewed before committing the live index.
            const latestRes = await transport.sendRequest<GitStatusResponse>(MSG.GIT_STATUS, {
                path: targetPath,
            });
            if (activeRepoPathRef.current !== targetPath) return;
            const latest = latestRes.status;
            const branchChanged = latest.branch !== expectedBranch;
            const stagedChanged = fileListKey(latest.stagedFiles) !== expectedStagedKey;
            const unstagedChanged =
                stageAllAndCommit && fileListKey(latest.unstagedFiles) !== expectedUnstagedKey;

            if (branchChanged || stagedChanged || unstagedChanged) {
                reviewedStagedPatchesRef.current.clear();
                reviewedUnstagedPatchesRef.current.clear();
                setStatus(latest);
                setStatusForRepoPath(targetPath);
                setSelectedDiff(null);
                setError(
                    branchChanged
                        ? `Branch changed to ${latest.branch ?? "detached HEAD"}. Review the updated status before committing.`
                        : "Changed files updated externally. Review the refreshed list before committing.",
                );
                return;
            }

            // Also verify that reviewed staged (and, for Stage All & Commit, unstaged) diffs
            // have not changed externally on the host while status paths stayed identical.
            const reviewedChecks: Array<{
                filePath: string;
                side: "staged" | "unstaged";
                patch: string;
            }> = [];
            for (const [filePath, patch] of reviewedStagedPatchesRef.current.entries()) {
                if (latest.stagedFiles.some((f) => f.path === filePath)) {
                    reviewedChecks.push({ filePath, side: "staged", patch });
                }
            }
            if (stageAllAndCommit) {
                for (const [filePath, patch] of reviewedUnstagedPatchesRef.current.entries()) {
                    if (latest.unstagedFiles.some((f) => f.path === filePath)) {
                        reviewedChecks.push({ filePath, side: "unstaged", patch });
                    }
                }
            }
            if (reviewedChecks.length > 0) {
                const latestDiffs = await Promise.all(
                    reviewedChecks.map(async ({ filePath, side, patch }) => {
                        const latestDiff = await transport.sendRequest<GitDiffFileResult>(
                            MSG.GIT_DIFF_FILE,
                            { repoPath: targetPath, filePath },
                        );
                        if (latestDiff.state === "tooLarge") return true;
                        const currentPatch =
                            side === "staged"
                                ? (latestDiff.staged ?? "")
                                : (latestDiff.unstaged ?? "");
                        return currentPatch !== patch;
                    }),
                );
                if (activeRepoPathRef.current !== targetPath) return;
                if (latestDiffs.some(Boolean)) {
                    reviewedStagedPatchesRef.current.clear();
                    reviewedUnstagedPatchesRef.current.clear();
                    setStatus(latest);
                    setStatusForRepoPath(targetPath);
                    diffRequestGenRef.current += 1;
                    setSelectedDiff(null);
                    setError(
                        "File contents changed externally. Review the updated diff before committing.",
                    );
                    return;
                }
            }

            const result = await transport.sendRequest<GitCommitResult>(MSG.GIT_COMMIT, {
                path: targetPath,
                message,
                push: false,
                includeUnstaged: stageAllAndCommit,
            });
            if (activeRepoPathRef.current !== targetPath) return;
            setCommitMessage("");
            setStageAllAndCommit(false);
            diffRequestGenRef.current += 1;
            setSelectedDiff(null);
            setFeedback(`Committed ${result.hash.slice(0, 7)}`);
            await refreshStatus();
        } catch (err) {
            if (activeRepoPathRef.current === targetPath) {
                setError(err instanceof Error ? err.message : "Commit failed");
            }
        } finally {
            setCommitting(false);
        }
    };

    const handlePush = async () => {
        if (!isCheckoutReady || isMutating || !status?.branch) return;
        const targetPath = repoPath;
        const expectedBranch = status.branch;
        const expectedAhead = status.ahead;
        const expectedBehind = status.behind;
        setPushing(true);
        setError(null);
        setFeedback(null);
        try {
            // Preflight: verify the checked-out branch and ahead/behind counts still match.
            const latestRes = await transport.sendRequest<GitStatusResponse>(MSG.GIT_STATUS, {
                path: targetPath,
            });
            if (activeRepoPathRef.current !== targetPath) return;
            const latest = latestRes.status;
            if (
                latest.branch !== expectedBranch ||
                latest.ahead !== expectedAhead ||
                latest.behind !== expectedBehind
            ) {
                reviewedStagedPatchesRef.current.clear();
                reviewedUnstagedPatchesRef.current.clear();
                setStatus(latest);
                setStatusForRepoPath(targetPath);
                diffRequestGenRef.current += 1;
                setSelectedDiff(null);
                setError(
                    latest.branch !== expectedBranch
                        ? `Branch changed to ${latest.branch ?? "detached HEAD"}. Review the updated branch before pushing.`
                        : `Branch commits changed (↑${latest.ahead} ↓${latest.behind}). Review before pushing.`,
                );
                return;
            }

            await transport.sendRequest(MSG.GIT_PUSH, { path: targetPath });
            if (activeRepoPathRef.current !== targetPath) return;
            setFeedback("Pushed to remote");
            await refreshStatus();
        } catch (err) {
            if (activeRepoPathRef.current === targetPath) {
                setError(err instanceof Error ? err.message : "Push failed");
            }
        } finally {
            setPushing(false);
        }
    };

    const stagedFiles = isCheckoutReady ? (status?.stagedFiles ?? []) : [];
    const unstagedFiles = isCheckoutReady ? (status?.unstagedFiles ?? []) : [];
    const hasAnyChanges = stagedFiles.length > 0 || unstagedFiles.length > 0;
    const canCommit =
        isCheckoutReady &&
        !isMutating &&
        commitMessage.trim().length > 0 &&
        (stageAllAndCommit ? hasAnyChanges : stagedFiles.length > 0);
    const canPush = isCheckoutReady && !isMutating && Boolean(status?.branch);

    const branchSubtitle =
        isCheckoutReady && status?.branch
            ? `${status.branch}${status.ahead > 0 ? ` ↑${status.ahead}` : ""}${status.behind > 0 ? ` ↓${status.behind}` : ""}`
            : repoPath;

    return (
        <BottomSheet
            open={open}
            onClose={onClose}
            title={selectedDiff ? selectedDiff.file.path : title}
            subtitle={
                selectedDiff
                    ? selectedDiff.file.staged
                        ? "Staged diff"
                        : "Working tree diff"
                    : branchSubtitle
            }
            fullHeight
            testId="mobile-git-sheet"
            headerActions={
                selectedDiff ? (
                    <button
                        type="button"
                        onClick={() => {
                            diffRequestGenRef.current += 1;
                            setSelectedDiff(null);
                        }}
                        className="border-border bg-secondary text-foreground min-h-[36px] rounded-lg border px-2.5 text-xs font-medium">
                        Files
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={() => void refreshStatus()}
                        disabled={loading}
                        className="border-border bg-secondary text-secondary-foreground min-h-[36px] rounded-lg border px-2.5 text-xs font-medium disabled:opacity-50">
                        {loading ? "…" : "Refresh"}
                    </button>
                )
            }>
            {error ? (
                <div
                    role="alert"
                    data-testid="git-sheet-error"
                    className="border-destructive/40 bg-destructive/10 text-destructive mb-3 rounded-xl border px-3.5 py-2.5 text-xs">
                    {error}
                </div>
            ) : null}

            {feedback ? (
                <div
                    role="status"
                    data-testid="git-sheet-feedback"
                    className="border-success/40 bg-success/10 text-success mb-3 rounded-xl border px-3.5 py-2.5 text-xs">
                    {feedback}
                </div>
            ) : null}

            {selectedDiff ? (
                <div className="flex flex-col gap-3 pb-4" data-testid="git-file-diff-view">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground truncate font-mono text-xs">
                            {selectedDiff.file.path}
                        </span>
                        <button
                            type="button"
                            disabled={mutatingPath === selectedDiff.file.path}
                            onClick={() => {
                                const file = selectedDiff.file;
                                setSelectedDiff(null);
                                void handleToggleStage(file);
                            }}
                            className="border-border bg-secondary text-foreground min-h-[36px] shrink-0 rounded-lg border px-3 text-xs font-medium">
                            {selectedDiff.file.staged ? "Unstage" : "Stage"}
                        </button>
                    </div>

                    {selectedDiff.loading ? (
                        <div className="text-muted-foreground py-8 text-center text-sm">
                            Loading diff…
                        </div>
                    ) : selectedDiff.error ? (
                        <div className="text-destructive py-4 text-sm">{selectedDiff.error}</div>
                    ) : selectedDiff.specialState === "binary" ? (
                        <div
                            data-testid="git-diff-binary"
                            className="border-border bg-secondary/40 text-muted-foreground rounded-xl border p-6 text-center text-sm">
                            Binary file — unified text diff is unavailable.
                        </div>
                    ) : selectedDiff.specialState === "tooLarge" ? (
                        <div
                            data-testid="git-diff-too-large"
                            className="border-border bg-secondary/40 text-muted-foreground rounded-xl border p-6 text-center text-sm">
                            File diff is too large to preview on mobile.
                        </div>
                    ) : selectedDiff.patch ? (
                        renderUnifiedDiff(selectedDiff.patch)
                    ) : (
                        <div className="text-muted-foreground py-6 text-center text-sm">
                            No textual diff available for this file.
                        </div>
                    )}
                </div>
            ) : (
                <div className="flex flex-col gap-4 pb-4">
                    {loading && !status ? (
                        <div className="text-muted-foreground py-8 text-center text-sm">
                            Loading git status…
                        </div>
                    ) : !hasAnyChanges ? (
                        <div className="border-border bg-secondary/30 text-muted-foreground rounded-xl border py-8 text-center text-sm">
                            Working tree clean
                        </div>
                    ) : (
                        <>
                            <section className="flex flex-col gap-2">
                                <div className="flex items-center justify-between">
                                    <h3 className="text-secondary-foreground text-xs font-semibold tracking-wider uppercase">
                                        Staged ({stagedFiles.length})
                                    </h3>
                                    {stagedFiles.length > 0 ? (
                                        <button
                                            type="button"
                                            disabled={mutatingPath !== null}
                                            onClick={() => void handleUnstageAll()}
                                            className="text-accent text-xs font-medium">
                                            Unstage all
                                        </button>
                                    ) : null}
                                </div>
                                {stagedFiles.length === 0 ? (
                                    <p className="text-muted-foreground text-xs">
                                        No staged files yet.
                                    </p>
                                ) : (
                                    <ul className="border-border bg-background divide-border/70 divide-y overflow-hidden rounded-xl border">
                                        {stagedFiles.map((file) => {
                                            const badge = statusBadge(file.status);
                                            return (
                                                <li
                                                    key={`staged:${file.path}`}
                                                    className="flex items-center gap-2 px-3 py-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => void handleSelectFile(file)}
                                                        className="flex min-h-[38px] min-w-0 flex-1 items-center gap-2.5 text-left">
                                                        <span
                                                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[11px] font-semibold ${badge.className}`}>
                                                            {badge.letter}
                                                        </span>
                                                        <span className="text-foreground truncate font-mono text-xs">
                                                            {file.path}
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        aria-label={`Unstage ${file.path}`}
                                                        disabled={mutatingPath === file.path}
                                                        onClick={() => void handleToggleStage(file)}
                                                        className="border-border bg-secondary text-foreground min-h-[36px] min-w-[36px] shrink-0 rounded-lg border px-2 text-xs font-semibold disabled:opacity-50">
                                                        −
                                                    </button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </section>

                            <section className="flex flex-col gap-2">
                                <div className="flex items-center justify-between">
                                    <h3 className="text-secondary-foreground text-xs font-semibold tracking-wider uppercase">
                                        Unstaged &amp; Untracked ({unstagedFiles.length})
                                    </h3>
                                    {unstagedFiles.length > 0 ? (
                                        <button
                                            type="button"
                                            disabled={mutatingPath !== null}
                                            onClick={() => void handleStageAll()}
                                            className="text-accent text-xs font-medium">
                                            Stage all
                                        </button>
                                    ) : null}
                                </div>
                                {unstagedFiles.length === 0 ? (
                                    <p className="text-muted-foreground text-xs">
                                        No unstaged changes.
                                    </p>
                                ) : (
                                    <ul className="border-border bg-background divide-border/70 divide-y overflow-hidden rounded-xl border">
                                        {unstagedFiles.map((file) => {
                                            const badge = statusBadge(file.status);
                                            return (
                                                <li
                                                    key={`unstaged:${file.path}`}
                                                    className="flex items-center gap-2 px-3 py-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => void handleSelectFile(file)}
                                                        className="flex min-h-[38px] min-w-0 flex-1 items-center gap-2.5 text-left">
                                                        <span
                                                            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border font-mono text-[11px] font-semibold ${badge.className}`}>
                                                            {badge.letter}
                                                        </span>
                                                        <span className="text-foreground truncate font-mono text-xs">
                                                            {file.path}
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        aria-label={`Stage ${file.path}`}
                                                        disabled={mutatingPath === file.path}
                                                        onClick={() => void handleToggleStage(file)}
                                                        className="border-border bg-secondary text-foreground min-h-[36px] min-w-[36px] shrink-0 rounded-lg border px-2 text-xs font-semibold disabled:opacity-50">
                                                        +
                                                    </button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </section>
                        </>
                    )}

                    <section className="border-border bg-secondary/35 flex flex-col gap-3 rounded-xl border p-3.5">
                        <textarea
                            rows={2}
                            value={commitMessage}
                            onChange={(event) => setCommitMessage(event.target.value)}
                            placeholder="Commit message"
                            aria-label="Commit message"
                            className="border-border bg-background text-foreground placeholder:text-muted-foreground w-full resize-none rounded-xl border px-3 py-2 text-base"
                        />

                        <label className="flex min-h-[36px] items-center justify-between gap-2 text-xs">
                            <span className="text-secondary-foreground">
                                Stage all &amp; commit unstaged files
                            </span>
                            <input
                                type="checkbox"
                                aria-label="Stage all and commit"
                                checked={stageAllAndCommit}
                                onChange={(event) => setStageAllAndCommit(event.target.checked)}
                                className="accent-accent h-4 w-4 shrink-0"
                            />
                        </label>

                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                disabled={!canCommit}
                                onClick={() => void handleCommit()}
                                className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">
                                {committing
                                    ? "Committing…"
                                    : stageAllAndCommit
                                      ? "Stage All & Commit"
                                      : "Commit Staged"}
                            </button>

                            <button
                                type="button"
                                disabled={!canPush}
                                onClick={() => void handlePush()}
                                className="border-border bg-background text-foreground hover:bg-secondary min-h-[44px] rounded-xl border px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50">
                                {pushing
                                    ? "Pushing…"
                                    : isCheckoutReady && status && status.ahead > 0
                                      ? `Push ↑${status.ahead}`
                                      : "Push"}
                            </button>
                        </div>
                    </section>
                </div>
            )}
        </BottomSheet>
    );
}
