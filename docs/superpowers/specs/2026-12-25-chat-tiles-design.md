# Chat background tiles (TSK-89)

## Why

The owner asked for background tiles behind chats, "veeery subtle". BearingKind's other apps
(Baby Sleep Tracker, Journal, MailTray, TaskTray) each have a hand-drawn tile; Taskflow has none.
Seen first in previews: `docs/superpowers/plans/2026-12-25-chat-tiles/previews/`
(`index.html` for desktop, `mobile.html` for iPhone and iPad).

## What it does

- SDK chats get the Doodles tile behind their messages, on desktop, web, iPhone and iPad.
- The tile stays still while messages scroll over it. It repeats every 384 px (pt on the phone),
  is drawn in the theme's accent colour, and never takes clicks or is read by screen readers.
- It is equally faint on every theme, bundled or imported (see Strength).

Not included: terminals, sidebars, settings, file and diff panes, and a setting to turn it off
(proposal: add one only if the owner misses it).

It has failed if text is any harder to read, or if the tile is the first thing you notice.

## Approaches

**Which drawing**

| | Trade-off |
|---|---|
| **Doodles (chosen)** | Same kind of wall as the other apps; turns into texture behind text |
| Marks | The quietest, but in a chat full of code the signs can look like stray characters |
| Flow lines | The most Taskflow, but the lines can look like underlines behind agent text |

**How strong**

| | Trade-off |
|---|---|
| One fixed percentage | Simplest, but uneven: 4 % is weaker on Kanagawa's desktop chat than on Rose Pine's |
| **Worked out from the theme (chosen)** | One small shared function; covers imported themes too |

**How the phone draws it**

| | Trade-off |
|---|---|
| React Native `ImageBackground` | No native code, but it adds a view in front of the page, which broke glass headers in the BearingKind apps |
| **Native tile view (chosen)** | Copies BearingKind's `packages/tile-background` (iOS part); needs a new TestFlight build |

## Design

**Drawing.** The Doodles spec moves from the preview's `tiles.ts` (`workshop`, seed 89) to
BearingKind's `web/bearingkind/src/drawings/`, next to the other apps' tiles, and is exported to
`assets/taskflow/background/`. Geometry, order and seed stay as previewed. As with the icons,
Taskflow keeps its own copy of the output, and its build never reads BearingKind.

**Strength.** A function in `packages/shared/src/themes/` takes the ink and the background and
returns the opacity at which their contrast is 1.065:1, at most 8 %. That gives 3.1–6.6 % on the 17
bundled themes: 4.0 % for Baby Sleep on desktop, 5.1 % on the phone. An unreadable colour gives 0,
so there is no tile rather than a wrong one.

**Desktop and web.** `deriveTheme` adds the strength as a CSS variable, for accent on `--card`.
`SdkSessionView` gets one layer behind the timeline: the accent colour, masked by the tile. Code
blocks, balloons and cards keep their own fill, so the tile doesn't show through them. The tile
is one WebP file at 2×, about 40 KB.

**iPhone and iPad.** `buildMobileTheme` works out its own strength, for accent on `background`.
The native view paints the background and the tile behind chats and saved transcripts only. The
header and message box already fade into the plain background, so the tile fades out under them.

Since TSK-97 the iPhone has the tile behind its other pages too (`PageBackdrop` in
`packages/mobile/src/ui/PageBackdrop.tsx`), under their glow. Sheets and terminals stay plain, and so do
the iPad's pages.

## Checks

- Unit tests for the strength function: every bundled theme lands on the target, the cap holds,
  and an unreadable colour gives 0.
- Desktop: Baby Sleep, Journal Light and Kanagawa, in a wide and a narrow pane; long-chat
  scrolling compared with the tile on and off.
- iPhone and iPad: a chat, a transcript, a theme change while a chat is open, rotation, and the
  glass header.

## The builder decides

Names of the variable, function and module; how the image is loaded; the script that copies the
files over.
