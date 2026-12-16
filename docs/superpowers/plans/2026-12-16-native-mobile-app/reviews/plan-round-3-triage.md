# Plan review round 3: triage

Sol marked every round 2 fix resolved except R2-01 and R2-05 (partial). B03 and M04 stay closed as deliberate decisions.

| ID | Verdict | Evidence | Fix |
|---|---|---|---|
| R2-01 | Confirmed | §2 T2 owns `/mobile/pair#`, and §1's negative test names `/mobile/`. | §1 T6 drops that grep. §2 T2 greps for `/mobile/pair#`. |
| R2-05 | Confirmed (minor) | `loadItemDetail` returns early for active items (`sdk-session-store.ts` ~line 1300). | §6: `outputActions` with a running-command note. Tests added. |
| R3-01 | Confirmed | The backend consumes the code on the first exchange, and the camera fires repeatedly. | §4: duplicate `pair()` calls share one exchange; scanning pauses. Test added. |
| R3-02 | Confirmed | The PWA uses bare `/api/mobile/auth/status` and `/api/mobile/auth/logout` paths (`mobile-client.ts` ~lines 350 and 596). | §1 T2: absolute URLs from `target.origin`, tested. §4: a Remove check against the sandbox device list. |
| R3-03 | Confirmed | The entry file, registration and TS dev deps weren't stated. | §3 T1. |
| R3-04 | Confirmed | `loadTranscript` records an error, and only the live subscription resyncs. | §6: `shouldReloadTranscript`, Retry, and a reload on the gated reconnect. |
| R3-05 | Confirmed | Desktop shows `snapshotMeta.error` (`SdkSessionView` ~line 334). | §6: `sessionErrorText` banner. Test added. |
| R3-06 | Confirmed | The desktop selects a theme right after importing it (`theme-store.ts` `applyImportResponse`). | §4: `needsThemeRefetch` plus a guarded refetch. |
| R3-07 | Confirmed | The fixture lacked `openedKind`. | §7 T1 test fixed. |
