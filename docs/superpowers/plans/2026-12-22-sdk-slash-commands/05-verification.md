# Section 5: Verification

Fix anything found with a failing test first. Use the sandboxed backend from `handoff.md`, never the owner's real data.

### Task 5.1: All checks

- [ ] Run in one call, in parallel, each with its own output file: `bun test` in `packages/backend`, `packages/shared`, `packages/session-ui` (component tests one file per process, at most four at once) and `packages/mobile`; `bun run typecheck`; lint and `bun fmt --check` on changed files.
- [ ] Compare any failure with `main` before calling it old.

### Task 5.2: Live agents

Throwaway git repo with one small uncommitted change; low effort where possible; agents in parallel, one session each.

- [ ] Claude: menu lists commands and skills; `/compact` picked from the menu compacts and the context size drops; one skill runs.
- [ ] Codex: `/compact`, also as the first message; `/review` ends with the review shown once and the chat idle; a second `/review` stopped midway stops within a few seconds; one skill runs and shows the typed text; `/nope` is refused with the exact copy.
- [ ] Codex access: start with full access, switch to read-only, send `/review`, and confirm that the `thread/settings/updated` notification shows the read-only policy before the review's first command.
- [ ] Codex context size after `/compact` drops on a chat of some length.
- [ ] Codex: a plain message sent during a review with the Steer preference waits in the queue and is sent afterwards; steering still works on the next ordinary turn.
- [ ] OpenCode shows only `/compact`. Antigravity lists its commands.
- [ ] Kimi: only if the owner has logged in. Otherwise write "tests only" in the handoff.

### Task 5.3: Screens

- [ ] Desktop UI in a browser against the sandboxed backend: menu over a long chat, in a narrow split pane, light and dark theme, long descriptions, keyboard use.
- [ ] iOS simulator, iPhone then iPad, one at a time: menu above the keyboard, scrolling, tapping a row keeps the keyboard, menu while a turn runs. Shut the simulator down afterwards.
- [ ] Save screenshots, look at each, and attach the useful ones to TSK-34.

### Task 5.4: Final review

- [ ] Codex review of the whole branch diff, per `chain.md`; verify and fix.
- [ ] Remove temporary builds, sandbox data and screenshots that are not attached.
- [ ] Update the handoff, set TSK-34 to `in-review`, and report to the owner. Merging and releasing are theirs to ask for.
