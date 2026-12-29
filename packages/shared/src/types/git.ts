import type { TaskWorktreePr } from "./task";

export type GitPrProvider = "github" | "gitlab";
export type GitPrState = "open" | "closed" | "merged";
export type GitPrUnavailableReason =
    "cli-missing" | "not-authenticated" | "failed" | "unsupported-host";
export type GitCheckPrResult =
    | {
          status: "found";
          provider: GitPrProvider;
          pr: TaskWorktreePr & { provider: GitPrProvider; state: GitPrState };
      }
    | { status: "none"; provider: GitPrProvider; pr: null }
    | {
          status: "unavailable";
          provider: GitPrProvider | null;
          pr: null;
          reason: GitPrUnavailableReason;
          message: string;
      };

export interface GitFileStatus {
    path: string;
    absolutePath?: string;
    previousPath?: string;
    status: "new" | "modified" | "deleted" | "untracked" | "renamed";
    staged: boolean;
}

export interface GitStatusResult {
    branch: string | null;
    stagedFiles: GitFileStatus[];
    unstagedFiles: GitFileStatus[];
    /** Counted against the upstream; both 0 when there is none. */
    ahead: number;
    behind: number;
    /**
     * The branch tracks a remote branch that exists. A new task branch has
     * none until its first push publishes it. Absent from older machines.
     */
    hasUpstream?: boolean;
}

export interface GitDiffResult {
    files: GitDiffFile[];
}

export interface GitDiffFile {
    path: string;
    additions: number;
    deletions: number;
    diff: string;
    staged: boolean;
    state?: "tooLarge";
}

export type GitDiffFileResult =
    | { staged?: string; unstaged?: string; state?: never }
    | { state: "tooLarge"; staged?: never; unstaged?: never };

export type GitFileContentPair =
    | { original: string; modified: string; state?: never }
    | { state: "tooLarge"; limit: "diff" | "preview"; original?: never; modified?: never }
    | { state: "binary"; original?: never; modified?: never };

export interface GitDiffFileContentResult {
    staged: GitFileContentPair | null;
    unstaged: GitFileContentPair | null;
}

export interface ChangeStats {
    additions: number;
    deletions: number;
    fileCount: number;
    branch: string | null;
    ahead: number;
    behind: number;
    hasChanges: boolean;
    diffDisabled: boolean;
    commitDisabled: boolean;
}

export interface GitLogEntry {
    hash: string;
    shortHash: string;
    subject: string;
    authorName: string;
    /** ISO 8601 author date */
    date: string;
    /** Ref decorations (branch/tag names); empty when none */
    refs: string[];
}

export interface GitLogResult {
    entries: GitLogEntry[];
    hasMore: boolean;
}

export interface GitCommitFile {
    path: string;
    previousPath?: string;
    status: "new" | "modified" | "deleted" | "renamed";
    /** -1 when the file is binary */
    additions: number;
    /** -1 when the file is binary */
    deletions: number;
}

export interface GitCommitFilesResult {
    files: GitCommitFile[];
}

export interface GitWorktreeEntry {
    path: string;
    head: string | null;
    branch: string | null;
    isMain: boolean;
    bare: boolean;
    detached: boolean;
    locked: boolean;
    prunable: boolean;
}

export interface GitBranchEntry {
    name: string;
    isCurrent: boolean;
    commit: string;
    upstream: string | null;
    ahead: number;
    behind: number;
    upstreamGone: boolean;
    /** Path of the worktree where this branch is checked out, if any. */
    worktreePath: string | null;
}

export interface GitRepoRefsResult {
    isGitRepo: boolean;
    repoRoot: string | null;
    worktrees: GitWorktreeEntry[];
    branches: GitBranchEntry[];
}

/** Why a branch can't get a task. */
export type GitBranchHold =
    | { kind: "task"; taskId: string; title: string; archived: boolean }
    /** A worktree in the project's `.worktrees` that no task has. */
    | { kind: "worktree"; path: string }
    /** The main checkout, or a worktree outside `.worktrees`. */
    | { kind: "elsewhere"; path: string; isMain: boolean }
    | { kind: "base" };

/** A local branch and the branch of the same name on origin, as one. */
export interface GitBranch {
    name: string;
    /** Full commit hash of each copy; null when it doesn't exist. */
    local: string | null;
    origin: string | null;
    /** ISO date of the newer copy's last commit. */
    committedAt: string;
    /** Local against its copy on origin; 0 unless both exist. */
    toPush: number;
    toPull: number;
    /** null when it can get a task. */
    hold: GitBranchHold | null;
}

export interface GitBranchesResult {
    isGitRepo: boolean;
    /** The branch that the others are compared with. */
    base: string | null;
    /** null: not asked for, or there is no origin. */
    originReached: boolean | null;
    branches: GitBranch[];
    detachedWorktrees: { path: string; head: string | null }[];
}

export type GitBranchState = { merged: true } | { merged: false; ahead: number; behind: number };

/** The list again, read together with the states, so that both speak of the same commits. */
export interface GitBranchStatesResult extends GitBranchesResult {
    /** By branch name. The base has none, nor has a branch whose check failed. */
    states: Record<string, GitBranchState>;
}

/** What deleting a branch would remove, read after asking origin. */
export interface GitBranchDeletePreview {
    /** Full commit hash of each copy; null when it doesn't exist. */
    local: string | null;
    origin: string | null;
    /** null when there is no origin. Unless true, nothing on origin counts as safe. */
    originReached: boolean | null;
    merged: boolean;
    /** The worktree that has the branch, if no task has it. */
    worktree: { path: string; changedFiles: number } | null;
    /** Commits lost by deleting only the local copy, only origin's, or both. */
    lost: { local: number; origin: number; both: number };
}
