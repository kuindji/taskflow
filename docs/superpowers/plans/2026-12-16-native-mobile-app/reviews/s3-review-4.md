The device installer can fail on a newly provisioned target, and the pairing CLI and color parser have narrower defects. The mobile typecheck and 41 focused tests passed; physical-device installation was not verified.

Full review comments:

- [P2] Provision the requested iPhone or iPad before installing — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/install-device.ts:53-58
  On a first install to an iPhone or iPad that is not yet registered with the signing team, the generic Xcode destination cannot register the device or ensure its UDID is in the provisioning profile. The script only uses `--udid` after signing, so the build can succeed and `devicectl` can still reject the app. Use the requested device as the destination with `-allowProvisioningDeviceRegistration`, or check that it is already provisioned before using the generic build path. The [scaffold plan](docs/superpowers/plans/2026-12-16-native-mobile-app/03-expo-scaffold.md#L118-L121) specifies a device-specific destination.

- [P3] Apply a deadline to the dev-pair WebSocket handshake — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/dev-pair.ts:80-83
  If the backend accepts the connection but stalls before completing the WebSocket upgrade, the 15-second request timeout never starts. The CLI waits for the transport to time out instead of failing within its own deadline, and the socket is outside the cleanup `finally` during that wait. Bound the handshake, handle closure before `open`, and ensure cleanup covers both connection and request failures.

- [P3] Accept line breaks inside RGB theme overrides — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/shared/src/themes/color-utils.ts:49-49
  A valid multiline `rgb()` override silently falls back to the base theme because the regex's `.` does not match newlines. I verified that `rgb(\n  255 255 255 / 50%\n)` returns `null`, while the same color on one line is applied. Accept multiline function arguments and add a test that verifies both forms resolve to the same color.
