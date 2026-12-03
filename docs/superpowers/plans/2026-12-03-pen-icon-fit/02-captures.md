# Section 2: before/after captures, before anything is pushed

Starts after owner gate 1 (picks in `handoff.md`). If the owner struck anything: in `main/`, update `STAND_INS`/`FIT_EXEMPT`, rerun `fit.ts --write`, `export.ts`, pen-icons `generate`, preview, change list; new commit; don't push.

Input: `docs/design/pen-icon-fit-changes.md` in `main/`. Capture every place it marks as capturable, nothing else. Output: one static before/after page per consumer under the session scratchpad, served for the owner.

## Task 1: candidate and base worktrees

- [ ] In `main/`: `git worktree add --detach <scratch>/bk-after HEAD` and `git worktree add --detach <scratch>/bk-before <base>` (worktrees share the clone's objects, so the unpushed commits are visible). `bun install --frozen-lockfile` in each.
- [ ] In `bk-after` only, simulate adoption (never committed): copy each changed master into `apps/baby-sleep-tracker/src/assets/icons/` and `apps/rookshade/src/assets/icons/` where a file of that id exists (Rookshade marks come from `rookshade/`); run BST's `scripts/generate-pen-icons.ts` (writes sources, tab and watch PNGs) and Rookshade's `scripts/generate-pen-icons.ts`; run `packages/journal-app/scripts/generate-tab-icons.ts` if a tab id changed. Write down the exact commands: Section 3 repeats them in the product clones.
- [ ] Sanity: in `bk-after`, `git status` lists only files derived from changed ids.

## Task 2: Baby Sleep Tracker

- [ ] Visual-review gallery (`apps/baby-sleep-tracker/scripts/visual-review-gallery/`, package scripts `visual-review:campaign` / `visual-review:capture` / `visual-review:gallery`; how to run: `docs/baby-sleep-tracker/plans/2026-10-10-visual-pass-gallery/` handoff). Capture `bk-before` and `bk-after` into **separate scratch roots** (the manifest replaces entries per case, so one root can't hold both). Only scenarios showing a changed id, `en`, one device configuration at a time (`ios-compact`, then `android-default` only if an Android-only place is listed). Port 8081 per `AGENTS.md`; don't run two Expo servers on it at once.
- [ ] Also the dev screen `src/app/dev/pen-icons.tsx` (all icons) before and after, and the tab bar (PNG tab icons).
- [ ] Check every requested case produced frames; build a static page pairing the two manifests by case.

## Task 3: Journal, Rookshade

- [ ] Journal (`packages/journal-app` uses `@mobile-apps/pen-icons` directly, plus tab PNGs): simulator screenshots per changed place, the way `docs/journal/plans/2026-11-29-pen-icons/handoff.md` verified its rollout. iOS only unless an Android-only place is listed.
- [ ] Rookshade: only places the change list names; same approach.

## Task 4: website, ui-showcase, Taskflow

- [ ] Website: `web/bearingkind` `bun run preview` (or `build` + serve) in each worktree; screenshot the slices the change list names (BST, Journal, Rookshade slices) via a Taskflow browser tab.
- [ ] ui-showcase: listed as "regenerated, not captured" unless the owner asked otherwise.
- [ ] Taskflow: screenshot the places first (sandbox recipe: `../2026-12-02-pen-icons/handoff.md`, "Sandbox recipe that worked": flow panel transport at 8–10 px, edit/pencil, copy, archive, server indicator, radio `dot`), then `bun scripts/sync-pen-icons.ts --from <scratch>/bk-after`, screenshot again, then restore the file (`git checkout -- packages/ui/src/components/pen-icons/sources.generated.ts`); Section 4 syncs again from the pushed state. Save a copy of the candidate file in the scratchpad so Section 4 can compare.

## Task 5: owner gate 2

- [ ] Shut down every simulator/emulator and stop Expo servers. Keep the pages served (one server, one index page linking per-consumer pages). Keep the worktrees until the gate is answered (record paths in `handoff.md`).
- [ ] **Owner gate 2**: `handoff.md` gets the URL, the per-app change list (consumer → ids → places → captured y/n), anything not captured and why. Question: approve for push.
