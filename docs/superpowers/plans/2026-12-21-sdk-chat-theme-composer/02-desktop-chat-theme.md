# Section 2: Desktop SDK Chat Theme (`packages/session-ui`)

## Files

- `packages/session-ui/src/timeline/segments.ts` (+ `segments.test.ts`)
- `packages/session-ui/src/components/SdkTimeline.tsx`
- `packages/session-ui/src/components/SdkToolCallCard.tsx`
- `packages/session-ui/src/markdown/SdkMarkdown.tsx`
- `packages/session-ui/src/components/SdkProposedPlanCard.tsx`
- `packages/session-ui/src/components/SdkPendingApprovalCard.tsx`
- `packages/session-ui/src/components/SdkPendingUserInputCard.tsx`

## Changes

1. **Work-group category summary (`segments.ts` + `SdkTimeline.tsx`):**
   - Add `counts: { reads: number; edits: number; commands: number; searches: number; tools: number; todos: number }` to `WorkGroupSummary`.
   - In `WorkLogGroupRow`, flatten `counts` to scalar fields inside `useShallow` (`readCount`, `editCount`, `commandCount`, `searchCount`, `toolCount`, `todoCount`) so Zustand 5 shallow comparison stays stable.
   - Render compact colored category chips with literal Tailwind classes (`ansi-cyan`, `ansi-green`, `ansi-yellow`, `ansi-blue`, `ansi-magenta`) when `stepCount > 0`.
   - Observe `scroller`'s `clientHeight` via `ResizeObserver` in `TimelineTailScroller` so composer autogrow keeps a pinned timeline anchored to the bottom.
2. **User balloon (`SdkTimeline.tsx`):**
   - Replace `bg-secondary/90 border-border/70 rounded-2xl` with `rounded-2xl rounded-br-[5px] border border-[color-mix(in_srgb,var(--accent)_30%,var(--border))] bg-[color-mix(in_srgb,var(--accent)_13%,var(--background))] shadow-xs` (mixing against `--background` guarantees high contrast even on imported light themes whose `ansi.black` is black).
3. **Semantic tool verb badges (`SdkToolCallCard.tsx`):**
   - Replace muted verb prefixes with compact monospace pills tinted by category (all literal Tailwind classes):
     - `command_execution`: `$` badge in `ansi-yellow`
     - `file_change`: `Edited` / `Created` / `Renamed` in `ansi-green`, `Deleted` in `ansi-red`
     - `file_read`: `Read` in `ansi-cyan`
     - `file_search`: `Search` in `ansi-blue`
     - `tool_call`: `Tool` badge in `ansi-magenta` alongside `item.toolName`
4. **Theme-derived syntax highlighting & markdown accents (`SdkMarkdown.tsx`):**
   - Replace `oneDark` import with a static `Record<string, CSSProperties>` Prism theme object (`SDK_PRISM_THEME`) backed by `var(--ansi-*)`, `var(--ansi-comment)`, `var(--foreground)`, and transparent `<pre>` background on `bg-card`.
   - Style inline `<code>` with cyan-tinted surface (`border border-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_22%,transparent)] bg-[color-mix(in_srgb,var(--ansi-cyan,var(--accent))_12%,var(--secondary))] text-[var(--ansi-cyan,var(--accent))]`).
   - Style `h1`/`h2` with `text-accent`, and `blockquote` with `border-l-2 border-[var(--ansi-magenta,var(--accent))] bg-[color-mix(in_srgb,var(--ansi-magenta,var(--accent))_7%,transparent)] rounded-r-md py-1.5 pr-3 pl-3`.
5. **Attention cards (`SdkProposedPlanCard`, `SdkPendingApprovalCard`, `SdkPendingUserInputCard`):**
   - Plan card: `border-l-[3px] border-l-[var(--ansi-magenta,var(--accent))]`, subtle magenta-tinted surface & header badge, `bg-success text-success-foreground` primary approve button.
   - Approval card: `border-l-[3px] border-l-warning`, subtle warning-tinted surface & header badge, `bg-success text-success-foreground` primary allow button.
   - User input card: `border-l-[3px] border-l-[var(--ansi-cyan,var(--accent))]`, cyan header badge & cyan-tinted selected option rows, `bg-accent text-accent-foreground` submit button.
