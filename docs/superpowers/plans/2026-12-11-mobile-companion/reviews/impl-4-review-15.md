OpenCode can start without its approval hook, and ACP sessions can report incorrect usage and configuration. Backend type-checking and 42 focused tests passed; the read-only sandbox blocked seven filesystem-dependent tests.

Full review comments:

- [P1] Require the OpenCode approval plugin to be active — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:696-702
  OpenCode 2.0.29 can continue starting after its plugin loader blocks or fails to load the Taskflow plugin, such as when local plugins are disallowed. The driver checks the selected agent but never verifies that the approval hook is active, so a session can report Manual while OpenCode executes natively allowed shell commands or edits without asking. Fail startup if the hook cannot be verified. [ACP approval contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L179-L180)

- [P2] Honor OpenCode's Always allow choice — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:100-106
  When a user chooses Always allow for a shell or edit request, OpenCode 2.0.29 saves the grant and evaluates it before calling the permission hook. The hook then changes the resulting `allow` back to `ask`, so the same action prompts again in SDK mode even though the native grant was saved. Distinguish explicit user grants from implicit native allows, or do not offer a persistent choice the SDK cannot honor. [Approval scope contract](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L98)

- [P2] Preserve cumulative token counts across ACP resume — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:782-784
  The driver starts its token accumulator at zero on resume even though `SdkSessionManager` restores the previous session totals from the transcript. A fake peer reproduced the session total dropping from 100 input tokens to 5 after a resumed turn used 5 tokens, instead of increasing to 105. Seed the accumulator from persisted usage or aggregate at the layer that already restores it.

- [P2] Clear reasoning effort when the selected model lacks it — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:819-820
  Kimi omits the `thinking` option when the selected model does not support reasoning effort. This code only updates `currentEffort` when the option exists, so changing from a thinking model to a non-thinking one still publishes and persists the previous effort. A fake peer reproduced a snapshot reporting `effort: "medium"` with no thinking option. Explicitly clear the field when the peer replaces its config options without it. [Capability-driven config contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L39)

- [P3] Remember context delivered by Kimi skill commands — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/session-lifecycle.ts:326-330
  If a Kimi session starts with a successful installed-skill command and is resumed before any plain-text turn, this check treats the transcript as if no model prompt ran. The driver already injected `<taskflow-context>` into the skill arguments, so the next model turn receives the full instructions again. Persist whether context was delivered instead of inferring it from slash syntax. [First-prompt context contract](docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md#L31)
