Resume can leave a Kimi plan review that the user cannot answer and report a Claude background command as failed before its result is known. Backend typechecking, lint, and 128 focused tests passed, but separate replay checks reproduced both issues.

Full review comments:

- [P2] Settle abandoned Kimi plan reviews on resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1116-1122
  If Taskflow stops while Kimi is waiting for an `ExitPlanMode` decision, the resumed snapshot marks the turn interrupted and clears its pending requests, but leaves the plan card `proposed`. I reproduced a snapshot with a proposed plan and no request the user could answer. Settle the abandoned review during hydration, as the ACP driver's live cancellation path already does, while preserving the plan text.

- [P2] Preserve unresolved Claude background commands on resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/sdk-session-manager.ts:1120-1121
  When a Claude session resumes before its background command's final `task_notification` arrives, hydration now labels the command `failed` without a result. Claude deliberately leaves these commands unresolved after the foreground turn ends and reconciles their actual result after resume (`claude-driver.ts:3277–3295`). I reproduced a command that showed `failed` in the first snapshot and switched to `completed` when its successful result arrived. Leave these commands unresolved until Claude reports their outcome.
