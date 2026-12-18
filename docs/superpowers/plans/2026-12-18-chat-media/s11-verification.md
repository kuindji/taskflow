# Section 11: verification and final review

### Task 11.1: automated checks

- [ ] `bun run typecheck` (root) and `bun run lint`. Failures in files this plan didn't touch belong to other sessions: note them, don't fix.
- [ ] Every test file this plan added or changed, one file at a time from the repo root.
- [ ] Provider-level integration tests through the **real adapters**: fake Claude SDK messages for the Claude driver, scripted JSON-RPC peers for Codex and ACP (the way the existing driver tests script them): a tool result with a screenshot, a Read of an image, a Codex generated image, and a prompt with an attachment (asserting the encoded image block the peer received). Manager-level tests on `packages/backend/tests/fake-sdk.ts` cover replay after restart, history pages, a mint + GET for every image, and store removal on session deletion.

### Task 11.2: live sandbox with real agents

Recipe: native-app handoff "Facts for the next step" (real `HOME`, `TASKFLOW_CONFIG_DIR=<scratch>`, `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`). Fixtures in a sibling dir **outside** `TASKFLOW_CONFIG_DIR` and the data dir (e.g. `<scratch>/fixtures/tsk20/`), plus one PNG inside the config dir as a negative case (must not mint): `a.png`, `b.svg`, `clip.mp4`, `tone.m4a`, `name with space #1.png`, and `rel/c.png` inside a seeded project. Drive real sessions over the WS API:
- Claude: "Read `<scratch>/fixtures/tsk20/a.png`, then reply with markdown embedding a.png, rel/c.png, b.svg, clip.mp4, tone.m4a, a public https PNG, the file with a space and `#` (percent-encoded), and a plain link to a.png."
- Claude with the Playwright MCP: take a screenshot (tool-output image).
- Codex: "Generate an image of a red square" (generated image), and view an image (`imageView`).
- A prompt with two attached images through the real upload route.

### Task 11.3: desktop

- Vite against the sandbox (`TASKFLOW_UI_ORIGINS`), Playwright or the preview browser: every item from 11.2 renders; lightbox from an image and from the link; ←/→ stays within the message; zoom by click and keys; Copy image, Save image; composer paste and drop.
- Review Focus 2: run the sandbox with a test-only env `TASKFLOW_MEDIA_URL_TTL_MS=120000` (read in Section 2's `index.ts` wiring, only when `TASKFLOW_DEV=1`) and leave a chat idle for 3 min: images stay, and the WS log shows about one re-mint per image per minute, no more.
- Review Focus 3: attach the desktop to a backend built from `main` (no media capability): placeholders and no request loop (watch the WS log).
- Packaged Electron (`electron` build, `loadFile`): Copy image, Save image and an upload against the local backend and against an SSH-attached backend.

### Task 11.4: iOS

- One simulator (dev build), paired with the sandbox (`scripts/dev-pair.ts`): every item from 11.2; viewer paging, zoom, swipe down, Save to Photos permission, Share sheet; video; audio; attaching two sample photos. Shut down and delete the simulator, `ios/build`, Metro, Vite and the sandbox afterwards.
- iPhone 15 Pro over Tailscale (Release build via `ios:device`, driven with agent-device per the global instructions): one chat with a local image, the viewer, and a revoked pairing replaying an old URL (404).

### Task 11.5: final review

- [ ] Sol review of the whole change (`codex-review` skill, Mode A: `codex exec review --base <first TSK-20 commit>^ -m gpt-6.2-sol -c sandbox_mode=read-only`, background). Verify findings yourself; fix confirmed ones; repeat until clean or minor only. Triage in `reviews/final-triage.md`.
- [ ] Update `handoff.md` and the TaskTray TSK-20 handoff; leave the task `in-review`. Owner checks: Copy image on their Electron build, the TestFlight upload once they agree (new native modules need a new build).
