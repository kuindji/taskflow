# Section 7: Verification and final review

**Implementer:** Opus (device steps and the final review). Fixes found here go back to Neon with a failing test, unless they're one-liners.

## Tasks

### Task 7.1: Whole-feature checks

- [ ] **Step 1:** From a clean dev sandbox, an agent of each installed family (Claude, Codex, and each ACP agent that passed Section 3's live check) previews and then renders a page. For each, record in `handoff.md`:
  - the preview thumbnail is on its tool row;
  - the page shows after the work group on desktop and on the phone;
  - no approval prompt appeared.
- [ ] **Step 2:** Restart the sandbox backend and reopen the session. The pages are still there (**Review Focus 3**).
- [ ] **Step 3:** Delete the session. Its `html/` folder is gone from the media store.
- [ ] **Step 4:** Old-client compatibility:
  - The current TestFlight app (no `react-native-webview`) against this backend shows the render as an ordinary tool row and doesn't crash.
  - The desktop attached to a backend at the commit before Section 1 shows no frames and no errors.
- [ ] **Step 5:** Run every test file the sections touched, `bun run typecheck`, `bun run lint`, `bun run html-render:generate --check`.

### Task 7.2: Final review

- [ ] **Step 1:** Sol reviews the whole range, base = the commit before Section 1. The chat-media recipe applies: commits are interleaved with other sessions', so dump `git show <sha>…` for this feature's commits to a diff file and use `codex exec` (Mode B) with `--add-dir`. Frame it as a feature correctness review, say "no web search", and never use the words "authorization", "security" or "resource cap" as focus words (content-filter cut-offs, per chat-media `handoff.md`).
- [ ] **Step 2:** Triage in `reviews/final-triage.md`, fix confirmed findings test-first, and re-check.

### Task 7.3: Owner gate

- [ ] **Step 1:** Ask the owner whether to upload a TestFlight build now (`LANG=en_US.UTF-8 bun run --cwd packages/mobile ios:testflight`). Upload only on a yes.
- [ ] **Step 2:** Update `handoff.md` (status, owner checks left), TaskTray, and memory. The chain stops here.
