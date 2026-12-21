# SDK Chat Visual Refresh & Autogrowing Capsule Composer

## Why

Taskflow's SDK chat was initially ported from t3code as a neutral monochrome chat UI. Meanwhile, Taskflow's theme system defines a full 16-color ANSI palette per theme (17 bundled themes including Catppuccin Mocha, Baby Sleep, Journal Dark, Journal Light, and Tokyo Night, plus user-imported themes), yet desktop CSS variables drop `cyan`, `magenta`, and bright chromatic roles, code blocks hardcode Prism `oneDark`, and the desktop composer renders 4–5 disconnected rounded rectangles side by side.

## Goals

1. **Preserve the proven chat structure:** agent responses remain full-width; owner messages remain right-aligned balloons; session options stay tucked behind a single composer button ([TSK-18](2026-12-18-composer-session-options-design.md)) with `Plan` visibly surfaced when active.
2. **Use the active Taskflow theme richly across both dark and light themes:** expose ANSI chromatic colors (`red`, `green`, `yellow`, `blue`, `magenta`, `cyan`) cleanly in shared CSS variables and contrast-checked `MobileTheme` tokens so every bundled and imported theme drives user balloons, work-log category chips/badges, markdown code highlighting, inline code, blockquotes, headings, and attention cards.
3. **Unify desktop and mobile around an autogrowing capsule composer:** replace desktop's disconnected button+textarea strip with a floating, unified stadium capsule (`rounded-[22px]` single-line, easing to `rounded-[18px]` when multiline or holding image drafts) that autogrows smoothly with bottom-anchored controls, inline attachment previews inside the top of the frame, custom themed session-options controls inside the popover, a subtle running whisper above the capsule, Plan-mode magenta accenting, and smart-swap Stop/Send ergonomics.
4. **Desktop + Mobile parity:** apply the same ANSI semantic palette and visual language to `packages/session-ui` (desktop/web) and `packages/mobile` (native React Native).

## Design

### 1. Theme ANSI Tokens (`@taskflow/shared`, `@taskflow/ui`, `@taskflow/mobile`)

- **`CssVariables` (`packages/shared/src/types/theme.ts` & `packages/shared/src/themes/derive.ts`):**
  Add 6 chromatic ANSI CSS variables derived from `colors.ansi` (overridable via `source.overrides`):
  - `--ansi-red`, `--ansi-green`, `--ansi-yellow`, `--ansi-blue`, `--ansi-magenta`, `--ansi-cyan`
- **Desktop Tailwind (`packages/ui/src/styles/global.css`):**
  Register `--color-ansi-{red,green,yellow,blue,magenta,cyan}` in `@theme inline` and provide Catppuccin Mocha fallback defaults in `:root`.
- **Mobile (`packages/mobile/src/lib/theme-build.ts`):**
  Extend `MobileTheme` with contrast-checked semantic chat colors derived from `ansi` + `accent` + `background`/`card`:
  - `ansiCyan`, `ansiMagenta`, `ansiYellow`, `ansiGreen`, `ansiBlue`, `ansiRed` (each ensured `>= 3.0:1` against `[background, card]`)
  - `userBubble` (`mixColors(accent, card, 0.14)`), `userBubbleBorder` (`mixColors(accent, border, 0.35)`)
  - `planAccent` (`ansiMagenta`), `planTint` (`mixColors(ansiMagenta, card, 0.08)`), `planBorder` (`mixColors(ansiMagenta, border, 0.4)`)
  - `questionAccent` (`ansiCyan`), `questionTint` (`mixColors(ansiCyan, card, 0.08)`), `questionBorder` (`mixColors(ansiCyan, border, 0.4)`)

### 2. Chat Timeline, Work Log & Markdown

- **Seamless Desktop Surface (`SdkSessionView.tsx`):**
  Match `TabBar` and `TerminalPane` by using `bg-card` for the SDK chat pane, pending-requests dock, and composer dock scrim — eliminating the background seam between pane headers and the chat body. Work-group containers and code blocks sit on a subtle 4% lifted surface (`color-mix(in srgb, var(--card) 96%, var(--foreground))`), and the capsule composer sits on a 7% lifted surface (`color-mix(in srgb, var(--card) 93%, var(--foreground))`).
- **User Balloons:**
  Right-aligned `max-w-[85%]`, asymmetric bottom-right corner (`rounded-2xl rounded-br-[5px]`), soft accent-tinted fill (`color-mix(in srgb, var(--accent) 13%, var(--card))`), subtle accent hairline border (`color-mix(in srgb, var(--accent) 30%, var(--border))`).
- **Work Log Groups & Tool Rows:**
  - Extend `WorkGroupSummary` in `packages/session-ui/src/timeline/segments.ts` with category counts (`reads`, `edits`, `commands`, `searches`, `tools`, `todos`).
  - Collapsed/expanded work-group header shows compact color-coded category chips (`1 read` cyan, `1 edit` green, `1 cmd` yellow, `1 search` blue, `1 tool` magenta) alongside the step count and live preview.
  - Each `SdkToolCallCard` row uses a crisp monospace category badge (`Read` cyan, `Search` blue, `Edit`/`Created`/`Renamed` green, `Deleted` red, `$` yellow, `Tool` magenta) with tinted fill and subtle border.
- **Markdown & Theme-Derived Code Highlighting (`SdkMarkdown.tsx`):**
  - Replace hardcoded `oneDark` Prism object with a CSS-variable style map using `--ansi-magenta` (keywords), `--ansi-blue` (functions), `--ansi-green` (strings), `--ansi-yellow` (types/classes/numbers/constants), `--ansi-cyan` (operators/regex/urls), `--ansi-red` (tags/properties/deleted), `--muted-foreground` (comments), `--foreground` (base), transparent background inside `bg-card`. Works seamlessly on dark and light themes.
  - Inline code: subtle cyan-tinted pill (`color-mix(in srgb, var(--ansi-cyan, var(--accent)) 12%, var(--secondary))` with `text-ansi-cyan` / fallback).
  - Headings: `h1`/`h2` accented with `text-accent`; blockquotes use a `border-l-2 border-ansi-magenta/70 bg-ansi-magenta/5` rail.
- **Attention Cards (`SdkProposedPlanCard`, `SdkPendingApprovalCard`, `SdkPendingUserInputCard`):**
  - Left 3px semantic rail + subtle tinted header/surface:
    - Plan: `ansi-magenta` rail & header tint (`Approve & implement` uses `success` fill)
    - Approval: `warning` / `ansi-yellow` rail & header tint (`Allow once` uses `success` fill)
    - User input / Question: `ansi-cyan` rail & header tint (selected options highlighted in `ansi-cyan`, `Submit` uses `accent` fill)

### 3. Autogrowing Capsule Composer (`SdkComposer.tsx` & `packages/mobile/src/session/Composer.tsx`)

- **Floating Dock:** soft top fade scrim (`bg-gradient-to-t from-background via-background/95 to-transparent`) instead of a hard `border-t bg-card/90` bar.
- **Running Whisper:** subtle single-line status above the capsule when `isRunning` (pulsing `--accent` dot + `"Working…"` and optional `Esc` hint when `interruptOnEscape` is true).
- **Capsule Container:**
  - Single unified rounded shell (`rounded-[22px]` single-line, transitioning to `rounded-[18px]` when multiline or when attachments/errors are present).
  - Subtle elevated fill (`color-mix(in srgb, var(--card) 85%, var(--secondary))`), crisp border, `--accent` focus ring, and unmistakable `--ansi-magenta` border + soft tint when **Plan mode** is active.
  - **Inline Attachments:** `ComposerAttachmentStrip` lives *inside* the top of the capsule above a hairline divider.
  - **Autogrowing Textarea:** `min-h-[32px]` up to `max-h-40` (`160px`), resetting & measuring `scrollHeight` on input, with bottom-anchored (`items-end`) controls.
  - **Leading Controls:** Attach (`📎`) circular icon button + Session Options (`⚙`) button (lights up as a magenta `⚙ Plan` pill when Plan mode is active).
  - **Themed Options Popover:** replaces raw native `<select>` elements with accessible custom themed controls (`role="radiogroup"` segmented pills for Effort & Permission mode; scrollable checkmarked listbox/buttons for Model) while preserving keyboard escape/focus return and exact `onSetConfig` payloads.
  - **Trailing Smart-Swap Action:**
    - Idle: circular `↑` Send button (`aria-label="Send"`).
    - Running + empty input (or `showForceStop` / `interruptInProgress`): Stop button replaces Send (`■` circular button for Interrupt, expanding cleanly to `"Stopping…"` / red `"Force Stop"` pill when armed).
    - Running + user typing a follow-up (and not force-armed): compact circular `■` Interrupt sits cleanly beside circular `↑` Send.

## Non-Goals

- No backend protocol or `SdkTurnItem` schema changes.
- No changes to `packages/ui/src/components/appearance/` or `electron/src/main.ts`.
- No new npm/bun dependencies.
