## Simulator commands

`taskflow-cli sim devices [--ios|--android]` List available iOS simulators and Android AVDs
`taskflow-cli sim open --ios "<udid-or-name>" [--label "<text>"] [--project|--master]` Boot an iOS simulator headless and open it in a Taskflow tab
`taskflow-cli sim open --android "<avd-name>" [--label "<text>"] [--project|--master]` Launch an Android emulator headless and open it in a Taskflow tab
`taskflow-cli sim list [--project|--master]` List open simulator tabs
`taskflow-cli sim close <tabId>` Close a simulator tab and shut down the simulator

Without a scope flag, commands use the current task, then the project, then master context. `--project` and `--master` force that scope.

Opening a simulator prints JSON:

```json
{"tab":{"id":"<tabId>","platform":"ios","deviceName":"iPhone 18 Pro Max","deviceId":"<udid-or-emulator-serial>","state":"ready","width":440,"height":960,"rotation":0}}
```

- Use `tab.deviceId` with standard tooling: `xcrun simctl ... <udid>` or `xcodebuild` for iOS, and `adb -s <emulator-5554> ...` for Android.
- Closing the tab in Taskflow or calling `taskflow-cli sim close <tabId>` shuts down the simulator automatically.
- Taskflow refuses to steal an already-booted simulator or open the same device twice (exits 1 with HTTP 409 on stderr).
