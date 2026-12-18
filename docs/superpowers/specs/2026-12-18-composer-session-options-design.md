# Composer session options behind one button (TSK-18)

## Why

The owner rarely changes model, effort or permission mode after an SDK session starts:
"No need to spend space on them." Today the composer gives them permanent space.

- Desktop (`packages/session-ui/src/components/SdkComposer.tsx`): a full row of three
  `<select>`s (Model, Effort, Permission mode) above the prompt box.
- Mobile (`packages/mobile/src/session/Composer.tsx`): a permission chip ("Default ▾") on its
  own line above the input pill. Mobile has no model or effort control.

## Goal

The composer spends no row on session options on either platform. Options stay one tap away,
because permission mode includes Plan, which is still worth switching mid-session.

Non-goals: changing which options exist, how `setConfig` works, or the new-session flow.
Anti-goal: hiding a state that changes agent behaviour without any sign of it (see "Plan shows").

## Approaches considered

1. **One settings button in the input row (chosen by the owner).** No extra row; options open
   in a popover (desktop) or action sheet (mobile).
2. Move the options out of the composer completely (tab context menu, header ⋯ menu). Most
   space, but hard to find when needed.
3. A preference "Show session options in composer", off by default. More code for a preference
   the owner has already stated.

## Design

### Desktop (`SdkComposer`)

- Remove the config row.
- Add one compact icon button (settings icon, supplied by the host as `composerOptionsIcon`
  because `session-ui` has no icon set) at the leading edge of the prompt row, same height as
  Send. As built, desktop passes no option lists, so each select shows only the current value. `aria-label="Session options"`. Rendered only when the row would have been
  (`hasConfigBar`), and disabled under the same `disabled` condition.
- Clicking opens a small popover anchored to the button containing the existing three selects
  with their labels, same behaviour and `onSetConfig` calls as today. Escape and outside click
  close it; focus returns to the button.
- The select markup moves into the popover unchanged where possible, not duplicated.

### Mobile (`Composer`)

- Remove the chip line above the input pill.
- Add the same kind of icon button inside the pill, at the leading edge, 32pt like the input's
  min height, `accessibilityLabel="Session options"`.
- Tapping opens the existing Permissions action sheet (`pickPermission`) unchanged. Mobile keeps
  its current scope: permission mode only, no model or effort.

### Plan shows (my call, owner can override)

When the current permission mode is Plan, the button shows a short "Plan" text next to the icon
(desktop and mobile), so a mode that stops the agent from editing is never invisible. Any other
value shows the icon alone. The accessibility label includes the current permission mode on both
platforms.

## Left to the builder

- Popover implementation: use whatever popover/menu primitive `session-ui` already has or can
  take without a new dependency; a plain absolutely-positioned panel is fine.
- Icon choice from the existing icon set (Pen icons on desktop; mobile's existing glyph approach).
- Tests: update `SdkComposer.test.tsx` (options reachable through the button, Plan label shown)
  and any mobile tests touching the chip.
