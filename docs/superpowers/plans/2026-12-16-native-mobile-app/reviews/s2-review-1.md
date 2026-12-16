Passive backend traffic can extend an unused pairing, a task-create retry can reintroduce an archived or deleted task into the phone's active list, and moving a waiting CLI session into view can leave its status incorrectly idle.

Full review comments:

- [P2] Renew mobile tokens only on authenticated client activity — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/mobile-auth.ts:360-360
  `isSessionActive()` now renews the pairing, but the WebSocket broadcaster calls it before filtering events for mobile. A connected phone that sends no requests can therefore have its Last Seen and expiry refreshed by desktop terminal output it never receives. I reproduced this with a fake clock: a filtered event at day 80 delivered zero frames but kept the pairing valid at day 91. Keep eligibility checks separate from renewal, and renew on bearer verification or authenticated requests from the phone.

- [P2] Do not return a stale task when replaying a create — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/handlers/task.ts:134-134
  If the phone loses a create reply and the task is then archived or deleted on desktop, `getTask()` returns null and the replay reports the original active snapshot as success. `task-launch-flow.ts` upserts that snapshot, so the task reappears in the active list and the flow can try to launch an agent for a task that is no longer active. Keep the dedupe entry, but return a clear error when its task is no longer active.

- [P2] Send CLI status when a move makes the session visible — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:2621-2624
  If a desktop user moves a CLI agent that is already waiting from the master workspace into a task or project, mobile receives the updated owner but not the agent's `attention` status. The earlier transition was filtered out, `moveSession()` only broadcasts the owner changes, and the tracker emits nothing while the agent stays quiet. The phone consequently shows an idle pill until another transition or reconnect. Send the current tracker status after broadcasting the destination when the move makes the session visible to mobile.
