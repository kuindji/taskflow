# Menu, dialog and button polish (TSK-54)

## Why

Menus, dialogs and buttons on desktop look "a bit cheap". They should be subtle and classy. The owner's
pointers: smaller font sizes and better animations. The owner compared three live variants and picked
**A, "Quiet"** (2026-12-22).

## Goals

- One quiet look for every menu, dialog, popover, select and tooltip, defined in one place.
- 12px text, a neutral highlight, and the accent colour kept for the main button.
- Short fades with a few pixels of drift. Nothing zooms. Things fade out as well as in.
- It holds up in every bundled theme, including Journal Light.

## Not in scope

- The mobile app and the TUI.
- The layout inside Settings, Appearance, Schedules and Flows. They keep their frame and pick up the new
  buttons, fields and animation.
- Hand-made `<button>` elements such as rows and tabs.
- The chat composer and its cards, which follow the chat font settings. The exceptions are the two chat menus
  listed under Menus.

## Approaches

Look (owner's pick):

- **A, Quiet: picked.** 12px, neutral highlight, 3px drift. The most restrained.
- B, Native: 13px, modelled on macOS, instant open. Keeps the bright accent highlight.
- C, Soft: translucent, gliding highlight, framed dialogs. More character, but it draws attention to itself.

How it is built (Claude's call):

- **One shared style module that every primitive reads: picked.** The same class strings are pasted into the
  context menu, dropdown, select and popover files today, which is how they drifted apart.
- Editing each file in place: smaller diff, but the copies stay.
- Overriding through global CSS on `data-slot`: fights the Tailwind classes at the call sites.

## Look

`fg N%` means the theme's foreground at N% opacity. Hairline is `fg 11%`.

| Part | Value |
|---|---|
| Menu surface | `--card`, hairline border, 8px radius, 4px padding, soft two-layer shadow, lighter on light themes |
| Menu row | 12px on a 16px line, 5px 8px padding, 5px radius, 13px icons |
| Row highlight | `fg 8%`, text colour unchanged. Delete rows: `--ansi-red` text, highlighted with a 14% tint of it |
| Separator | hairline, inset 8px |
| Dialog | `--card`, hairline border, 10px radius, 16px padding, 12px gaps |
| Dialog text | title 13px semibold, body and labels 12px, labels in `--ansi-comment`. Labels lose the uppercase and wide tracking |
| Backdrop | black at 37% on dark themes, about 30% on light |
| Fields | input, select and textarea: 28px high (textarea grows), 12px, 6px radius, `--background` fill, hairline border |
| Buttons | default 28px, `sm` 26px, `xs` 22px, 12px text (`xs` 11px), 6px radius |
| Icon buttons | `icon` 28px, `icon-sm` 26px. `icon-xs` and `icon-2xs` keep their size |
| Tooltip | same colours as now, 11px, fade only |

Button colours:

- **Main** (`default`): accent. The hand-written accent overrides in eight dialogs go away.
- **Secondary**: `fg 8%`, hover `fg 13%`. Always used for Cancel.
- **Outline**, **ghost**: hover `fg 8%`.
- **Destructive**: `--ansi-red` text on a 10% tint of it, hover 14%. (Planned as 15% and 24% of `--destructive`, but that measured as
  low as 2.5:1. `--ansi-red` and `--ansi-comment` are the theme's own contrast-corrected versions, good up to 14%.)

Dialog footers always use `sm` buttons.

## Motion

| | Open | Close |
|---|---|---|
| Menu, select, popover | 130ms, fade and 3px drift from the trigger side | 90ms fade |
| Submenu | 110ms, fade and 3px drift sideways | 90ms fade |
| Dialog | 180ms, fade and 5px rise | 90ms fade |
| Backdrop | 160ms fade | 90ms fade |
| Button hover | 100ms, colours only | |

Opening uses `cubic-bezier(.2, 0, 0, 1)`. With the system's Reduce Motion on, the drift goes and the fade stays.

## Constraints

- **Closing animation over the built-in browser.** Menus lost their closing animation on purpose
  (`9ed4bbb4`): `overlayRects()` ignores an element once it is `data-state="closed"`, so the browser view came
  back over a menu that was still fading. An overlay must count as covering until it unmounts. The browser then
  returns 90ms later than today.
- A closing menu must not take clicks. Right-clicking another row while one menu fades must still open the new
  one at the pointer, with the right focus afterwards (`menu-primitives.test.tsx` covers the current behaviour).
- Highlight, text and the tinted delete button must stay readable in all 17 bundled themes. Raise the tint
  or adjust the text colour if a theme falls short.
- No new dependencies.

## Menus

`context-menu`, `dropdown-menu`, `select` and `popover` read the shared module. The media menu
(`MediaActions.tsx`) and the approval menu (`SdkPendingApprovalCard.tsx`) live in `session-ui`, which cannot
import from `ui`, so they take the same values by hand.

## Claude's calls, for the owner to check

- Menus and dialogs keep the system font. They ignore the interface font from Settings today, because they
  render outside the element that sets it.
- The main button becomes accent-coloured everywhere, not only in dialogs.
- Field labels lose their uppercase style everywhere, Settings included.
- Fields shrink everywhere, so they match the buttons next to them.

## Left to the builder

- Names and location of the shared style module.
- Which leftover size and colour overrides at call sites to remove. Any that fight the new look should go.

## Done when

- The app matches variant A in Baby Sleep and Journal Light, checked in the running app.
- Every dialog has been opened once and none has clipped or cramped content.
- A menu and a dialog closing over a browser tab fade cleanly.
- Type check, lint and UI tests pass.
