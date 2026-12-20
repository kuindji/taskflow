# Section 7: Verification and final review

**Implementer:** Opus (device steps and the final review). Fixes found here go back to Neon with a failing test, unless they're one-liners.

## Tasks

### Task 7.1: Whole-feature checks

- [ ] **Step 1:** From a clean dev sandbox, each installed in-scope agent (Claude, Codex and Antigravity, per the owner's 2026-12-20 scope update; Kimi/OpenCode deferred) previews and then renders a page. For each, record in `handoff.md`:
  - the preview thumbnail is on its tool row;
  - the page shows after the work group on desktop and on the phone;
  - no approval prompt appeared.
- [ ] **Step 2:** Restart the sandbox backend and reopen the session. The pages are still there (**Review Focus 3**).
- [ ] **Step 3:** Delete the session. Its `html/` folder is gone from the media store.
- [ ] **Step 4:** Compatibility, **both directions on each client**:
  - Old mobile → new backend: the current TestFlight app (no `react-native-webview`) shows the render as an ordinary tool row and doesn't crash.
  - New mobile → old backend: the dev build against a backend at the commit before Section 1 shows no render rows, mints no render URLs, and has no errors.
  - Old desktop → new backend: a desktop build from the commit before Section 1 against this backend shows the render as an ordinary tool row.
  - New desktop → old backend: shows no frames and no errors.
- [ ] **Step 5:** Host and connection matrix. Record each cell in `handoff.md` as passed, failed or **unverified** (with why); unverified cells go to the owner at Task 7.3, never silently dropped:

  | Client | Loopback | SSH tunnel | Tailnet |
  |---|---|---|---|
  | Electron (packaged-style) | ✓ required | if a second machine is available | – |
  | Browser build | ✓ required | if a second machine is available | – |
  | iPhone | – | – | ✓ required |
  | iPad | – | – | ✓ required |

  Each passed cell shows the page live, full screen works, and the Section 5 network fixture matches the expectations for the owner's CSP decision (with the fetch directives: `http:`/`ws:` blocked, the CDN script runs, `https:` private hosts not blocked by policy, recorded as the known residual).
- [ ] **Step 6:** Run every test file the sections touched (one file per `bun test` run for UI and mobile), `bun run typecheck`, lint with the config copy in `handoff.md` (oxlint ignores worktrees), `bun run html-render:generate --check`.

### Task 7.2: Final review

- [ ] **Step 1:** Sol reviews the whole range, base = the commit before Section 1. The chat-media recipe applies: commits are interleaved with other sessions', so dump `git show <sha>…` for this feature's commits to a diff file and use `codex exec` (Mode B) with `--add-dir`. Frame it as a feature correctness review, say "no web search", and never use the words "authorization", "security" or "resource cap" as focus words (content-filter cut-offs, per chat-media `handoff.md`).
- [ ] **Step 2:** Triage in `reviews/final-triage.md`, fix confirmed findings test-first, and re-check.

### Task 7.3: Owner gate

- [ ] **Step 1:** Ask the owner whether to upload a TestFlight build now (`LANG=en_US.UTF-8 bun run --cwd packages/mobile ios:testflight`), listing any unverified matrix cells from Task 7.1. Upload only on a yes.
- [ ] **Step 2:** Update `handoff.md` (status, owner checks left), TaskTray, and memory. The chain stops here.
