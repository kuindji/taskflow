# Mobile App BearingKind Redesign Plan

**Spec:** [2026-12-21-mobile-bearingkind-redesign-design.md](../specs/2026-12-21-mobile-bearingkind-redesign-design.md)
**Goal:** Bring BearingKind visual styling (Rubik typography, Pen icons, gradient-edge headers with frosted glass controls, borderless semantic cards, TaskTray custom frosted dropdowns) and desktop Taskflow sidebar parity to every screen of `packages/mobile` on iPhone and iPad.

## Sections

| # | File | Scope |
|---|---|---|
| 1 | [01-fonts-tokens-pen-icons.md](2026-12-21-mobile-bearingkind-redesign/01-fonts-tokens-pen-icons.md) | Bundle Rubik fonts (`app.config.ts`, `THIRD_PARTY_LICENSES.md`, `gen-licenses.ts`), add BearingKind tokens & contrast-verified `MobileTheme` surface/pill pairs, sync 26 mobile Pen icons with a dedicated mobile SVG transform + fixture tests, build `PenIcon.tsx` (`SvgAst` + AST cache) + `pen-icon-names.ts`, replace view-drawn shapes in `Icons.tsx`, fix baseline lint warning, rebuild dev client to verify Rubik registration |
| 2 | [02-glass-chrome-and-primitives.md](2026-12-21-mobile-bearingkind-redesign/02-glass-chrome-and-primitives.md) | Install `expo-glass-effect` (with worktree `pen-icons` symlink procedure), regenerate licenses, build `GlassSurface.tsx` (iOS 26+ Liquid Glass + matte/Reduce Transparency fallback), `Chrome.tsx` (`GradientEdgeHeader`, `BottomGradientSkirt`, `AmbientGlow`), `ListSection.tsx`, sheet-hosted `DropdownHost` + `Dropdown` + `dropdown-placement.ts`, upgrade `NavBar.tsx` (preserving in-flow default), `Button.tsx`, `Field.tsx`, update test SVG mocks, prebuild & rebuild dev client to verify native glass autolinking |
| 3 | [03-sidebar-and-ipad-split.md](2026-12-21-mobile-bearingkind-redesign/03-sidebar-and-ipad-split.md) | Redesign `SidebarScreen.tsx`, `ProjectRow.tsx`, `TaskCard.tsx`, `ExpandedWorkspace.tsx`, `SessionRow.tsx`, `AgentPill.tsx`, `GitBadge.tsx` (4 explicit states), `FailedWorktreeRecoveryBox.tsx`, `HomeSplit.tsx`, `WorkspaceHeader.tsx`, `TabBar.tsx`, `WorkspacePane.tsx`, and add measured `topInset` contract to `SessionScreen` / `ChatFeed` / empty states for iPad split; enforce exact `44 pt` vertical rail with non-overlapping chevron hit target |
| 4 | [04-chat-composer-and-sheets.md](2026-12-21-mobile-bearingkind-redesign/04-chat-composer-and-sheets.md) | Floating gradient header + measured request-scroll offsets in `RootNavigator.tsx` (`SessionRoute`), `SessionScreen.tsx`, `ChatFeed.tsx`; borderless chat & media cards (`UserTurn`, `AssistantText` + `markdown-style` Rubik/StrongRenderer handling, `CodeBlock`, `WorkGroup` + `feed-rows` counts, `ApprovalCard`, `QuestionCard`, `PlanCard`, `HtmlRenderRow`, `ChatAudio`, `ChatVideo`, `MediaUnavailable`, `ComposerAttachments` Pen icons); flex-flow banner-and-dock stack with shared `BottomGradientSkirt` and `Composer`; `NewTaskSheet` (sheet-hosted TaskTray frosted `Dropdown`s), `NewSessionSheet`, `SessionOptionsSheet` |
| 5 | [05-connection-archive-states-and-verify.md](2026-12-21-mobile-bearingkind-redesign/05-connection-archive-states-and-verify.md) | Opt `MachinesScreen`, `PairScreen`, `ArchivedScreen`, `LicensesScreen`, and `HtmlRenderScreen` into floating/inline upgraded `NavBar`; redesign `CliSessionCard`, `TranscriptView` (flex-flow inside shared bottom dock), `UnreachableNotice`, `CenterState`, `RevokedScreen`, `IncompatibleScreen`, `AlertBanner`; run full test/typecheck/lint + Codex diff review + physical iPhone 15 Pro & iPad Pro verification via `agent-device` |

## Handoff

See [handoff.md](2026-12-21-mobile-bearingkind-redesign/handoff.md).

## Constraints

- No backend, protocol, or `@taskflow/mobile-core` changes.
- Every section leaves `bun test` (running UI tests one file at a time from repo root due to `mock.module`), `bun --cwd packages/mobile run typecheck`, and `bun run lint` green with zero warnings.
- No `as any`, no disabled oxlint rules, no unused exports, no hardcoded theme hex values in UI components.
- Review completed implementation with Codex (`gpt-6.2-sol`) and verify on physical iPhone & iPad before finishing.
