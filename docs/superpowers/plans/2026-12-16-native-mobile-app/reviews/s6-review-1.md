Changes required: the iPhone keyboard can cover the composer controls, and the approval card can hide affected files while still allowing the request to be granted. Mobile typechecking and 204 focused tests passed; the desktop component tests were blocked by the read-only sandbox, and simulator behavior was not verified.

Full review comments:

- [P1] Keep the composer above the iPhone keyboard — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/SessionScreen.tsx:82-82
  `KeyboardAvoidingView` is nested below the safe area, navigation bar, and session subtitle, but it uses the default zero `keyboardVerticalOffset`. React Native compares the view's parent-relative layout with the keyboard's screen position, so opening the keyboard leaves part of the composer behind it, including the bottom-aligned Send button. Move keyboard avoidance to a screen-level container or compensate for the measured vertical offset. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:237`.

- [P1] Let users inspect all approval details before granting access — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/ApprovalCard.tsx:90-96
  The card clips details to four lines, but only offers Show more when the string exceeds 160 characters. A Codex file-change request with a `Files:` heading and four short paths already exceeds four lines without reaching that threshold. The last affected file is hidden, but the user can still grant approval for the whole request. Base Show more on whether the rendered text is clipped, or render the full details. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:219-221`.

- [P2] Preserve pending answers when the question row unmounts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/QuestionCard.tsx:25-27
  Question drafts live inside a virtualized row. If the user picks options or types an answer, scrolls far enough into the conversation to check context, then returns, LegendList can have reused the offscreen container and remounted the card with empty drafts. Keep the answers in session-scoped state keyed by request ID and clear them when the request resolves.

- [P2] Scroll to the missing question in tall cards — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/ChatFeed.tsx:72-76
  When a question card is the final feed row, LegendList defaults `scrollToIndex` to bottom alignment. For a card taller than the viewport, submitting with an unanswered question near the top therefore scrolls to the bottom of the card or beyond it, rather than bringing the validation error into view. Use start alignment with the measured question offset, or scroll directly to that region. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:227`.

- [P2] Focus the plan row for linked approval requests — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/ChatFeed.tsx:84-87
  A linked plan approval passes the pending-request check, but the focus lookup only compares row IDs. `buildFeedRows` removes the standalone approval row and gives the plan row its item ID, so opening the session with that approval's request ID never scrolls to the card. Match `row.approval?.requestId` for plan rows as well. See `docs/superpowers/plans/2026-12-16-native-mobile-app/07-alerts-release.md:86`.

- [P2] Consume unsupported ANSI color sequences as a unit — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/ansi.ts:96-105
  Extended color parameters are interpreted as independent SGR codes, so an ignored RGB background sequence can reset the foreground or bold state when a component is `0`. The CSI scanner also stops at the first colon in a colon-form truecolor sequence, leaving its remaining parameters visible in the command output. Consume the complete CSI parameter sequence and skip unsupported color groups without changing the supported styles. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:85`.

- [P3] Preserve manually expanded work groups when scrolling — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/WorkGroup.tsx:18-19
  The manual toggle is local to the virtualized row. In a long session, scrolling away from an expanded command log and back can remount the row and collapse it, even though its group key has not changed. Store the override in the feed or session keyed by group ID. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:215`.

- [P3] Show reconnecting while the session socket is down — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/SessionScreen.tsx:141-141
  After a connected socket drops, the controller keeps `state.kind` at `connected` until the unreachable timer fires. A shorter outage can therefore leave the chat looking online throughout the reconnect even though sends and approvals can fail. Observe socket status as `SidebarScreen` does and use it to drive the chat banner. See `docs/superpowers/plans/2026-12-16-native-mobile-app/06-sessions.md:230-232`.
