Pairing can report success while losing the replacement token, and removing a machine can leave it active after its saved entry is deleted. The mobile typecheck and 159 focused tests passed; separate controller reproductions confirmed both failures.

Full review comments:

- [P2] Keep old-token revocation from erasing a new pairing — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:294-297
  If the app detects that the previous token was revoked while a replacement token is being saved for the same Mac, `onUnauthorized()` clears the entry by machine ID even though it now contains the replacement token. A deferred-save test confirmed that pairing returns success and connects, but the final saved token is `null`, so the next launch asks the user to pair again. Scope revocation to the token that was rejected ([saved-pairing contract](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L141-L142)).

- [P2] Prevent selecting a machine while its removal is pending — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/connection-controller.ts:504-514
  While logout waits for an unreachable Mac, the app resets the navigator but leaves the Mac selectable in Machines. Selecting it starts another client with the token being removed. When logout finishes, `remove()` deletes the saved entry and skips selecting a fallback because the switch changed the intent. A deferred-logout test left the controller connected to a Mac no longer in its saved list. Make the entry unavailable before awaiting logout ([removal flow](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L189)).

- [P2] Stop automatically retrying a rejected QR code — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/connection/PairScreen.tsx:60-64
  If an expired or already-used QR code stays in view, the scanner resumes as soon as the exchange returns an error and submits the same code again. The controller only deduplicates in-flight requests, so one scan can exhaust the Mac's [10-attempt pairing limit](packages/backend/src/services/mobile-auth.ts#L251-L258) and block a fresh code too. Pause scanning after an exchange failure until the user chooses to scan again.

- [P3] Clear the pending pairing link on swipe-back — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/RootNavigator.tsx:66-69
  On iOS, swiping back from the pairing confirmation pops the route without calling its custom Back handler, so the dismissed link stays pending. The next navigator reset, such as switching machines, reopens that old confirmation. Clear the link when the user dismisses the route through native navigation too, while preserving it across automatic connection resets.
