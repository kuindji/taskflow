Scoped tests, typechecks, and lint passed, but targeted checks reproduced a blocked valid form submission and lost draft text. The approval and search cards also fail to surface information that the backend makes available.

Full review comments:

- [P1] Show approval scope before enabling plan approval — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/SdkProposedPlanCard.tsx:180-186
  When an ACP plan approval includes a description, target paths, or command details separate from the plan markdown, linking it to the plan card removes the generic approval card that displays those fields. The plan card then offers “Approve & implement” without showing the scope the backend asks the user to review. Render the non-duplicate approval details on the plan card, or keep the request in the dock when the plan card cannot show them.

- [P2] Allow optional ACP elicitation fields to be skipped — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/SdkPendingUserInputCard.tsx:102-110
  OpenCode elicitation forms can have optional fields, but `allAnswered` disables Submit until every displayed field has a value. I confirmed that `parseAcpElicitationForm` accepts `{}` for a form with only an optional notes field while the card disables Submit for that same form. Carry the schema's requiredness into `SdkUserInputQuestion` and omit unanswered optional fields from the response.

- [P2] Preserve newer drafts when an earlier send completes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/SdkComposer.tsx:95-97
  If a prompt RPC is pending when the session view unmounts, the remounted composer can accept a new draft before the original RPC finishes. The old composer's `updateText("")` still writes to the same session store and erases the new draft. I reproduced this with a delayed prompt response and a view remount. Clear the draft only if its revision still matches the one submitted.

- [P2] Only offer denial feedback when the driver can deliver it — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/SdkProposedPlanCard.tsx:209-218
  For linked ACP plan approvals, “Send feedback” resolves the request successfully, but `acp-driver.ts` encodes only the selected decision or cancellation and discards the text. The generic approval card similarly offers a deny reason for ACP and Codex approvals even though neither driver forwards it. Gate these inputs on feedback support, or deliver the text through a supported provider path before presenting it as sent.

- [P2] Offer full search output when match previews are clipped — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/session-ui/src/components/FileSearchResults.tsx:170-173
  The backend caps each search preview at 1,024 bytes without necessarily dropping any matches, and `getItemDetail` can return the original text. A search with one match on a long line therefore shows a clipped preview with no way to load the full output, because this check only compares match counts. Carry an explicit truncation flag for clipped previews and use it to expose the full-output action.
