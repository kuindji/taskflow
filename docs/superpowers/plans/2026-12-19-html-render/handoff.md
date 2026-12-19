# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

**Plan review, round 1** (Sol, `chain.md` → Plan review). Then fold confirmed fixes and repeat until no confirmed blocker or major remains, then stop for the owner's go.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec | done, owner-approved 2026-12-19 | c15ba37b, 123b2f32 |
| – | Plan | written 2026-12-19 | 56103545, bc8ed101 |
| – | Plan review | – | – |
| 1 | Shared contracts and page assets | – | – |
| 2 | Backend render store, publish, serving | – | – |
| 3 | MCP endpoint, drivers, live check (gate) | – | – |
| 4 | Headless Chrome, preview, measurement | – | – |
| 5 | Desktop | – | – |
| 6 | Phone and iPad (6.4 by Opus) | – | – |
| 7 | Verification and final review (Opus) | – | – |

## Facts for every section

- **Worktree is shared** with other sessions on `task/mobile-companion-app-plan`. Stage by explicit path. Never `git add -A`, stash, reset, `checkout .`, rebase, amend others' commits, or push. No commit trailers. The owner said not to merge the branch.
- **t3code clone** at `6e8a3394`, for read-only use: `/private/tmp/claude-501/-Users-kuindji-Projects-taskflow--worktrees-mobile-companion-app-plan/b364bfd8-5beb-4e65-8eda-098f3816e2d6/scratchpad/t3code`. If it's gone: `git clone --depth 1 https://github.com/pingdotgg/t3code` into your scratchpad and check that `git log -1` is `6e8a3394` (else `git fetch --depth 1 origin 6e8a3394 && git checkout 6e8a3394`).
- **Tests:**
  - UI and mobile tests run from the repo root, one file at a time (`mock.module` leaks).
  - Backend: `bun test <file>`.
  - Lint: oxlint ignores worktrees, so lint with a config copy (memory: "Oxlint ignores worktrees").
  - Format: `bun fmt <your files>` only.
- **Dev backend sandbox, simulator and device recipes:** `../2026-12-16-native-mobile-app/handoff.md` (Sections 3–7 facts) and chat-media `../2026-12-18-chat-media/handoff.md` (Section 8 and 11 facts).
- **TSK-20 media plumbing this builds on:** `../2026-12-18-chat-media/handoff.md` → "Facts from Sections 1–2".

## Facts from sections

(none yet)
