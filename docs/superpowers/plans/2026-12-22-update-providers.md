# Update Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Update outdated agent CLIs from the desktop sidebar, and let Claude SDK sessions use the SDK version made for the installed `claude`.

**Architecture:** Each backend checks its own CLIs, runs one update at a time under an on-disk lock, and broadcasts one status list that the desktop draws. Separately, a small store downloads the matching Claude Agent SDK from npm, and the Claude driver asks it for `query` at each session start, falling back to the built-in SDK.

**Tech Stack:** Bun 1.5, TypeScript, Claude Agent SDK 0.3.355 (built in), React + Tailwind + Zustand.

**Spec:** [2026-12-22-update-providers-design.md](../specs/2026-12-22-update-providers-design.md). Read it with the section you are on.

**Task:** TaskTray TSK-28. **Branch:** `task/update-providers`, in its worktree.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-checking.md](2026-12-22-update-providers/01-checking.md) | Shared types, latest-version lookups, what is outdated or blocked | none |
| 2 | [02-updating.md](2026-12-22-update-providers/02-updating.md) | Lock, runner, service, requests and broadcasts | 1 |
| 3 | [03-desktop.md](2026-12-22-update-providers/03-desktop.md) | Store, sidebar icon, list, confirmations | 2 |
| 4 | [04-part-1-check.md](2026-12-22-update-providers/04-part-1-check.md) | Real updates on throwaway installs, Pi 1.x and Kimi 2.x with Taskflow, review. Part 1 may ship after this | 3 |
| 5 | [05-claude-sdk.md](2026-12-22-update-providers/05-claude-sdk.md) | SDK store, driver fallback, setting, live check, review | 4 |

How sessions run and hand over: [chain.md](2026-12-22-update-providers/chain.md).

State and facts for the next session: [handoff.md](2026-12-22-update-providers/handoff.md).

## Global Constraints

- Never run an update command or installer against the owner's real installs. Use the sandbox recipe in the handoff.
- No timeout on a running update, and a backend shutdown must not kill it.
- Checks: shortly after startup, every 6 hours, and on opening the list when the last check is over 10 minutes old. Startup never waits for one.
- Taskflow runs updates on macOS and Linux only. On Windows an outdated CLI is `blocked` with `Update it in a terminal with <command>`: launcher shims and process identity there would need their own design.
- Every probe and update uses the `PATH` from `buildShellPath()`, which is fixed until Taskflow restarts.
- Lookups time out after 8 seconds and send nothing but the package name or URL.
- Built-in SDK is the floor: never load an older SDK, never leave the `0.3` line.
- Downloaded SDKs live under `config.baseDir`, never under the data directory.
- Mobile and TUI are unchanged: no new entries in `ws/mobile-policy.ts`. Do not bump `PROTOCOL_VERSION` or `MOBILE_PROTOCOL_VERSION`.
- No new dependencies.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines in commits, stage files by name.
- Code ported from t3code starts with `// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 7d71ff40): <path>`.
- Formatting: `bun fmt <your paths>` only; a bare `bun fmt` rewrites the repo. Oxlint ignores worktrees: lint with a copy of `.oxlintrc.json` without the `.worktrees` ignore, outside the repo.

## Review Focus

1. The backend restarts, or a dev backend runs, during an update: nobody starts a second installer, and the row shows it is updating. Pinned in 2.1 and 2.3.
2. An update command exits 0 and changes nothing: the row says so instead of claiming success. Pinned in 2.3.
3. The network is down when the list opens: the last good answer stays and nothing is wrongly marked current. Pinned in 1.3.
4. A stale resume or a sign-in failure starts on a downloaded SDK: the SDK is not marked bad. Pinned in 5.2.
5. A download is cut off or damaged: it is never loaded, now or after a restart. Pinned in 5.1.
