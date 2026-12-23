# Handoff: Attention screen (TSK-65)

**Status:** plan approved by the owner 2026-12-23. Section 1 implemented (f9dd94e5, 43d1af52, ad9dc99a), not reviewed yet. **Next step:** review Section 1, once the owner has said who "Neon" is (see `chain.md`), then Section 2.

Read the plan index, then only your section's file, then the parts of the spec it covers. Line numbers drift; go by names.

## Facts

- The owner decided: SDK chats only, everywhere (2026-12-23); each app builds the list and the backend adds times (approach A).
- The phone never clears a CLI session's `attention`, which is why CLI sessions would have filled the list. Out of scope.
- `input` is never sent on the wire. It is derived from the pending count by `displaySessionStatus`.
- A visit clears an outcome only on the backend; its status event then updates every client.
- Lint checks nothing inside a worktree. Use a copy: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json; bunx oxlint -c .oxlintrc.tmp.json <paths>; rm .oxlintrc.tmp.json`.
- Sandboxed backend: `TASKFLOW_CONFIG_DIR` + `TASKFLOW_PORT_FILE`, `packages/mobile/scripts/dev-seed.ts`, `dev-pair.ts` + `simctl openurl`. A bare `TASKFLOW_DEV` shares the owner's real data.
- Desktop UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend. Headless Chrome with its own `--user-data-dir`, over CDP.
- Metro started with nohup doesn't hot-reload: relaunch the app after edits.
- Never bring an app to the front. One simulator at a time, muted, shut down afterwards.
- Failing before this work: `flow-runner` "pauses and marks the action failed if session launch fails", at times the `wiki-index` watcher tests, `sim-tab-store` "atomic rekey…" when all UI stores run together, one test each in mobile's `HtmlRender.test.tsx` and `ChatFeed.test.tsx`.

## Plan review (Sol, 2026-12-23)

Two rounds: fifteen findings, thirteen taken. The fixes after round two were not reviewed again. Declined, both for the same reason: hiding or marking rows for the moment between a reconnect (desktop) or a retry (phone) and the fresh status list. The dots show the same data in that moment.

## What Section 1 left for the apps

- From `@taskflow/shared`: `attentionOf`, `sortByAttention`, `attentionReasonText`, `shortElapsed`, `UnseenOutcome`, `Attention`.
- Wire: `outcomeAt` on `SESSION_STATUS`, `since` on `SDK_PENDING_REQUESTS_CHANGED`, `since` and `outcomeTimes` in the pending list. All optional.
- Checks: backend suite in parts 63 s, typecheck and lint clean. Failures: `startFlow` "pauses and marks…" (known), and once `GitService` "throws when the path is not a git repository" (5 s timeout under load; passes alone).

## Deviations

None.
