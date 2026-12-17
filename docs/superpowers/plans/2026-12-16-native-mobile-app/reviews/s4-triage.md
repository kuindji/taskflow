# Section 4 review triage

Base `a1bd709c`. Each finding was checked against the code before fixing.

## Round 1

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | A slow logout in `remove()` resets the stores after the owner switched to another machine | **Confirmed** (reset ran after the await) | `logout()` is called first (it disconnects at once), then `close()` and `resetStores()`, and only then the await. Test: deferred logout + `switchTo` |
| 2 | P2 | A new pairing link while Pair is showing keeps the old form | **Confirmed** (stack router updates params, state is mount-only) | `PairScreen` is keyed on the link's params |
| 3 | P2 | A startup revocation's navigator reset drops an unconfirmed pairing link | **Confirmed** | `navigation/pending-pair-link.ts` holds it until Pair succeeds or Back; `onReady` reopens it after a reset |
| 4 | P2 | A failed Keychain write still reports pairing success | **Confirmed** | `persist()` resolves false on a failed write; `pair()` waits for it, rolls the list back, and returns "Paired, but this device couldn't save it…". Test added |
| 5 | P3 | A reimported theme reusing a deleted import's id keeps the stale colours | **Confirmed** (backend can reuse ids) | `themeSelectionNeedsFetch`: a newly selected imported id refetches `THEMES_LIST`. Tests added |
