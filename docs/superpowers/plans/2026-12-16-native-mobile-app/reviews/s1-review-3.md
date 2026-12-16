{
  "findings": [
    {
      "title": "[P2] Defer feature events until the foreground probe succeeds",
      "body": "If a worktree becomes ready while the long-wake `SYSTEM_INFO` probe is pending, the client still delivers `TASK_UPDATED` even though it rejects feature requests as disconnected. I reproduced `createTaskLaunchFlow` entering `session-launch-failed` without sending `SESSION_CREATE`; the probe then succeeded, but the user still had to retry manually. Buffer feature events until the probe succeeds, or resync waiting flows when the transport becomes ready without reopening the socket ([task-launch contract](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L216)).",
      "confidence_score": 0.99,
      "priority": 2,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts",
        "line_range": {"start": 559, "end": 565}
      }
    },
    {
      "title": "[P2] Reset backoff on short wakes during an in-flight handshake",
      "body": "If the user returns to the app while a reconnect handshake is already in flight, `foreground-probe` leaves the accumulated backoff untouched. I reproduced a wake during an attempt that started after a 16-second wait: when that handshake failed, the next attempt was still delayed by 30 seconds. Reset the retry counter even when keeping the current handshake alive, as required by the [foreground-probe contract](docs/superpowers/plans/2026-12-16-native-mobile-app/01-mobile-core.md#L156).",
      "confidence_score": 0.98,
      "priority": 2,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/mobile-client.ts",
        "line_range": {"start": 698, "end": 701}
      }
    },
    {
      "title": "[P3] Canonicalize numeric ports before returning pairing origins",
      "body": "`parseMachineAddress` validates the numeric port but returns its original spelling, so `studio.tail1234.ts.net:00443` and `studio.tail1234.ts.net` produce different keys for the same HTTPS origin. The saved-machine contract replaces credentials by exact origin, so pairing once through a QR code and again with a zero-padded manual port would create two entries. Serialize the validated port number and omit it when it matches the scheme default ([saved-machine contract](docs/superpowers/plans/2026-12-16-native-mobile-app/04-connection.md#L43-L47)).",
      "confidence_score": 0.95,
      "priority": 3,
      "code_location": {
        "absolute_file_path": "/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile-core/src/pairing.ts",
        "line_range": {"start": 57, "end": 58}
      }
    }
  ],
  "overall_correctness": "patch is incorrect",
  "overall_explanation": "Targeted checks reproduced a failed automatic session launch after a successful foreground probe and a stale 30-second retry delay after a short wake. The mobile-core typecheck and 111 focused tests passed."
}
