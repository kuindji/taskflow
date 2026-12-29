# Tasks From Existing Branches And A Branches Panel: Implementation Plan (TSK-113)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A worktree task can start on an existing local or `origin` branch, and a desktop panel shows every branch's state and deletes it safely.

**Architecture:** `git-branches.ts` reads and compares refs with git alone. `branch-service.ts` adds what tasks know (which branch is held), and is the one place that decides whether a branch can get a task or be deleted; the list, task creation and branch deletion all use it. Desktop and phone only show what it answers.

**Tech Stack:** Bun, TypeScript, git CLI, React + Zustand (desktop), React Native (iOS), POSIX shell (CLI).

**Spec:** `docs/superpowers/specs/2026-12-29-existing-branch-tasks-design.md`

## Sections

Each file is the handoff for its section. Read this index, the spec, `handoff.md` and that one file.

1. [Branch list and states](2026-12-29-existing-branch-tasks/01-branch-list.md)
2. [Task on a branch, and deleting only a worktree](2026-12-29-existing-branch-tasks/02-task-on-branch.md)
3. [Deleting branches](2026-12-29-existing-branch-tasks/03-delete-branches.md)
4. [Desktop: New Task and Delete task](2026-12-29-existing-branch-tasks/04-desktop-dialogs.md)
5. [Desktop: Branches panel](2026-12-29-existing-branch-tasks/05-desktop-panel.md)
6. [CLI, phone and the real check](2026-12-29-existing-branch-tasks/06-cli-phone-check.md)

Order: 1, 2, 3, 4, 5, 6. Each needs the ones before it, except that 4 doesn't need 3.

## Global Constraints

- `bun` only. No `as any`. No export that nothing uses. No Co-Authored-By in commits. Don't disable lint rules.
- Commit on `main`, by task, staging your own files by path. Don't push.
- Only the remote `origin`.
- Git runs through `git` / `gitCapture` in `git-helpers.ts`. Always pass full ref names (`refs/heads/x`, `refs/remotes/origin/x`) where git accepts them: a tag can have the same name.
- Network git calls that only read (`fetch`, `remote set-head`) use `readOnly: true` for its 30 s limit. The push that deletes a branch gets 60 s, through a new `timeoutMs` in `GitRunOptions`. Other pushes stay without a limit.
- A branch is never shown as merged because a check failed.
- Every refusal is enforced on the backend, whatever the client sends.
- Texts: "New branch", "Keep worktree and branch", "Delete worktree only", "Delete worktree and branch", "Merged", "N ahead, M behind", "N not pushed", "N to pull", "Create task", "Open task", "Delete".
- Format only your own files with `bun fmt <paths>`. Run tests from the repo root. Run UI and phone component tests one file at a time (`mock.module` leaks across files).
- Backend tests use real temporary repositories with a bare repository as `origin`. Never touch this repo's own branches or `origin`.
- Never bring an app to the front while testing.

## Accepted

- An older desktop connected to a newer machine shows an error in its old "Branches & Worktrees" section, because `GIT_REPO_REFS` is removed.
- A squash merge is missed once `main` has changed the same lines again.
- Someone makes a worktree for the same branch, by hand, at exactly the folder a task's setup had just chosen, while Taskflow is stopped at that moment: the task takes it for its own.
- Commits that are also on some other branch still count as lost. The number can be too high, never too low.
- Deleting a task with its branch still doesn't warn about unpushed commits. The owner was asked.

## Review Focus

Each line has its test in the section named.

1. An agent switched to another branch inside a task's worktree: both the task's own branch and the one checked out there count as held (section 1).
2. A tag has the same name as the branch: the branch is listed, checked out and deleted, not the tag (sections 1, 2, 3).
3. Two devices create a task on the same branch at the same moment, or through two projects in one repository: one gets the task, the other a refusal (section 2).
4. `feature/a` and `feature-a`, capitals or non-ASCII names: each task gets its own folder, and a restart finds the right one (section 2).
5. A worktree without a task is locked: Delete refuses before anything is removed on `origin` (section 3).
