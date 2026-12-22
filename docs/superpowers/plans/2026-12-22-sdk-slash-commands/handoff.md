# Handoff

## Status

- Spec approved by the owner on 2026-12-22.
- Plan written 2026-12-22. Codex review round 1: 11 findings, all confirmed and fixed. Round 2: 7 findings, all confirmed and fixed. A live probe corrected one: Codex sends no `thread/settings/updated` when nothing changed, so the review gate compares with the last reported settings instead of always waiting. Round 3: 5 findings, all confirmed and fixed; among them the sandbox check, which now compares the whole policy. Round 4: 2 findings, both confirmed and fixed. Round 5 (last change only): 3 findings, all caused by a special deadline for compact. The deadline is gone: compact waits like an ordinary `turn/start`. No round 6, since this removed code paths and added none.
- Section 1: done, commits `c986b4e7`..`5839d9d4`. Codex review, 4 rounds: 5 findings confirmed and fixed (closing session, unsendable names, Kimi names its parser misreads, Claude names listed twice, Kimi built-ins shadowed by a skill). One left as is: right after a Claude crash, while its process cleanup is pending, the list still answers; every prompt is refused then anyway.
- Section 2: done, commits `3778eea8`..`6973db04`. Codex review, 5 rounds: 15 findings, 12 confirmed and fixed, 3 declined (last point under From Section 2). Round 5 still found one real problem (a failed force stop left `/compact` waiting). It is fixed with a test in `6973db04`, but no reviewer has seen that fix, because the chain allows five rounds.
- Section 3: done, commits `f7afc568`..`8eb5b2c7`. Codex review, 5 rounds: 11 findings, 9 confirmed and fixed, 2 declined (last points under From Section 3). Round 5 covered all the code and led to no change.
- Section 4: done, commits `98f060d5`..`349eb38d`. Codex review, 3 rounds: 5 findings, 3 confirmed and fixed, 2 declined (last point under From Section 4). Round 3 was clear.
- Section 5: done, commits `202fa270`..`16f273a6`. Final Codex review of the whole branch, 3 rounds: 6 findings, 2 confirmed and fixed, 4 declined (last point under From Section 5). Round 3 was clear.

- Plan approved by the owner on 2026-12-22, to run as chained Taskflow sessions: Opus implements, Sol reviews.

**Next step:** none, the plan is done. Merging and releasing are the owner's to ask for.

## From Section 1

- `sdk/sdk-commands.ts` has `toSdkCommand`, `parseSlashCommand`, `isRootPathProse` and `isSendableCommandName` (false for blank names and names led by whitespace or a slash; filter Codex skill names with it). `COMMAND_DESCRIPTION_MAX` is not exported, because nothing else needs it.
- `SdkSessionManager.listCommands` also answers `SDK session not found` while the session is closing.
- A driver implements `listCommands` on its handle and just returns its current list; authorization and the closed/replaced checks are the manager's.
- Claude names listed twice show once, as the built-in. Kimi names its own slash parser would misread, and Kimi built-ins hidden by a skill of the same name, are left out.
- `FakeSdkHandle.commands` in `packages/backend/tests/fake-sdk.ts` sets what a fake session lists.

## From Section 2

- `sdk/codex-commands.ts` holds the pure parts: reading `skills/list`, building the command list, routing a typed prompt and comparing thread access. Its tests are in `codex-commands.test.ts`; the driver's are in the "CodexAppServerDriver commands" block.
- `SdkDriverHandle.steeringPaused?()` is new. While it is true (compact, review), the manager reports that the running turn can't be steered, and clients queue the message instead. Desktop and mobile already follow that field.
- `review/start` answers late, so it has no RPC timeout. The send stops waiting after `initTimeoutMs`; a later answer still counts. Until it comes, other prompts are refused with "Codex hasn't answered the last /review yet".
- While the skill list is not loaded, `/run the tests` and other text that starts like a root folder waits for the list too, because a skill can have that name. A known skill name wins over the root-folder rule.
- `/compact` also puts the chat's settings on the thread first, as the spec says; Task 2.3 left that out. A failed update does not stop it.
- After a settings update with an unclear result, the driver assumes Codex took the model and effort, so resetting them to a default Codex never named is refused, as after a normal turn.
- `fixtures/codex-schemas.json` was regenerated whole from Codex 0.179.0 (it was 0.177.3).
- Seen live: `thread/settings/updated` comes only when something changed, also for `turn/start` with changed settings, before its reply. `skills/changed` comes about 70 ms after `thread/start`.
- The finished driver has not run against a live Codex yet; Section 5 does that.
- Left as is after review: no Stop button before compact's turn starts (same as an ordinary message); a review or a queued review counts as "may have been sent" if Codex crashes at the moment of sending, although it was not.

## From Section 3

- `commands/slash-menu.ts` holds the menu rules. `core.ts` exports none of them yet: Section 4 adds `slashQuery`, `buildSlashMenu` and `applySlashPick`. `SdkCommandsState` is exported from the store file only.
- `commandsBySession[key]` is undefined until the first load. While loading again it keeps the old list with status `loading`; "Loading commands…" belongs to `loading` with an empty list. `loadCommands` never rejects and shares a request in flight.
- "Once per opening" means once each time the caret enters the first word. Filtering to no match and back doesn't ask again.
- The composer keeps the caret together with the text it was in, so a draft the host swaps in never opens the menu by itself. A selection closes it.
- A send, also a refused one, keeps the menu closed until the draft no longer starts with `/`.
- The key that picked or closed something is ignored while it is held, so a held Enter doesn't send and a held Escape doesn't interrupt.
- The tab pane clips, so the menu is in a portal. It uses `Popper` from `radix-ui/internal`, because a Radix Popover takes Escape from an input method that is still composing.
- `/co` highlights whichever of `/compact` and `/context` the agent lists first: equal matches keep the agent's order, as the spec says. `compact` is only first with nothing typed.
- Checked in headless Chrome with a throwaway page: focus, caret, scrolling, picking, Escape, and a short window. Not yet checked: the real app, an input method, a screen reader.
- Declined after review: a resumed session shows its previous list until the new one arrives (the spec asks for that); no new request after a filter without matches.

## From Section 4

- `session/SlashMenu.tsx` draws the menu, `session/Composer.tsx` holds its state. Rows have two lines: name and argument hint, then the description. VoiceOver reads the argument hint as the row's hint.
- The menu needs the input to have the focus, which the section didn't say: without Escape, hiding the keyboard is the way to close it. With a hardware keyboard it opens as usual.
- The caret comes from both the change and the selection event, because iOS sends no selection event when an edit leaves the offset in place. A pick sets the caret with `setSelection`.
- A send, also a refused one, keeps the menu closed until the draft no longer starts with `/`, as on desktop.
- On short screens the menu shrinks and the input stays above the keyboard. The feed is never smaller than the floating header, so the list starts below it. Checked with React Native's own Yoga, not on a screen: on 200 pt above the keyboard the list gets 54 pt, and none next to a six-line draft.
- `ChatFeed` already had `keyboardShouldPersistTaps="handled"`, and the composer is not inside it.
- Nothing has run in a simulator yet. Look at: the caret after picking in front of existing text (`/com| keep the plan`), a tap keeping the keyboard, landscape on iPhone, a large text size, and how fast `/` opens with Claude's 160 or so commands, because the list is not virtualized.
- Declined after review: closing the menu when only the software keyboard hides (it would break hardware keyboards); remembering a refused send across a switch to another chat.

## From Section 5

- Live, all as the plan asks: Claude `/compact` (86k to 19k tokens) and a skill; Codex `/compact` as the first message and later (47k to 24k), `/review` shown once, a second one stopped in under a second, a skill, `/nope` refused; a message sent with Steer during a review waited in the queue; OpenCode lists only `compact`; Antigravity lists 23 commands.
- Access: after full access was changed to read-only, Codex reported the read-only policy before `review/start` was sent, 7 seconds before the review's first command.
- Kimi: tests only, the CLI is logged out.
- Fixed here: `/COMPACT` + Enter completes to `/compact` (Codex refused it as typed); a Kimi `skill:deploy` also answers to `/deploy` on the first Enter; on the phone a long argument hint no longer cuts the command's name.
- Screens checked: desktop in Chrome (dark, light, narrow, short, keyboard, during a turn), iPhone and iPad (keyboard stays, scrolling, picking before existing text, large text, during a turn). Screenshots are on TSK-34. Not checked: packaged Electron, an input method, a screen reader.
- Known limit: in iPhone landscape with the keyboard up, the split view leaves the menu about 24 pt, so little more than its heading shows. Typing a command still works.
- In the Catppuccin Mocha theme the descriptions are faint on desktop. That is the theme's own muted colour.
- Declined after review: a queued `/review` that Codex answers after more than 20 seconds stays queued as possibly sent (on purpose, the user can remove it); `/compact` waits if Codex dies between accepting and starting it and the cleanup fails too (Force Stop frees it; releasing it at process exit was tried and reverted, because it can beat a finished compact's last messages); a Kimi short name directly followed by a line break fails, as it does without the menu.

## Facts

- Component tests need the DOM preload from the root `bunfig.toml`: run them from the worktree root, or every one fails.
- Two mobile tests fail without this work, the same on `f52722c9`: `ChatFeed.test.tsx` "keeps expanded full-screen modal open…" and `HtmlRender.test.tsx` "shows title and expand button…". Both still fail after Section 4.

- Backend tests that fail without this work: `flow-runner.test.ts` "pauses and marks the action failed if session launch fails"; `stdio-bridge.test.ts` "bridge subcommand exchanges messages" when run from `packages/backend` (passes from the repo root); `platform.test.ts` "starts and stops an isolated backend" about 1 run in 6, a race between the port file and the SIGTERM handler. On a busy Mac also `wiki-index.test.ts` and `file-watcher.test.ts` (late file events, also when run alone), and now and then a 5-second timeout elsewhere.
- The full backend suite takes about 3 minutes in one process. Four parallel processes next to a Codex review overload the Mac and cause 5-second timeouts; use two.
- Codex message order for compact, review, stop and skills was recorded live; it is at the top of Section 2.
- `oxlint` does nothing in a worktree. From the worktree root: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json && bunx oxlint -c .oxlintrc.tmp.json <files>; rm .oxlintrc.tmp.json`
- `mock.module` leaks between test files: run React component tests one file per process.
- Sandboxed dev backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Out of scope, not checked further: ordinary Codex turns pick the approvals reviewer from the chat's own setting only, so a resumed session with an inherited `on-request` policy may leave Codex's account reviewer in charge. `/review` handles it; ordinary turns are unchanged.
- A driver exit (`onExit`, also after force stop) removes the session and deletes its transcript. Never use it as error recovery.
- Kimi is logged out on this Mac.
- Never bring an app to the front while testing. One simulator at a time.
- Run independent checks in parallel in one call.
- Another plan (provider limits and main tabs) is being built on `main` and touches mobile files; expect a merge there.

## Log
