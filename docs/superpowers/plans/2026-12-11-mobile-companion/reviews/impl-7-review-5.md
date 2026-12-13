The UI blocks valid ACP form responses and does not reliably show streamed or fully loaded search results. All 29 focused session UI tests and both the session UI and backend typechecks passed; the root test run was blocked by the read-only sandbox.

Full review comments:

- [P2] Allow valid empty answers in ACP forms — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/SdkPendingUserInputCard.tsx:104-109
  An ACP schema can require a field to be present while allowing an empty string or an empty selection. The backend accepts `""` for a string without a positive minimum length and `[]` for a multi-select with `minItems: 0`, but the card treats both as unanswered and disables Submit. Carry the schema's empty-value allowance into the question metadata and distinguish an explicit empty answer from an omitted field.

- [P2] Show matches as ACP searches stream — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/store/sdk-session-store.ts:319-328
  The ACP driver sends running search results as `item.delta` events with `field: "output"`, but the store only applies those events to command and generic tool items. I verified that a streamed match leaves the search item unchanged, so its expanded card says “No matches” until the final upsert. Consume search deltas for the [live work-log preview](docs/superpowers/plans/2026-12-11-mobile-companion/07-session-ui-package.md#L73), and show a pending state until any results arrive.

- [P2] Make long search matches readable after loading full output — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/FileSearchResults.tsx:277-281
  When a matched line exceeds the preview budget, “Load full output” fetches the rest, but the renderer still clamps the loaded line to three rows and removes the load button. On a narrow screen, users still cannot read the part they fetched. Remove the clamp for loaded [full output](docs/superpowers/plans/2026-12-11-mobile-companion/07-session-ui-package.md#L59) or provide an expandable raw view.
