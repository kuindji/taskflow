# Section 3: Desktop Autogrowing Capsule Composer (`SdkComposer.tsx`)

## Files

- `packages/session-ui/src/components/SdkComposer.tsx`
- `packages/session-ui/src/components/SdkComposer.test.tsx`
- `packages/session-ui/src/components/SdkSessionView.test.tsx`

## Changes

1. **Floating dock + running whisper:**
   - Replace `border-t border-border/80 bg-card/90` with a soft fade dock (`bg-gradient-to-t from-background via-background/95 to-transparent px-3 pt-1.5 pb-3.5 sm:px-4`).
   - When `isRunning`, show a slim status whisper just above the capsule: pulsing `bg-accent` dot + `"Working…"` (or `"Stopping…"` when `interruptInProgress`), and an `Esc to interrupt` hint when `interruptOnEscape` is true.
2. **Unified autogrowing capsule container:**
   - Single container with `rounded-[22px]` when single-line and no attachments, switching to `rounded-[18px]` when multiline (`scrollHeight > 44`) or when `drafts.length > 0 || attachments.errors.length > 0`.
   - Surface: `bg-[color-mix(in_srgb,var(--card)_85%,var(--secondary))] border border-border shadow-md`, `focus-within` accent border + soft 3px ring (`color-mix(in srgb, var(--accent) 16%, transparent)`).
   - Plan mode (`planActive`): capsule border & soft fill tint in `var(--ansi-magenta, var(--accent))` so Plan mode is unmistakable.
   - Drag-over highlight when dragging image files over the composer.
3. **Inline attachment strip inside capsule:**
   - Render `ComposerAttachmentStrip` inside the top of the capsule container above a subtle `border-b border-border/45` divider whenever drafts or errors exist.
4. **Autogrowing textarea + bottom-anchored controls:**
   - Row uses `flex items-end gap-1 px-1.5 py-1.5`.
   - Leading controls: Attach (`📎`) circular `size-8` icon button + Options (`⚙`) button (`rounded-full`, expands to magenta-tinted `⚙ Plan` pill when `planActive`).
   - Textarea: `min-h-[32px] max-h-40 min-w-0 flex-1 resize-none bg-transparent py-1.5 px-1.5 text-base sm:text-sm leading-5`, autogrowing via a shared `measureTextarea` callback invoked from `useLayoutEffect` (on text and layout-changing states) AND a `ResizeObserver` on the textarea so pane resizes and Plan/Force Stop width changes rewrap cleanly.
5. **Custom themed options popover (`Radix RadioGroup`):**
   - Replace native `<select>` elements inside Radix `Popover.Content` with `RadioGroup.Root` + `RadioGroup.Item` from `radix-ui`:
     - `Effort` and `Permissions`: compact themed segmented radio groups (`aria-label="Effort"` / `aria-label="Permission mode"`), full arrow-key navigation and single roving tab stop. Plan highlights in `ansi-magenta`.
     - `Model`: scrollable checkmarked radio group (`aria-label="Model"`).
   - Preserve Escape close (without interrupting the running turn), focus return to trigger, outside-click behavior, unset initial value (`value={current ?? ""}`), and all three permission keys (`approvalPolicy`, `mode`, `permissionMode`).
6. **Smart-swap trailing controls (single consistent send rule for pointer + Enter):**
   - `hasDraftContent = text.trim().length > 0 || drafts.length > 0`
   - When `!isRunning`: circular `size-8 rounded-full bg-accent text-accent-foreground` Send button (`↑` icon, `aria-label="Send"`).
   - When `isRunning`:
     - Always render the Stop button (keyed stably so focus never jumps): circular `■` Interrupt (`aria-label="Interrupt"`), yellow `"Stopping…"` pill while interrupting, or red `"Force Stop"` pill (`aria-label="Force Stop"`) once armed.
     - Render Send (`↑`, `aria-label="Send"`, `disabled={!canSend}`) beside Stop whenever `hasDraftContent` is true (in every running state, matching `Enter` so pointer and keyboard share one rule). When `hasDraftContent` is false, hide Send so Stop cleanly occupies the right slot.
7. **Tests:**
   - Update `SdkComposer.test.tsx` and `SdkSessionView.test.tsx` to interact with the accessible `aria-label="Send"`, `aria-label="Interrupt"` / `"Force Stop"`, and custom radiogroup controls (`[role="radiogroup"][aria-label='Permission mode']` / `Model` / `Effort`), and add tests for capsule smart-swap, multiline radius state, and Plan-mode styling.
