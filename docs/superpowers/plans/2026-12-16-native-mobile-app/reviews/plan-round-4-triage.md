# Plan review round 4: triage

Round 3 fixes resolved, except R2-01's ordering.

| ID | Verdict | Evidence | Fix |
|---|---|---|---|
| R2-01 | Confirmed | `MobileAccessSection.test.tsx` still holds `/mobile/pair#` until §2 T5. | §2 T2 scans `packages/backend` only; T5 scans all packages. |
| R4-01 | Confirmed | Desktop `SdkComposer` renders Send beside Interrupt; the preview says "Queue a message". | §6: Send is separate; the draft clears only on success; a send error is shown. |
| R4-02 | Confirmed | The Step 3 order included retry in the reset sequence. | §4: `retry()` keeps the scope and stores (tested). §1: `retry()` keeps `hasConnectedBefore` so `onReconnect` fires. |
| R4-03 | Confirmed | The PWA reloads archived tasks after recovery (`WorkspaceScreen.tsx` ~line 185). | §5: upsert the returned task, reload archived, plus a model test. |
| R4-04 | Confirmed | `initializing` is broadcast at publication (~line 2416), so pre-publication output transitions get dropped. | §2 T3: send the current tracker status to mobile at publication. Test added. |
| R4-05 | Confirmed | The backend rejects Resume without `nativeSessionId`; desktop `resumeAvailable` (`session-sync.ts` ~line 54). | §6: Resume shows only when available, plus an in-flight state and an inline error. |
