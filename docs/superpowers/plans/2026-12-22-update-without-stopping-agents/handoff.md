# Handoff

## Status

- Spec approved by the owner on 2026-12-22. Plan written the same day.
- Reviewed by Codex (gpt-6.2-sol): round 1 found 13 points, round 2 another 13, round 3 nine, round 4 seven, round 5 four. All are worked in except the ones below. The fixes from round 5 weren't reviewed again. One half of a point was declined: a send already reserved when the wait starts may still go out, because it shows as `working`. Declined from round 5: the text of an unconfirmed message can be lost if the disk also fails during a forced restart; the owner is still told to check that chat.
- Plan approved by the owner on 2026-12-22: Claude implements, Sol reviews, chained sessions. Protocol: [chain.md](chain.md).
- Section 1: done on 2026-12-22, numbers below. No code, so no review.
- Sections 2–7: not started.

**Next step:** Section 2.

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

## Measured (Section 1, 2026-12-22)

15 Claude chats (Haiku, SDK 0.3.341, one short turn each) in a sandboxed backend. The machine was busy with the owner's builds: load average 145–200 on 12 cores, 41–49% of memory free before each run. So these are times for a loaded machine.

| Resumes at a time | Runs | Total | Slowest chat | Failures | Peak memory (RSS, all agent processes) |
|---|---|---|---|---|---|
| 3 | 2 | 34.5 s, 10.3 s | **21.8 s**, 2.7 s | 0 | 2.7–3.3 GB |
| 5 | 3 | 7.2 s, 24.2 s, 6.6 s | 2.9 s, 8.7 s, 2.5 s | 0 | 3.6–3.8 GB |
| 15 | 2 | 8.1 s, 7.5 s | 8.1 s, 7.5 s | 0 | 3.6–4.6 GB |

- **`RESTART_RESUME_CONCURRENCY = 5`.** The rule in 1.1 would give 15, and this differs from it on purpose: 15 isn't faster in total, every chat then takes 5–8 s instead of about 2 s, which is closer to the driver's 20 s start limit, and the resume order would mean nothing.
- The 21.8 s was one chat in the first run with 3 at a time; it didn't happen again and the cause wasn't found. It did resume, but `DEFAULT_INIT_TIMEOUT_MS` in `claude-driver.ts` is 20 s and a chat gets one automatic try, so a busy machine can cost a chat its try. See the note in Section 4.
- Memory works, not only the process: after a resume, 15 of 15 chats still knew the number from their first turn.
- **Shutdown** through `POST /api/system/shutdown`, from request to exit: 1.3–1.6 s idle (2.5–2.8 s after 15 resumes at once), 2.6 s with all 15 in the middle of a turn (a running `sleep`). No agent process was left in any run. Well under 8 s, so the 5 s budget in `prepareForShutdown` and the 10 s in `stopBackendGracefully` stay.
- All 15 chats stopped in the middle of a turn resumed afterwards without a failure.
- A few chats log `handle.close() failed … process is still running` during shutdown. The killed process was only slow to go; none survived. Don't treat that line as a failed stop.
- **Unused ACP chats** (created without a prompt, backend restarted, resumed, one prompt sent):
  - `antigravity`: works.
  - `opencode` 2.0.29: 3 unused chats answered after the restart. One more hit an OpenRouter credit limit, and one on a free model never answered, but a fresh chat on that model didn't either. The very first try failed with `Authentication required: provider authentication required`; it never came back and wasn't explained.
  - `kimi` 2.10.2: **not tested**, its CLI isn't logged in on this Mac (`provider managed:kimi-code has no credential configured`). A new chat fails the same way, so this says nothing about resuming.

## Log

- 2026-12-22, Section 1: measured. Changed because of it: the limit in Section 4, the ACP part of Task 2.3, a Kimi check in 7.2.
