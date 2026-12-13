Antigravity can bypass the workspace approval policy, and the ACP driver has reproducible defects in prompt context, form validation, and diff rendering. All 177 SDK tests and backend type-checking passed; no live provider sessions were run.

Full review comments:

- [P1] Enforce workspace approvals despite Antigravity's saved grants — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:432-437
  Antigravity SDK launches map Workspace Auto and Accept Edits to native `default`, but that mode explicitly honors existing permission settings. If Antigravity already has an Allow grant for a shell command, it can run the command without sending `session/request_permission`, so Taskflow never gets to check its targets or ask the user. Use a native policy that requires a callback for these operations, or reject configurations that cannot honor the [workspace approval contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L44-L46).

- [P2] Include Taskflow context when the first Kimi prompt runs a skill — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2069-2074
  If a Kimi session starts with an installed skill command, this check treats it like a local `/help` command and omits the context. Kimi 0.29.2 routes a recognized skill command through `activateSkill`, which starts a model turn; that turn can finish before the model receives the Taskflow session instructions. Preserve native skill dispatch without skipping the [first-model-prompt context](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L29-L31).

- [P2] Validate OpenCode form formats before submitting answers — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-elicitation.ts:231-238
  When OpenCode asks for a field with `format: "email"`, `"uri"`, `"date"`, or `"date-time"`, the serializer ignores the format. A direct check accepted `not an email`; OpenCode 2.0.29 rejects that value and cancels the form after Taskflow has already removed the pending request. Validate the advertised format before sending the answer so the user can correct it.

- [P2] Render aggregate ACP patches only once — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:650-654
  When an ACP diff block contains one patch and several `changes` entries, the codec attaches the entire patch to each entry. `formatDiffText` then joins those copies: a two-file patch appears twice, and larger patches can consume the transcript budget with duplicate text. Retain the aggregate patch once while keeping the per-file paths for containment checks.
