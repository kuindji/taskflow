# Section 2: before/after captures, before anything is pushed

Starts after owner gate 1 (picks in `handoff.md`). If the owner did not allow scratch writes to product paths, skip the `bk-after` adoption simulation and the BST/Journal/Rookshade captures and list them as not captured. Section 3 can't adopt without Section 2's command record and output hashes, so gate 2 then asks the owner to pick a route for those consumers: allow the scratch writes after all (rerun Task 1 and the product captures, back to gate 2), or adopt unpreviewed (Section 3 records its own outputs' hashes instead of comparing). Without a pick, Section 3 doesn't start. If the owner struck anything: in `main/`, update `STAND_INS`/`FIT_EXEMPT`, rerun `fit-references.ts`, `fit.ts --write`, `export.ts`, pen-icons `generate`, preview, change list; all `--check`s clean; new commit; don't push.

Input: `docs/design/pen-icon-fit-changes.md` in `main/`. Capture every place it lists, for every consumer (it is the only capture list; no fixed lists below override it). Anything not captured is named at gate 2 with why. Output: one static before/after page per consumer under the session scratchpad, served for the owner.

## Task 1: candidate and base worktrees

- [ ] In `main/`: `git worktree add --detach <scratch>/bk-after HEAD` and `git worktree add --detach <scratch>/bk-before <base>` (worktrees share the clone's objects, so the unpushed commits are visible). `bun install --frozen-lockfile` in each.
- [ ] In `bk-after` only, simulate adoption (never committed): copy each changed master into `apps/baby-sleep-tracker/src/assets/icons/` and `apps/rookshade/src/assets/icons/` where a file of that id exists (Rookshade marks come from `rookshade/`); run BST's `scripts/generate-pen-icons.ts` (writes sources, tab and watch PNGs) and Rookshade's `scripts/generate-pen-icons.ts`; run `packages/journal-app/scripts/generate-tab-icons.ts` if a tab id changed. Write down the exact commands: Section 3 repeats them in the product clones.
- [ ] Sanity: in `bk-after`, `git status` lists only files derived from changed ids.

## Task 2: Baby Sleep Tracker

- [ ] Prerequisites (`docs/baby-sleep-tracker/visual-review/README.md`, "Before it"): a current Debug build of the acceptance app (the README names it) installed on the `ios-compact` simulator; Metro started **from the worktree being captured** (`bk-before`, then `bk-after`) with `EXPO_PUBLIC_VISUAL_REVIEW=1`; the gallery's Metro check only asks whether *a* packager answers, so confirm the server's cwd (`lsof -p <pid> | grep cwd`) before each run. If another session holds 8081, start Metro on a free port and set `VISUAL_REVIEW_METRO_PORT` for capture and gallery; on Android also write the AVD's `debug_http_host` = `localhost:8081` (README, same paragraph). Stop Metro between revisions.
- [ ] Visual-review gallery (`apps/baby-sleep-tracker/scripts/visual-review-gallery/`, package scripts `visual-review:campaign` / `visual-review:capture` / `visual-review:gallery`; how to run: `docs/baby-sleep-tracker/plans/2026-10-10-visual-pass-gallery/` handoff). Capture `bk-before` and `bk-after` with `--root <scratch>/bst-before` and `--root <scratch>/bst-after` (the manifest replaces entries per case, so one root can't hold both; never the default root). Only scenarios showing a changed id, `en`, one device configuration at a time (`ios-compact`, then `android-default` only if an Android-only place is listed). Port 8081 per `AGENTS.md`; don't run two Expo servers on it at once.
- [ ] Also the dev screen `src/app/dev/pen-icons.tsx` (all icons) before and after, and the tab bar (PNG tab icons).
- [ ] Check every requested case produced frames; build a static page pairing the two manifests by case.

## Task 3: Journal, Rookshade

- [ ] Journal (`packages/journal-app` uses `@mobile-apps/pen-icons` directly, plus tab PNGs): simulator screenshots per changed place, the way `docs/journal/plans/2026-11-29-pen-icons/handoff.md` verified its rollout. iOS only unless an Android-only place is listed.
- [ ] Rookshade: only places the change list names; same approach.

## Task 4: website, ui-showcase, Taskflow

- [ ] Website: `web/bearingkind` `bun run build` then `bun run preview` in each worktree (preview refuses without `dist/`); screenshot the slices the change list names (BST, Journal, Rookshade slices) via a Taskflow browser tab.
- [ ] ui-showcase: capture the screens the change list names (e.g. Rookshade gallery's solved `check`), via `bun run --cwd apps/ui-showcase web -- --port 8082` in each worktree (the script is `expo start --web`, no port of its own) and a Taskflow browser tab; if web can't render a place, say so at gate 2.
- [ ] Taskflow: places = the change list's Taskflow ids mapped to call sites (`grep` the `PenIcon` names in `packages/ui`, e.g. Search panel's match-case for `case-sensitive`); sandbox recipe: `../2026-12-02-pen-icons/handoff.md`, "Sandbox recipe that worked". Ids with no in-app call site (`dot`, see that handoff) are listed as not capturable. Copy `packages/ui/src/components/pen-icons/sources.generated.ts` to the scratchpad first (`sources.before.ts`), screenshot, run `BEARINGKIND_ROOT= bun scripts/sync-pen-icons.ts --from <scratch>/bk-after`, screenshot again, save the candidate as `sources.after.ts`, then restore by copying `sources.before.ts` back (not `git checkout`, which would drop any local edits) and check `git status` shows the file as it was. Section 4 syncs again from the pushed state.

## Task 5: owner gate 2

- [ ] Shut down every simulator/emulator and stop Expo servers. Keep the pages served (one server, one index page linking per-consumer pages). Keep the worktrees until the gate is answered (record paths in `handoff.md`).
- [ ] Write `reviews/gate2-outputs.json` (Taskflow repo, committed with the handoff): per consumer, the input revisions (`main/` HEAD, the product clone's `origin/main` at capture time) and the input tree hashes (`git rev-parse HEAD:<path>` in `bk-after` for each generator script, each app's icon folder, `packages/pen-icons`, `assets/baby-sleep-tracker/icons`), plus every tracked output path the adoption wrote in `bk-after` (and Taskflow's `sources.after.ts`) → sha256. Section 3 and 4 compare against it; the scratchpad does not survive the session.
- [ ] **Owner gate 2**: `handoff.md` gets the URL, the per-app change list (consumer → ids → places → captured y/n), anything not captured and why. Questions: approve for push; accept that between the `main/` push and each product clone's adoption commit (same session, minutes apart) `origin/main` has stale Rookshade copies and Journal tab PNGs, so `apps/rookshade/src/pen-icons.test.ts` and `packages/journal-app/src/tab-icons.test.ts` fail there and no release of those apps is cut in that window.
