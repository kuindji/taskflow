# Handoff

## Status

- Spec approved by the owner on 2026-12-22. Plan written the same day.
- Reviewed by Codex (gpt-6.2-sol): round 1 found 13 points, round 2 another 13, round 3 nine, round 4 seven, round 5 four. All are worked in except the ones below. The fixes from round 5 weren't reviewed again. One half of a point was declined: a send already reserved when the wait starts may still go out, because it shows as `working`. Declined from round 5: the text of an unconfirmed message can be lost if the disk also fails during a forced restart; the owner is still told to check that chat.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained sessions. Protocol: [chain.md](chain.md).
- Sections 1–7: not started.

**Next step:** Section 1.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## Read first

The plan index, then only your section's file, then the parts of the spec it covers.

## Facts

- Checked on 2026-12-22 with real Claude chats (SDK 0.3.341):
  - Resuming a chat that never had a turn fails: `No conversation found with session ID`. Starting with `sessionId: <same id>` works.
  - `CronCreate` timers, repeating and one-off, are back after a resume.
  - `background_tasks_changed` arrives when a background command starts (`task_type: "local_bash"`) and again, empty, when it ends. Entries with `ambient: true` are not real work.
- A detached Bun process survives its parent, but this plan doesn't use one.
- Flow steps and scheduled runs always run as terminals (`resolveEffectiveMode` in `session-lifecycle.ts`). Scheduled runs are `internal`, have no session ref and can't be resumed.
- `queueHeld` is set by Stop, by a failed or interrupted turn, and by every resume. Stop and failed turns only set it when it isn't set yet, so clearing it afterwards can undo a fresh Stop.
- A queued message being handed to the agent is saved as `uncertain` until the agent confirms it.
- `hasPendingBackgroundWork` in `claude-driver.ts` is never cleared. Don't use it for this.
- Desktop, terminal agents and attached remote machines share one API token (`local`). Phones are `mobile`, SDK chats `sdk-agent`.
- `autoUpdater.quitAndInstall()` goes through `before-quit`, whose cleanup sends `POST /api/system/shutdown`. In a planned restart the backend has already exited by then.
- oxlint ignores `.worktrees/`: lint with a copy of the config outside the ignore, or the run checks nothing.
- React component tests: run one file at a time, `mock.module` leaks between files.
- Sandboxed desktop UI: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.

## Log
