The transport bypasses its descendant snapshot throttle during ordinary streaming, causing repeated system-wide process scans. All 111 focused tests and the backend typecheck passed.

Review comment:

- [P2] Honor the descendant snapshot interval during streaming — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/jsonrpc-stdio.ts:393-407
  During normal Codex output streaming, each incoming frame can re-arm this 150 ms follow-up. The callback bypasses the configured 500 ms minimum, so a local replay with a delta every 20 ms took eight snapshots in 1.1 seconds. Each snapshot checks the root PID and enumerates the full process table; on Windows that means two PowerShell invocations per snapshot. Apply the interval to follow-up captures too, or make the fast follow-up one-shot per tool start.
