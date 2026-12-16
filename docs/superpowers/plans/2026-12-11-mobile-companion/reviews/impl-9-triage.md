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
