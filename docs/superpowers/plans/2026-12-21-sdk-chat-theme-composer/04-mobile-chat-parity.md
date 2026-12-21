# Section 4: Mobile SDK Chat Parity (`packages/mobile`)

## Files

- `packages/mobile/src/session/UserTurn.tsx`
- `packages/mobile/src/session/WorkGroup.tsx`
- `packages/mobile/src/session/WorkItemRow.tsx`
- `packages/mobile/src/session/markdown-style.ts`
- `packages/mobile/src/session/PlanCard.tsx`
- `packages/mobile/src/session/ApprovalCard.tsx`
- `packages/mobile/src/session/QuestionCard.tsx`
- `packages/mobile/src/session/Composer.tsx`

## Changes

1. **`UserTurn.tsx`:**
   Use `theme.userBubble`, `theme.userBubbleBorder`, `theme.userBubbleForeground`, and asymmetric `borderBottomRightRadius: 6` so mobile user balloons match desktop.
2. **`WorkGroup.tsx` & `WorkItemRow.tsx`:**
   - Color-code tool verb badges using `theme.ansiCyan` (`read`), `theme.ansiBlue` (`search`), `theme.ansiGreen` (`edit`/`create`/`rename`), `theme.destructive` (`delete`), `theme.ansiYellow` (`run`), `theme.ansiMagenta` (`tool`) with subtle tinted pill backgrounds.
   - Give `WorkGroup` a subtle themed card container matching desktop.
3. **`markdown-style.ts`:**
   - Accent `h1`/`h2` with `theme.accent`.
   - Style inline `code` with `color: theme.ansiCyan` on `theme.card`.
   - Style `blockquote` with `borderColor: theme.planAccent` (`ansiMagenta`) and `backgroundColor: theme.planTint`.
4. **`PlanCard.tsx`, `ApprovalCard.tsx`, `QuestionCard.tsx`:**
   - `PlanCard`: `borderLeftWidth: 3`, `borderLeftColor: theme.planAccent`, `borderColor: theme.planBorder`, `backgroundColor: theme.planTint`, kicker in `theme.planAccent` (when proposed).
   - `ApprovalCard`: `borderLeftWidth: 3`, `borderLeftColor: theme.warning`, soft `theme.warningTint`.
   - `QuestionCard`: `borderLeftWidth: 3`, `borderLeftColor: theme.questionAccent`, `borderColor: theme.questionBorder`, `backgroundColor: theme.questionTint`, selected option rows highlighted in `theme.questionAccent`.
5. **`Composer.tsx`:**
   - When `planActive`, tint the capsule border (`theme.planBorder`) and options pill (`theme.planAccent` on `theme.planTint`).
   - Style the Interrupt pill with subtle warning tint (`theme.warningTint` / `theme.warning`) matching desktop, escalating to `theme.destructive` for Force stop.
   - Keep existing accessibility labels, test compatibility, and native iOS ergonomics intact.
