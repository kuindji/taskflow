# Handoff: live pages in chat (`html_render`)

The only state carried between sessions. Keep it short. Each session updates its status row, the facts the next section needs, and **Next step**.

Index: `../2026-12-19-html-render.md`. Spec: `docs/superpowers/specs/2026-12-19-html-render-design.md`. Chain protocol and implementers: `chain.md`.

## Next step

**Plan review, round 2** (Sol, `chain.md` → Plan review). Round 1 (`reviews/plan-round-1.md`, triage `reviews/plan-round-1-triage.md`) confirmed 5 blockers, 10 majors and 3 minors; all are folded into the section files. Round 2 checks the folded plan; fold confirmed fixes and repeat until no confirmed blocker or major remains, then stop for the owner's go.

**Owner decisions waiting for plan approval** (from round 1; the plan assumes the first option):
1. Page CSP gains fetch directives (`default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action https:`) so a page can't reach `http:`/`ws:` hosts (LAN, loopback, Tailnet IPs) through the client. Alternative: keep t3code's sandbox-only header and narrow the spec's anti-goal. On a yes, also update the spec's Anti-goals and Serving lines to the new header.
2. Spec line 40 now says Escape needs only frame focus (as t3code); links and images still need user activation.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec | done, owner-approved 2026-12-19 | c15ba37b, 123b2f32 |
| – | Plan | written 2026-12-19 | 56103545, bc8ed101 |
| – | Plan review | round 1 done (5 B, 10 M, 3 m, all confirmed and folded); round 2 next | – |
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
  - UI and mobile tests run from the repo root, one file per `bun test` run (`mock.module` leaks).
  - Backend: `bun test <file>`.
  - **Lint:** `.oxlintrc.json` ignores `**/.worktrees/`, so plain `bun run lint` / `bunx oxlint` checks nothing here. Use a copy: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.hr.json && bunx oxlint -c .oxlintrc.hr.json <files>; rm .oxlintrc.hr.json`.
  - Format: `bun fmt <your files>` only.
- **Dev backend sandbox:** real `HOME` (so agent CLIs stay logged in) plus `TASKFLOW_CONFIG_DIR=<scratch>` plus `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`; seed over the WS API. Never a fake `HOME`.
- **Simulator and device recipes:** `../2026-12-16-native-mobile-app/handoff.md` (Sections 3–7 facts) and chat-media `../2026-12-18-chat-media/handoff.md` (Section 8 and 11 facts).
- **TSK-20 media plumbing this builds on:** `../2026-12-18-chat-media/handoff.md` → "Facts from Sections 1–2".

## Facts from sections

(none yet)
