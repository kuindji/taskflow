# Handoff: native mobile app (TSK-11 Stage 3)

This is the only state carried between sessions, so keep it short. Each session updates:

- its status row
- the facts the next section needs
- **Next step**

Index: `index.md`. Spec: `docs/superpowers/specs/2026-12-16-native-mobile-app-design.md`. Chain protocol: `chain.md`. TaskTray: `TSK-11`. Stage 1–2 history: `../2026-12-11-mobile-companion/handoff.md`; read it only for a fact this file points to.

## Next step

**Owner approval of the plan.** No code before it. Ask the owner which execution approach to use. Then Section 1, in a fresh thread (see `chain.md`).

Points for the owner to confirm (see `index.md` → Decisions):
- Code highlighting uses `prismjs` in theme colours instead of t3code's `t3-highlights`, because `t3-highlights` can't follow Taskflow themes. This departs from the spec's stated preference.
- No server-side WebSocket compression in v1.
- The PWA is removed in Section 1, before the native spike.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Brainstorm, spec, previews | done (owner approved 2026-12-16) | 9d377a9a, 71abe614..eac4827b |
| – | Plan | written | 1c3c0b00 |
| – | Plan review (`gpt-6.2-sol`) | done: 8 rounds (R1: 3 blockers, 17 majors, 3 minors → R8: 0 blockers, 5 majors, all folded; the R8 fixes are not re-reviewed). Triage in `reviews/plan-round-*-triage.md` | 9ae3a890..aa68c78b |
| 1 | Mobile core, session-ui core, PWA removal | – | – |
| 2 | Backend and desktop protocol changes | – | – |
| 3 | Expo scaffold and toolchain gate | – | – |
| 4 | Connection, pairing, saved machines | – | – |
| 5 | Sidebar and layout | – | – |
| 6 | Sessions | – | – |
| 7 | Alerts, release, on-device checks (owner gate) | – | – |

## Owner decisions (2026-12-16)

- **Connection:** Tailscale + one-time pairing, token in the Keychain. Desktop → desktop stays on the SSH tunnel.
- **Scope:** sidebar and sessions only, with git state but no git actions.
  - Not included: files, diffs, read-aloud, PRs, browser, workflows, usage, sharing, cloud, push notifications.
  - The terminal view can wait.
- **Machines:** one machine at a time. Every machine is paired from its own Settings screen.
- **Build:** a new Expo app over Taskflow's client logic.
- **Look:** closer to desktop Taskflow. Approved preview: `previews/claude/` v2, at `c5dd3e9d`.
  - Tasks are the unit, and agent pills are the attention signal.
  - The iPhone expands one task at a time.
  - The iPad shows the workspace header and tab bar.
  - Projects are workspaces.
  - No subtasks.
  - Task titles align with the project name.

## Facts for the next step

- **Worktree `bun install`:** it needs a temporary `.worktrees/@kuindji` symlink (pen-icons `file:` path). Afterwards, remove the symlink and keep the pen-icons entry in `node_modules/.bun`. See the old handoff's "Worktree pen-icons quirk".
- **Tests:** run UI tests from the repo root, one file at a time (`mock.module` leaks between files).
- **Dev backend sandbox:** use real `HOME` plus `TASKFLOW_CONFIG_DIR=<scratch>` plus `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`, so agent CLIs stay logged in. Seed over the WS API.
- **t3code clone** at the pinned commit `8f52da1d`: re-clone it into the session scratchpad when a section needs it (`git clone https://github.com/pingdotgg/t3code` then `git checkout 8f52da1d59d9f786251ff0bb2812e632a41fcfde`).
- **PWA sources:** they disappear in Section 1 Task 6. Read them afterwards with `git show eac4827b:packages/mobile/src/...`.
