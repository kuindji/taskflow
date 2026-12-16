# Section 9 review triage (round 1, `gpt-6.2-sol`, base `60766c07`)

| # | Sev | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Rapid tab switch: new transport per mount lets the stale cleanup unsubscribe the remounted subscription | Confirmed (store compares transports by identity; deferred unsubscribe after in-flight subscribe) | `desktopSdkTransport(backendId)` caches one transport per machine. Test: delayed first subscribe + remount sends no later unsubscribe |
| 2 | P2 | Open Diff sends project-relative path; backend resolves from the Git root (nested project) | Confirmed (`handlers/git.ts` `resolveRepoRoot`) | Focus request carries the absolute path; `ChangesPane` matches it to the status entry's `absolutePath` and diffs that entry's root-relative `path`. Test: project in repo subfolder |
| 3 | P2 | Interrupted session hides persisted transcript | Confirmed gap, deferred | Backend `SDK_SESSION_SUBSCRIBE` serves live sessions only; no read-only transcript path exists. Desktop mirrors mobile (banner + Resume/Close; transcript returns on resume). Recorded as a deviation for the owner |
| 4 | P2 | Closed SDK sessions stay in the shared store | Confirmed | `useSdkSessionStore.forgetSession(backendId, sessionId)` (shares eviction with `clearBackend`), called on `MSG.SESSION_EXITED`. Test |
| 5 | P2 | Escape during IME composition interrupts | Confirmed | `!event.nativeEvent.isComposing` guard. Test |
| 6 | P3 | `../README.md` links do nothing | Confirmed (`resolveWithin` rejects outside paths) | `resolveFrom` in `path-flavour.ts` (normalizes against the session cwd). Unit + pane test |

All new tests verified red against the unfixed code by mutation.

# Round 2 (`impl-9-review-2.md`)

| # | Sev | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P1 | Escape escalates to Force Stop after the delay (or on key repeat) | Confirmed (composer test recorded `false`, `true`) | Escape sends one soft interrupt per turn, ignores repeats and an interrupt in progress; Force Stop stays button-only. `SdkComposer.test.tsx` |
| 2 | P2 | Interrupted transcript not shown | Repeat of round 1 #3 | Deferred (no backend read path); owner decision |
| 3 | P2 | Moved session: Open Diff resolves against the original checkout, Changes shows the destination's | Confirmed edge, declined | Changes shows the workspace checkout by design; a moved session's file there is not found, so the tab opens without a selection (no wrong diff). Not worth a per-request checkout override |
| 4 | P2 | Stale status drops the focus request | Confirmed | On a miss, `ChangesPane` refreshes status once before clearing. Pane test with a file missing from the first status |

# Round 3 (`impl-9-review-3.md`) — 0 P0/P1; loop stopped (only P2 edge cases remain)

| # | Sev | Finding | Verdict | Action |
|---|---|---|---|---|
| 1 | P2 | Interrupted transcript not shown | Repeat of round 1 #3 | Deferred; owner decision |
| 2 | P2 | A stale status reply already in flight clears the focus request before its own refresh returns | Confirmed | Focus handling awaits its own `fetchStatus()` (now returns the status) and decides the miss on that reply only. Pane test with a held refresh + stale background refresh |
| 3 | P2 | Rename reported by its source path finds no entry | Confirmed | `findFocusEntry` also matches `previousPath`, resolved from the entry's Git root via `resolveFrom` (Windows-safe). Test |
| 4 | P2 | Staged toggle left selected hides the agent's unstaged edit | Confirmed | `showDiff(match.path, match.staged)`, unstaged entries matched first. Test |
