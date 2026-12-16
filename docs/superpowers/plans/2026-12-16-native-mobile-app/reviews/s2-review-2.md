Task-create retries bypass session visibility filtering, and the pairing dialog can hide part of the address needed for manual entry. Typecheck, lint, and 174 focused tests passed.

Full review comments:

- [P2] Apply session visibility filtering to task-create retries — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/task.ts:135-137
  If another backend instance adds a session to the task after the phone loses its create reply, retrying with the same `createId` returns that session even though `TASK_LIST` hides it. The mobile launch flow upserts the reply, so the phone can show a session that does not belong to the connected backend. Apply `filterTaskSessions(current, config.instanceId)` before returning the replay; this also preserves the [SDK publication gate](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L58).

- [P2] Show the full address for manual pairing — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/ui/src/components/settings/sections/MobileAccessSection.tsx:461-462
  The pairing dialog tells users to type the address, but the `truncate` class can hide the end of a longer MagicDNS hostname or its non-default port. A user who cannot scan the QR code then cannot transcribe the address from the dialog. Let the address wrap so the full host and port remain visible, as required for [manual pairing](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L123).
