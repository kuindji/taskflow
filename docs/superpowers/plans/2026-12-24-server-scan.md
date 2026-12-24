# Server Scan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Taskflow finds the servers its agents started by itself, and agents no longer register them.

**Architecture:** Pure functions turn a process table, process arguments and listening ports into servers and "server commands". `DevServerService` runs that scan on a timer and keeps the interface its three users need (popover, chat status, restart). Registration is removed first, so every section leaves a green build.

**Tech Stack:** Bun (`bun:ffi`, `sysctl`), `lsof`, TypeScript, React + Zustand.

**Spec:** `docs/superpowers/specs/2026-12-24-server-scan-design.md`

## Sections

Each file is the handoff for its section. Read this index, the spec and that one file. Do them in order.

1. [Reading and judging processes](2026-12-24-server-scan/01-scan.md): new files only
2. [Removing registration](2026-12-24-server-scan/02-remove-registration.md)
3. [Service, wiring and popover](2026-12-24-server-scan/03-service-ui.md)
4. [Check on real agents](2026-12-24-server-scan/04-verify.md)

## Global Constraints

- `bun` only. No `as any`. No export that nothing uses. No Co-Authored-By in commits. Don't push.
- macOS only: `process.platform !== "darwin"` gives an empty list and never starts `lsof`.
- Settle time 15 000 ms. Scan interval 10 000 ms.
- Never log, send or store a process's environment or its options. Only `TASKFLOW_SESSION_ID`, `TASKFLOW_TASK_ID` and `TASKFLOW_PROJECT_ID` are read from an environment.
- The environment and arguments of a process never appear in an error message or a log line.
- Reviews: a separate Opus agent, not Codex (owner's decision for this work).
- Paths below are relative to `packages/`. Format only your own files with `bun fmt <paths>`. Run UI component tests one file at a time.
- Other agents run on this machine. Tests and checks stop only processes they started.

## Accepted

- After Taskflow restarts, a server left over from a closed terminal in the master workspace isn't listed: nothing records whose it was.
- A process an MCP server starts in its own group can be listed.
- A foreground command that holds a server can take a background command off while its turn runs. The status is "working" then anyway.
- Old `dev-servers-*.json` files and the old CLI doc stay on disk unless Section 4 removes them. Nothing reads them.

## Plan review log

- Round 1 (Opus, 2026-12-24): 1 blocker, 4 major, 6 minor; all folded in.
- Round 2 (Opus, 2026-12-24): no blocker, 5 major, 8 minor; all folded in. The reviewer saw no need for another full round.

## Review Focus

1. A server started by `zsh -c` whose own environment is hidden (Apple binary): still belongs to the chat. Section 1.
2. `bun run dev 2>&1 | tee log`: the chat counts as finished. Section 1.
3. A test runner or script that starts a server: the chat keeps waiting, and Stop on that server doesn't end the tests. Section 1.
4. `lsof` fails or times out once: the list and the chat status don't flicker. Section 3.
5. A remote machine still runs the old Taskflow and sends entries without `ports`: the popover leaves them out and doesn't crash. Section 3.
