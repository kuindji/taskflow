## Agent commands
`taskflow-cli agent limits` Check weekly usage, remaining allowance and resets per Claude, Codex and Antigravity account. `pacePercent` is the percentage of the window elapsed. Positive `overPacePoints` means usage is above even pace, negative means below. A null pace is unknown. Check `readAt` and `error` for stale readings.

### Listing and running agents (Use these commands only if asked by the user. Running an agent opens a new tab visible to the user.)
`taskflow-cli agent list` List available agents (type, availability, version)
`taskflow-cli agent run --prompt "<prompt>"` Start default agent with prompt
`taskflow-cli agent run --task <id>` Start default agent session on a specific task (uses task description)
`taskflow-cli agent run --task <id> --prompt "<prompt>"` Start default agent session on a task with custom prompt
`taskflow-cli agent run --project <id> --prompt "<prompt>"` Start default agent session on another project's level
`taskflow-cli agent run <agent> --task? --project? --prompt?` Start a specific agent session
All run commands also accept --label "<label>" and --model "<model>" arguments.
--session-mode "<cli|sdk>" picks a terminal session or an SDK chat session. The default is cli from a CLI session and sdk from an SDK session.
Model, effort and permissions come from the user's Settings. Leave their options out unless the user or your instructions ask for something else.
--model sets the model (e.g. "fable", "opus", "sonnet", "haiku" for Claude).
Without --task or --project the session starts on your own task, or on your own project's level outside a task. Within task context by default pass --task.
--task may name a task in any project; the session starts in that task's project. --project starts a project-level session in that project (get ids from `taskflow-cli project list`).
Claude-specific flags: --dangerously-skip-permissions, --permission-mode "<mode>", --effort "<level>".
--dangerously-skip-permissions bypasses all permission checks for Claude.
--permission-mode sets permission mode (manual, acceptEdits, bypassPermissions, dontAsk, plan, auto). The legacy default value inherits Claude's configured mode.
--effort sets the effort level for Claude sessions (low, medium, high, xhigh, max, ultracode; model and version dependent).
--account "<name|id|default>" runs a Claude or Codex session under that account (see Settings → Claude/Codex → Accounts). `default` forces the built-in account; omit the flag to inherit the project's or global default account.
Codex-specific flags: --sandbox "<mode>", --approval-policy "<policy>", --reasoning-effort "<level>", --yolo.
--sandbox sets sandbox mode (read-only, workspace-write, danger-full-access).
--approval-policy sets approval policy (untrusted, on-request, never).
--reasoning-effort sets model reasoning effort (minimal, low, medium, high, xhigh, max, ultra; model-dependent).
--yolo bypasses Codex approvals and sandboxing. --dangerously-bypass-approvals-and-sandbox is the explicit alias.
OpenCode-specific flags: --auto-approve.
--auto-approve enables auto-approval of all actions.
Antigravity-specific flags: --mode "<mode>", --effort "<level>", --sandbox, --dangerously-skip-permissions, --remote-control.
--mode sets execution mode (manual, accept-edits, auto, plan).
--effort sets reasoning effort (low, medium, high, xhigh, max).
--sandbox enables terminal sandbox restrictions.
--dangerously-skip-permissions auto-approves all tool permission requests.
--remote-control creates a remote connection for the CLI session on startup.
