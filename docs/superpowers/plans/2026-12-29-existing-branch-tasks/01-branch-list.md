# 1. Branch list and states

**Files**
- Modify: `packages/shared/src/types/git.ts`, `types/ws.ts`, `constants.ts`, `index.ts`
- Create: `packages/backend/src/services/git-branches.ts` (git only), `packages/backend/src/services/branch-service.ts` (git plus tasks)
- Modify: `packages/backend/src/services/git-worktree.ts` (export `parsePorcelainWorktrees` for reuse), `handlers/git.ts`, `index.ts`, `ws/mobile-policy.ts`
- Test: `packages/backend/tests/services/git-branches.test.ts`, `tests/services/branch-service.test.ts`, `tests/handlers/git.test.ts`, `src/ws/auth.mobile.test.ts`

**Produces**

```ts
// shared/types/git.ts
export type GitBranchHold =
    | { kind: "task"; taskId: string; title: string; archived: boolean }
    /** A worktree in the project's `.worktrees` that no task has. */
    | { kind: "worktree"; path: string }
    /** The main checkout, or a worktree outside `.worktrees`. */
    | { kind: "elsewhere"; path: string; isMain: boolean }
    | { kind: "base" };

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
    /** Why it can't get a task; null when it can. */
    hold: GitBranchHold | null;
}

export interface GitBranchesResult {
    isGitRepo: boolean;
    base: string | null;
    /** null: not asked for, or there is no origin. */
    originReached: boolean | null;
    branches: GitBranch[];
    detachedWorktrees: { path: string; head: string | null }[];
}

export type GitBranchState = { merged: true } | { merged: false; ahead: number; behind: number };
/** The list again, read together with the states, so that both speak of the same commits. */
export interface GitBranchStatesResult extends GitBranchesResult {
    states: Record<string, GitBranchState>;
}

// shared/types/ws.ts
export interface GitBranchesPayload { projectId: string; fetch?: boolean }
export interface GitBranchStatesPayload { projectId: string }

// constants.ts: GIT_BRANCHES: "git:branches", GIT_BRANCH_STATES: "git:branch-states"

// git-branches.ts
interface RepoBranches {
    base: string | null;
    branches: (Omit<GitBranch, "hold"> & { worktreePath: string | null })[];
    worktrees: GitWorktreeEntry[];
}
function readBranches(repoPath: string): Promise<RepoBranches | null>; // null: not a git repository
function readBranchStates(repoPath: string, repo: RepoBranches): Promise<Record<string, GitBranchState>>;
function fetchOrigin(repoPath: string): Promise<boolean | null>; // null: no origin
/** Real path of the common git directory: the same for every project in one repository. */
function repoIdentity(repoPath: string): Promise<string | null>;

// branch-service.ts
function createBranchService(deps: { taskStore: TaskStore }): {
    list(projectId: string, fetch: boolean): Promise<GitBranchesResult>;
    states(projectId: string): Promise<GitBranchStatesResult>;
};
```

## Task 1: read branches with git

| Part | How |
|---|---|
| refs | one `for-each-ref refs/heads refs/remotes/origin`, skipping `refs/remotes/origin/HEAD`; rows joined by name, newest `committedAt` first |
| base | `symbolic-ref refs/remotes/origin/HEAD`, else `main`, else `master` (either copy exists), else the branch of the main checkout |
| toPush, toPull | `rev-list --left-right --count local...origin`, only when the hashes differ |
| worktree of a branch | `worktree list --porcelain -z`; a prunable entry doesn't count. A worktree in the middle of a rebase or bisect is listed as detached but still has its branch: read the name from `rebase-merge/head-name`, `rebase-apply/head-name` or `BISECT_START` in its git directory |
| `fetchOrigin` | `remote get-url origin` fails: null. Then `fetch --prune --no-tags --refmap= origin +refs/heads/*:refs/remotes/origin/*`, failure: false. Then `remote set-head origin --auto`, whose failure is ignored |

Tried: a plain `fetch --prune origin` deletes local tags when `fetch.pruneTags` is set and misses branches in a single-branch clone; without `--refmap=`, a configured `+refs/heads/release:refs/heads/release` overwrites the local branch.

- [ ] Write the failing tests in `git-branches.test.ts` (`main` plus a bare `origin`, second clone to push from):
  - a branch only local, only on `origin`, and on both gives one row each with the right `local` and `origin` hashes
  - local 2 ahead and 1 behind its copy: `toPush: 2`, `toPull: 1`
  - rows come newest first; no row is named `HEAD` or `origin`
  - base: `origin/HEAD` pointing to `develop` gives `develop`; without origin `main`; only `trunk` checked out gives `trunk`
  - a branch in a worktree has its `worktreePath`; after the folder is removed by hand it is null
  - a worktree stopped in a rebase conflict: its branch has that `worktreePath`, and it isn't in the detached ones
  - a tag named like the branch changes nothing: `local` is the branch's hash
  - a plain folder gives null; a repository without commits gives no branches and doesn't throw
  - `fetchOrigin` with `fetch.pruneTags` set: a local tag that `origin` doesn't have survives
  - `fetchOrigin` with an extra configured refspec into a local branch: that branch doesn't move
  - `fetchOrigin` in a `--single-branch` clone finds the other branches; after `origin`'s default branch changed, `base` is the new one
  - `fetchOrigin`: true and a branch deleted on `origin` is gone; false with the bare repository moved away; null without a remote
- [ ] Run `bun test packages/backend/tests/services/git-branches.test.ts`; expect a missing module.
- [ ] Implement, run again; expect a pass. Commit `feat(git): read local and origin branches together`.

## Task 2: merged, or how far apart

For each branch except the base. `bases` are the existing ones of `refs/heads/<base>` and `refs/remotes/origin/<base>`.

A copy is merged when, for any of `bases`, `merge-base --is-ancestor copy base` succeeds, or `merge-tree --write-tree base copy` exits 0 and its first line equals `rev-parse base^{tree}`. Any other exit means not merged. The row is merged when every copy it has is. Otherwise `ahead` and `behind` come from `rev-list --left-right --count base...copy` with the local copy if there is one, for the base with the smaller `ahead`. If that count fails, the branch is left out. At most 4 branches at a time.

- [ ] Write the failing tests:
  - merged with a merge commit, by fast-forward, and by squash of two commits with a later unrelated commit on `main`: `{ merged: true }`
  - the same squash after `main` changed the same line: `{ merged: false, ahead: 2, ... }`
  - 1 own commit, `main` 2 further: `{ merged: false, ahead: 1, behind: 2 }`
  - merged into local `main` only, not pushed: merged
  - local copy merged, `origin`'s copy has one more commit: not merged
  - a conflict with `main`: not merged, and the work tree and index are unchanged (`git status --porcelain` empty)
  - the base has no entry
- [ ] Run, implement, run; expect a pass. Commit `feat(git): tell merged branches from open ones`.

## Task 3: who holds a branch, and the two messages

`hold`, first match wins:

1. A task: `worktree.enabled`, no `parentId`, and either `worktree.branch === name` in any project of the same repository, or any task with `worktree.path` equal to the branch's worktree path. Two projects are in the same repository when `repoIdentity` is equal; ask it only for projects with a task whose branch is in the list. Active tasks go before archived ones. Compare real paths. An untitled task's `title` is the first line of its description.
2. The base: `base`, unless the main checkout has it; then `elsewhere` with `isMain: true`.
3. A worktree: `worktree` inside `<project.path>/.worktrees`, else `elsewhere`.

- [ ] Write the failing tests in `branch-service.test.ts` with a real `TaskStore`:
  - each kind of hold, and null for a free local and a free `origin` branch
  - an archived task holds with `archived: true`; a task whose worktree was turned off (`enabled: false`, branch still set) doesn't
  - a task's worktree was switched to `other` by hand: both its own branch and `other` are held by the task
  - two projects, the repository's root and a subfolder: a task of the first that is still being set up (`path: null`) holds its branch in the second one's list, too; a project in another repository with an equal branch name doesn't
  - the base with the main checkout on another branch: `{ kind: "base" }`
  - a detached worktree is in `detachedWorktrees`
  - `list(id, false)` doesn't fetch: `originReached` is null, as in the answer of `states`
  - an unknown project is refused with `Project not found`
- [ ] Implement `createBranchService`; register `GIT_BRANCHES` and `GIT_BRANCH_STATES` in `handlers/git.ts` (new dep `branches`), create the service once in `index.ts`.
- [ ] In `packages/ui/src/lib/connection.ts`, give `GIT_BRANCHES` 120 s in `REQUEST_TIMEOUTS`: the backend's own limits must run out first, so that "not reached" arrives as an answer. The phone needs the same where its transport sets a limit.
- [ ] Add `MSG.GIT_BRANCHES` to `MOBILE_ALLOWED_READ_WS_TYPES`. Test: a phone may send it, and is refused `GIT_BRANCH_STATES`.
- [ ] Run the four test files and `bun run typecheck`; expect a pass. Commit `feat(git): list branches with what holds them`.
