The patch breaks repository lint and leaves two failures in the simulator pairing workflow. The mobile typecheck and all 111 focused tests passed; simulator and physical-device behavior were not exercised in this review.

Full review comments:

- [P2] Fix the lint error in the device installer — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/install-device.ts:31-35
  `bun run lint` exits with `typescript/no-unsafe-assignment` on the new `APP_VARIANT` assignment, even though the mobile typecheck passes. Construct the child-process environment with a concrete type and narrow the variant value rather than suppressing the check, as required by [the repository lint guidance](CLAUDE.md#L11).

- [P2] Apply the development ATS policy in simulator builds — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/package.json:8-8
  On a clean checkout, the documented `bun run ios:sim` command does not set `APP_VARIANT`, so its generated plist disables the local-networking exception needed by the HTTP loopback pairing gate. After a Release prebuild, setting the variable alone is not enough: `expo run:ios` skips prebuild when `ios/` exists and keeps the old plist. Make the simulator command apply the development config before building, while retaining the Release policy in [the scaffold plan](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L99).

- [P2] Reject pending dev-pair requests when the socket closes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/dev-pair.ts:44-50
  If the dev backend restarts after the socket opens but before it replies to `MOBILE_PAIR_CREATE` or `SYSTEM_INFO`, the CLI waits indefinitely: only a matching message can settle the pending request, so the `finally` block never runs. A mocked socket that closes immediately after `send()` reproduced the hang. Reject pending requests on close or error and give them a deadline so the [pairing gate](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L137-L140) fails visibly and can be retried.

- [P3] Keep the markdown probe’s code renderer stable — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/dev/MarkdownProbe.tsx:127-127
  The inline `code` callback changes identity on each streamed chunk, which invalidates the fork’s rendered-block cache. The fixture has about 93 updates after the fence closes, so the unchanged 30-line block is rendered repeatedly and adds avoidable work to [the renderer acceptance measurement](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L194-L195). Hoist the callback; `ProbeCodeBlock` already reads the theme from context.
