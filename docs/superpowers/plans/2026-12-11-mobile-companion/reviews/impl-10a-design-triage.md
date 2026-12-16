# Section 10a design review triage (Sol `gpt-6.2-sol`, 2026-12-16)

Review: `impl-10a-design-review.md`. No P0. All four findings checked against the code and accepted.

| # | Sev | Finding | Verdict | Fix (folded into `10a-interrupted-session-transcript.md`) |
|---|---|---|---|---|
| 1 | P1 | Snapshot reserves 32 B and history pages count items only; the WS response envelope pushes frames past 1 MiB. Non-numeric `limitBytes` skips the byte cutoff. | Confirmed (`buildSnapshot` `- 32`, `getHistoryPage` budget = items only, handler forwards `limitBytes` unchecked). Pre-existing on the live path too. | Shared helpers reserve a 4 KiB envelope allowance for snapshots and pages; `limitBytes` must be a finite positive number or falls back to the default. |
| 2 | P1 | Hydration keeps unresolved Claude commands `running`; cards hide "load full output" and the store refuses detail for running items, so the transcript cannot open retained output. | Confirmed (`hydrateFromPersistedLines` only fails running items for ACP; `SdkToolCallCard` + `isItemActivelyStreaming`). | The transcript projection (not the live state) settles any still-`running` item to `failed`, as resume reconciliation does ("Stopped after restart"). |
| 3 | P2 | History/detail requested during resume publication picks the transcript fallback, then the queued loader sees a live ref and errors. | Confirmed by reading `getHistoryPage` + resume phase 3. | When the loader rejects because the ref became live and a published live session now exists, the manager serves the request from the live session. |
| 4 | P2 | Read-only mode hides the dock, but inline plan approvals in the timeline can still respond while the view switches to read-only. | Confirmed (`SdkTimeline` gets `linkedPlanApprovals` + `onRespondPlanApproval`). | `readOnly` passes no plan approvals and no respond handler to the timeline. |
