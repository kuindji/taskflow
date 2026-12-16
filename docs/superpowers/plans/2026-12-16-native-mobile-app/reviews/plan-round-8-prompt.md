You are reviewing an implementation PLAN (no code yet) for Taskflow's native iPhone/iPad app (TSK-11 Stage 3). Repository root is the current directory. Read-only.

Read:
- Spec: docs/superpowers/specs/2026-12-16-native-mobile-app-design.md (owner-approved; the plan must implement it, not re-decide it)
- Plan: docs/superpowers/plans/2026-12-16-native-mobile-app/index.md, 01-mobile-core.md … 07-alerts-release.md, handoff.md, chain.md
- Visual reference (approved): docs/superpowers/plans/2026-12-16-native-mobile-app/previews/claude/ (app.js, NOTES.md)

Verify the plan against the REAL codebase. Key code to check claims against:
- packages/mobile/src/** (the current PWA: lib/mobile-client.ts, store/mobile-store.ts, lib/session-launch.ts, lib/agent-options.ts, lib/sdk-session-cache.ts, components/NewTaskSheet.tsx)
- packages/session-ui/src/** (store/sdk-session-store.ts, components/SdkTimeline.tsx, SdkComposer.tsx, plan-approval-link.ts, index.ts, package.json)
- packages/backend/src/services/mobile-auth.ts, ws/mobile-policy.ts, ws/auth.ts, ws/mobile-static.ts, ws/server.ts, handlers/session.ts, handlers/system.ts, services/session-lifecycle.ts, services/sdk/sdk-session-manager.ts, index.ts, config.ts
- packages/shared/src/** (constants.ts MSG, types/task.ts, types/sdk.ts, types/system.ts, types/git.ts, types/ws.ts, themes/, utils/worktree-state.ts)
- root package.json, electron/package.json, electron/src/backend-manager.ts, .oxlintrc.json

Look for:
1. Wrong or missing facts: file paths, function/type/MSG names, line refs, signatures that don't exist or don't behave as the plan says.
2. Spec requirements with no task, or tasks contradicting the spec / owner decisions (no voice, no model selector, no git actions, no push notifications, no subtasks, one machine at a time, Tailscale HTTPS, desktop look).
3. Interface inconsistencies between sections (a name produced in one section consumed differently in another), or ordering problems (a section consuming something a later section produces).
4. Things that will break: React Native/Expo under bun isolated linker, Hermes gaps, Metro resolution, backend behaviour changes affecting the desktop, security regressions in mobile auth/allowlist, race conditions (machine switch, reconnect, alerts).
5. Tests that don't actually pin the behaviour claimed, or missing tests for risky behaviour.
6. Steps too vague for an implementer to execute without making design decisions.

Do NOT nitpick prose or formatting. Report each finding as:
- ID, severity (blocker / major / minor), section+task, the claim in the plan, what the code actually says (file:line), and the concrete fix.
End with counts by severity. If something is fine, don't list it.

This is review ROUND 8. Earlier findings and their resolutions: reviews/plan-round-1-triage.md, plan-round-2-triage.md, plan-round-3-triage.md, plan-round-4-triage.md, plan-round-5-triage.md, plan-round-6-triage.md and plan-round-7-triage.md (your reports: plan-round-1.md .. plan-round-7.md), all under docs/superpowers/plans/2026-12-16-native-mobile-app/.
- For each round-7 finding marked Confirmed, check the fix now in the plan resolves it ("resolved" or what is still wrong).
- B03 and M04 were deliberately not adopted, with reasons in the round-2 triage and in index.md "Decisions". Re-raise them only if the stated reasoning is factually wrong.
- Then report NEW findings only, at blocker or major severity unless a minor is cheap and concrete. Do not re-raise resolved findings in other words, and do not pile on theoretical edge cases: rank by what would actually hurt the owner using this app.
Same output format.
