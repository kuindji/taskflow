# Section 11: verification and final review

### Task 11.1: automated checks

- [ ] `bun run typecheck` (root), `bun run lint`; failures in files this plan didn't touch belong to other sessions: note them, don't fix.
- [ ] Every test file this plan added or changed, one file at a time from the repo root.

### Task 11.2: sandbox backend and seed

Recipe: native-app handoff "Facts for the next step" (real `HOME`, `TASKFLOW_CONFIG_DIR=<scratch>`, `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`, seed over WS). Seed one Claude SDK session whose transcript contains: a reply with `![](/tmp/tsk20/a.png)`, `![](rel/b.png)` (file in the session cwd), `![](https://…)` (a stable public PNG), `[link](/tmp/tsk20/c.png)`, `![](/tmp/tsk20/clip.mp4)`; a Read of an image; an MCP tool result with a screenshot (e.g. a Playwright screenshot); a user message with two attached images. Create the fixtures with a script under the scratchpad.

### Task 11.3: desktop

Vite on a spare port against the sandbox (`TASKFLOW_UI_ORIGINS`), Playwright or the preview browser:
- every item from 11.2 renders; the lightbox opens from an image and from the link; ←/→ moves within the message only; zoom with click and keys; Copy image and Save image work in the Electron build (copy is checked once there).
- Review Focus 2: set the sandbox `MEDIA_LIMITS.urlTtlMs` override (a test-only env, or wait) and confirm images re-mint.
- Review Focus 3: point a desktop at a backend from `main` (no media route) → placeholders, no request loop (watch the WS log).

### Task 11.4: iOS simulator (one simulator, shut down afterwards)

Dev build on one simulator, pair with the sandbox (`scripts/dev-pair.ts`). Check every item from 11.2, the viewer (paging, zoom, swipe down, Save to Photos permission, Share sheet), a video, attaching two sample photos. Screenshots to the scratchpad; delete the simulator, `ios/build` DerivedData, Metro, Vite and the sandbox afterwards.

### Task 11.5: final review

- [ ] Sol review of the whole change (`codex-review` skill, `codex exec review --base <first TSK-20 commit>^ -m gpt-6.2-sol -c sandbox_mode=read-only`, background). Verify findings yourself; fix confirmed ones; repeat until clean or minor only. Triage in `reviews/final-triage.md`.
- [ ] Update `handoff.md`, TaskTray TSK-20 handoff, and leave the task `in-review` (not done). Owner checks to list: the iPhone over Tailscale, Copy image on the Electron build, TestFlight upload after the owner agrees (new native modules need a new build).
