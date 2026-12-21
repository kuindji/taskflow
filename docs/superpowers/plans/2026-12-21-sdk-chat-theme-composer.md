# SDK Chat Theme & Autogrowing Capsule Plan

**Spec:** [2026-12-21-sdk-chat-theme-composer-design.md](../specs/2026-12-21-sdk-chat-theme-composer-design.md)
**Goal:** Bring Taskflow's full ANSI theme palette to desktop (`@taskflow/session-ui`) and mobile (`@taskflow/mobile`) SDK chats while preserving the full-width assistant / user-balloon layout, and replace the desktop composer with a unified autogrowing capsule matching mobile.

## Sections

| # | File | Scope |
|---|---|---|
| 1 | [01-theme-ansi-tokens.md](2026-12-21-sdk-chat-theme-composer/01-theme-ansi-tokens.md) | Expose `--ansi-{red,green,yellow,blue,magenta,cyan}` in `@taskflow/shared` (`theme.ts`, `derive.ts`), map `@theme inline` + `:root` fallbacks in `packages/ui/src/styles/global.css`, add contrast-checked chat tokens to `MobileTheme` in `packages/mobile/src/lib/theme-build.ts`, and verify legibility across all 17 bundled + imported themes |
| 2 | [02-desktop-chat-theme.md](2026-12-21-sdk-chat-theme-composer/02-desktop-chat-theme.md) | Update `packages/session-ui` timeline user balloons, work-group category chips (`segments.ts` + `SdkTimeline.tsx`), semantic tool badges (`SdkToolCallCard.tsx`), theme-derived Prism code blocks & markdown accents (`SdkMarkdown.tsx`), and left-rail attention cards (`SdkProposedPlanCard.tsx`, `SdkPendingApprovalCard.tsx`, `SdkPendingUserInputCard.tsx`) |
| 3 | [03-desktop-capsule-composer.md](2026-12-21-sdk-chat-theme-composer/03-desktop-capsule-composer.md) | Redesign `SdkComposer.tsx` as a floating autogrowing capsule with inline attachment strip, themed options popover (replacing raw `<select>`), Plan-mode magenta styling, running whisper, and smart-swap Stop/Send controls; update `SdkComposer.test.tsx` and `SdkSessionView.test.tsx` |
| 4 | [04-mobile-chat-parity.md](2026-12-21-sdk-chat-theme-composer/04-mobile-chat-parity.md) | Apply matching theme-driven styling across `packages/mobile/src/session/` (`UserTurn.tsx`, `WorkGroup.tsx`, `WorkItemRow.tsx`, `markdown-style.ts`, `PlanCard.tsx`, `ApprovalCard.tsx`, `QuestionCard.tsx`, `Composer.tsx`) and verify tests |

## Handoff

See [handoff.md](2026-12-21-sdk-chat-theme-composer/handoff.md).

## Constraints

- No backend or protocol changes.
- Preserve accessibility (labels, keyboard navigation, Escape interrupt, focus return, WCAG contrast on both dark and light themes including `Journal Light`).
- No `as any`, no disabling lint rules, no new dependencies.
- Verify with `bun test`, `bun run typecheck`, `bun run lint`, and Codex review (`gpt-6.2-sol`).
