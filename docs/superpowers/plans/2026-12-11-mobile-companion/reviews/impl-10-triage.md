# Section 10 (+10a) diff review triage (Sol `gpt-6.2-sol`, base 44621efb)

Review: `impl-10-review.md`. Two P2 findings, both confirmed and fixed test-first.

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | Saved actions (`Workspace.handleRunAction`, `useRunMenu.onRunAction`) launch with no mode, so an SDK default turns them into SDK sessions (e.g. an OpenCode slash-command prompt the ACP driver rejects). | Confirmed. Section 10 keeps saved launch configs CLI-only. | Saved actions, agent commands (`/<name>` prompts), and the Commit built-in pass `mode: "cli"`. Test: `useRunMenu.routing.test.tsx` "saved actions and agent commands always launch in CLI mode". Plain agent clicks, the default-agent shortcut, and New Task "start with" stay on the machine default (interactive launches per spec §1). |
| 2 | P2 | With an SDK default, Antigravity with Remote Control enabled in Settings resolves to SDK and `AcpDriver.start` rejects it. | Confirmed (`resolveEffectiveMode` only checked `opts.remoteControl`). | An omitted mode falls back to CLI when the merged Antigravity options (Settings + explicit) enable Remote Control. Test: `session-mode-resolution.test.ts` "Antigravity with Remote Control stays CLI under an SDK default". |

Also fixed while running the full UI suite one file at a time: `AgentOptionsPanel` read `settings.general` for the mode label even when the selector is hidden, crashing `AgentOptionsPanel.test.tsx`'s partial-settings fixture. It now reads it only when the selector is shown.

Test-harness change: `tests/fake-sdk.ts` stubs native-session discovery so CLI launches in tests never take the real agent-home locks.
