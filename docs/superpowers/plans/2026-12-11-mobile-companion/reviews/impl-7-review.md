# Section 7 Diff Review (`@taskflow/session-ui`)

- **Reviewer:** Fresh Antigravity Neon subagent (`gemini-4-neon-high`, per 2026-12-13 08:04 owner directive until 09:05 local time)
- **Base commit:** `e6ef84198f836288dc953dd991f8f0c2d7934fd5`
- **Round:** 1

## Findings

### P1

1. **Radix `DropdownMenu.Trigger` + custom `onClick` double-toggles overflow approval menu in real browsers (and missing `Portal`)** — `packages/session-ui/src/components/SdkPendingApprovalCard.tsx:183-209`.
2. **`snapshotMeta.state` is never updated on `turn.completed`, `request.opened`, or `request.resolved`, leaving sessions stuck `"working"` in UI (plus `SdkTimeline.tsx:557` `undefined !== null`, `session.usage` merge, and `""` config pruning)** — `packages/session-ui/src/store/sdk-session-store.ts:377-391, 439-457`; `packages/session-ui/src/components/SdkSessionView.tsx:211-213`; `packages/session-ui/src/components/SdkTimeline.tsx:555-558`.
3. **Imperative `useSdkSessionStore.getState()` inside `useMemo` breaks reactive plan-approval linking** — `packages/session-ui/src/components/SdkSessionView.tsx:74-79`; `packages/session-ui/src/components/SdkTimeline.tsx:573-578`.
4. **Stale `loadOlderHistory` RPC race can create a permanent history gap and corrupt `historyCursor` after a same-generation resync snapshot** — `packages/session-ui/src/store/sdk-session-store.ts:898-949`.

### P2

5. **Component state leaks when `sessionKey` or `requestId` changes without unmount** — `SdkSessionView.tsx`, `SdkTimeline.tsx`, `SdkPendingApprovalCard.tsx`, `SdkPendingUserInputCard.tsx`, `SdkProposedPlanCard.tsx`.
6. **Markdown link sanitization & `onOpenFile` routing gaps** — `packages/session-ui/src/markdown/SdkMarkdown.tsx:120-159, 254-259`.
7. **Unhandled promise rejection on failed prompt submission** — `packages/session-ui/src/components/SdkComposer.tsx:76-86, 91, 228`.
8. **Fallback plan-approval linking can attach to historical approved/rejected plans and hide the approval from the dock; truncated plan approval omits truncation notice** — `packages/session-ui/src/components/plan-approval-link.ts:33-44`; `packages/session-ui/src/components/SdkProposedPlanCard.tsx:96-102, 164-231`.
9. **`loadItemDetail` pagination loop lacks mid-flight abort checks and leaks/clobbers `itemDetailLoading` on edge cases** — `packages/session-ui/src/store/sdk-session-store.ts:1003-1080`.
10. **`"Load full ..."` button is unreachable when backend frame budgeting truncates inline content to empty (`""` / `[]`)** — `CommandOutputPanel.tsx:36-49`, `SdkToolCallCard.tsx:298-313`, `FileSearchResults.tsx:193-197`.

### P3

11. **`pendingBuffer` unbounded growth in `"error"` state, stale buffer reuse on reconnect, and `clearBackend` prefix collision** — `packages/session-ui/src/store/sdk-session-store.ts:523-525, 752-756, 843-862`.
12. **Keyboard activation of `"Open diff"` inside `SdkToolCallCard` toggles expansion instead of opening diff** — `packages/session-ui/src/components/SdkToolCallCard.tsx:180-185, 269-279`.
