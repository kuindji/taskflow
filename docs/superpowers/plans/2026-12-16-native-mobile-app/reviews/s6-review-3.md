A failed soft interrupt can leave users unable to force-stop a stuck turn, and linked plan approvals can omit material permission details. Mobile typechecking and 226 focused tests passed; simulator behavior was not verified.

Full review comments:

- [P1] Keep Force stop available after a soft interrupt times out — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:114-118
  If Claude's soft interrupt times out while the turn is still active, this catch resets the composer to Interrupt. The driver can also explicitly return an error telling the user to use Force Stop, but that error removes the only way to reach it. Preserve escalation for the same active turn on these failures, while still showing the error. See the [composer contract](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L206).

- [P2] Block automatic image downloads from chat markdown — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/AssistantText.tsx:27-33
  When agent output or a saved transcript contains a remote Markdown image, `EnrichedMarkdownText` fetches it as soon as the message renders. Opening a chat can therefore contact a third party and disclose the phone's IP and view timing without a tap, outside the app's [Tailscale-only connection boundary](docs/superpowers/plans/2026-12-16-native-mobile-app/index.md#L47-L48). Render an inert placeholder unless the user explicitly chooses to load the image.

- [P2] Show the permission scope on linked plan approvals — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/PlanCard.tsx:87-89
  An ACP plan request can carry a permission description or target path separate from the plan markdown. Once `buildFeedRows` links it to a plan, the standalone approval card disappears, and the mobile `PlanCard` lets the user approve without showing that scope. Render the distinct request details and any truncation warning before the buttons, as the [desktop plan card](packages/session-ui/src/components/SdkProposedPlanCard.tsx#L190-L217) does.

- [P2] Preserve send errors across session tab switches — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/Composer.tsx:95-100
  If an iPad user sends a message, switches tabs, and the RPC rejects before they return, `setError` targets the unmounted composer. The draft remains and Send re-enables, but the user never sees that delivery failed. Store the send error by session key alongside the in-flight flag so the remounted composer can show it under the field, as required by the [send behavior](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L233-L235).

- [P3] Consume complete terminal character-set escapes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/ansi.ts:122-124
  Terminal reset output such as `ESC ( B` followed by `ESC [ m` reaches this fallback, which removes only the escape and `(` and leaves a literal `B` in the log. Running the parser with a reset after `Done` produced `DoneB`. Consume the intermediate and final bytes together so the command text stays intact, per the [ANSI rendering contract](docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md#L82-L85).
