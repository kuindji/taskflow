# Owner gate 2: captures

Pages: `http://127.0.0.1:8765/` (index → one page per consumer; side by side, hold-to-compare, auto-flip). Source: `~/.cache/pen-icon-fit/pages/`, built by `~/.cache/pen-icon-fit/scripts/build-pages.ts`. Before = BK `013d7014a`; after = `ac3fccec6` + the Section 3 adoption recipe in scratch worktree `bk-after` (never committed). Output hashes: `reviews/gate2-outputs.json`.

## Per consumer: ids → captured

| Consumer | Captured places | Changed ids captured in the app | Not captured (why) |
|---|---|---|---|
| BST (iOS compact, gallery) | 15 scenarios + dev screen | calendar, check, edit, help, more, notes, star-on, time, trends; tab PNGs notes/calendar/trends; all 14 on the dev screen `app.pen-icons` | share-android (Android only; AVD `BabySleep6BLocal` gone), share-ios (header share button on no captured scenario), success/error/info (no scenario raises a toast). All 5 on the dev screen. |
| Journal (iOS, Journal Dev) | 11 screens | calendar, check, edit, more, journal/journal, photos, more-circle (tab PNGs), play, tag, quote, mic, audio (toolbar), sparkles, sound-on, contrast, highlights, warmth, record, locate | help, time, caption, sound-off, photo-missing, processing, grip, flip, delete, audio in tray/sheet, success/error/info toasts: states the flow doesn't reach (listed on the page) |
| Rookshade (iOS, Debug) | 3 screens | check (Labyrinth solved mark), rookshade/exit, rookshade/goal, help | puzzle-pack solved mark (none solved; same copy captured), calendar/time/more/success/error/info (packages/ui fields, menus, toasts not on game screens; same masters as BST) |
| Website | 7 | notes, calendar, trends, edit (BST slice); more (Journal slice); help (Rookshade slice) | none |
| ui-showcase | 0 | none | check (icon-set screen, forms checkbox): showcase doesn't render on web. Static output: `Unable to resolve "./wa-sqlite/wa-sqlite.wasm"` (expo-sqlite web worker); in single mode `Keyboard.default.metrics is not a function` (`packages/ui/src/components/Toast.tsx:107`), then `Appearance.default.setColorScheme is not a function` (`apps/ui-showcase/src/app/_layout.tsx:51`). Native iOS would be the alternative. |
| Taskflow (sandbox) | 24 | 38 of 42 | dot (no radio menu), server-off + wifi-off (no offline remote), pull-request (needs a GitHub remote) |

## Questions

1. Approve for push?
2. Routes for what wasn't captured (`main/` isn't pushed until each has one): ui-showcase `check` (adopt unpreviewed, or a native iOS capture); BST share-android/share-ios/toasts, Journal's unreached states, Rookshade's packages/ui places (accept the dev-screen/other-app evidence, or ask for more captures).
3. Accept the red window between the `main/` push and each product clone's adoption commit (`apps/rookshade/src/pen-icons.test.ts` and `packages/journal-app/src/tab-icons.test.ts` fail on `origin/main` for minutes; no release of those apps cut in that window)?
