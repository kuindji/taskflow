# Pen icon fit Implementation Plan

> **For agentic workers:** this work runs as a chain of Taskflow sessions: follow [`2026-12-03-pen-icon-fit/chain.md`](2026-12-03-pen-icon-fit/chain.md) and read [`handoff.md`](2026-12-03-pen-icon-fit/handoff.md) first. Steps use checkbox (`- [ ]`) syntax.

**Problem (2026-12-03, owner):** after TSK-7 every Taskflow icon looks smaller. Measured: the Pen drawings fill on average 94% of the extent of the Lucide icon they replaced, some far less (play 72%, edit 73%, pause 76%, stop 85%, server 86%, copy 87%, archive 89%), with a thinner outline (1.6 vs Lucide's 2 units). The short ones are not Taskflow-only: `edit`, `journal/play`, `journal/pause` are shared with Baby Sleep Tracker (BST), Journal and the website. Every folder averages the same ~19.7-unit extent; the problem is per icon, not per set.

**Goal:** every Pen icon that stands in for another icon is at least as large as that icon, in every app that draws it, and the rule is enforced so the next set (TaskTray is about to switch to Pen icons) cannot repeat the miss.

**Architecture:** a fit step in BearingKind's Pen sketch code (`main/` clone). For each drawing with a reference icon, measure the Pen ink box and the reference's ink box (both rasterised from fixed data on a padded canvas); when the Pen is under tolerance, scale its geometry (`mapArt`, `wk = 1`: pen weight stays uniform) and shift it into the box. The final transform is stored in a committed table that `export.ts` replays without rasterising. A guard test in the `packages/pen-icons` workspace fails on any undersized or unreferenced drawing. `main/` regenerates the masters, `packages/pen-icons` and docs; the product apps' own copies are regenerated only in a throwaway candidate worktree for captures, and adopted in each product clone after the owner approves.

**Tech Stack:** Bun, TypeScript, the Pen sketch code (`geom.ts`, `art.ts`, `taskflow-art.ts`, `render.ts`, `export.ts`), sharp, each app's capture tooling.

## Sections

| # | File | Where | Ends with |
|---|---|---|---|
| 1 | [01-fit-rule.md](2026-12-03-pen-icon-fit/01-fit-rule.md) | BearingKind `main/` | references, fit table, guard, fitted masters + `packages/pen-icons`, README rule, preview page, change list; committed, not pushed; **owner gate 1** |
| 2 | [02-captures.md](2026-12-03-pen-icon-fit/02-captures.md) | scratch worktree + Taskflow (uncommitted) | before/after captures of every changed place: BST, Journal, Rookshade, website, Taskflow; **owner gate 2** |
| 3 | [03-adopt.md](2026-12-03-pen-icon-fit/03-adopt.md) | `main/`, then `baby-sleep/`, `rookshade/`, `journal/` | `main/` pushed; each product clone adopts and pushes |
| 4 | [04-taskflow.md](2026-12-03-pen-icon-fit/04-taskflow.md) | Taskflow | re-sync committed, not pushed |

## Global Constraints

- BearingKind clone ownership (`AGENTS.md`, "Which clone am I in?"): `main/` writes `assets/`, `packages/pen-icons`, `web/`, `scripts/`, `apps/ui-showcase`, docs outside product folders. It **never** writes `apps/baby-sleep-tracker`, `apps/rookshade`, `apps/journal`, `packages/journal-*`, `docs/baby-sleep-tracker`, `docs/journal`, `docs/rookshade`. Those change only in their own clone (`baby-sleep/`, `rookshade/`, `journal/`), in Section 3. Reading anything is fine.
- BearingKind sync: `git pull --ff-only` before starting in any clone; on a rejected push `git fetch origin && git rebase origin/main`, recheck, push. No merge commits, no branches. Stage only files you changed (other agents commit in every clone).
- Ephemeral worktrees under the session scratchpad (`git worktree add --detach`) are allowed for captures; never commit in them; `git worktree remove` them before the session ends. Never check out another commit in a real clone.
- Never edit exported SVGs, `*.generated.*` files or generated PNGs by hand; their generators write them.
- BearingKind checks before every commit in `main/`: `bun run typecheck:assets`, `bun run test -- --workspace packages/pen-icons` (never a bare or relative-path `bun test`, see `AGENTS.md`), `bunx oxlint --max-warnings 0 <changed lintable files outside assets/>` when there are any, and root `bun run typecheck` + `bun run lint` when `packages/`, `web/` or `apps/` changed. Product clones: the same plus their app's test workspace.
- New sketches under `assets/baby-sleep-tracker/icons/source/` (`S/` below) that should be checked go into `S/tsconfig.json` `files`. Generated JSON is written already formatted the way the repo's formatter writes it (`AGENTS.md` formatting rules), so a format run doesn't make `--check` fail; or it is added to the formatter's ignore list.
- Previews over loopback only (Taskflow's browser refuses `file://`): `python3 -m http.server 8765 --bind 127.0.0.1 --directory <dir>` in the background, `taskflow-cli devserver add --pid <pid> --label "Pen fit previews :8765"`, `taskflow-cli browser open "http://127.0.0.1:8765/<file>" --label "…"`. Stop and `devserver remove` before the session ends, except at an owner gate (record pid + command in `handoff.md`).
- Simulators/emulators: boot only the one you are capturing with; shut it down when done.
- Pen weight: do **not** change `ICON_PEN` or any line width. Fit changes geometry only. Stroke weight is a separate owner question, out of scope.
- Taskflow: bun only; no `as any`; no unused exports; no disabled oxlint rules; `bun fmt <paths>` only; don't push. Commits in all repos: no `Co-Authored-By` or other trailers.
- Turned/mirrored uses (`chevron` down/left, `arrow` left) inherit the drawing's fit.

## Fit rule (the contract every section relies on)

- **References.** Parse `IconDef.current`: strip parenthetical notes first, then split on `,`; keep `lucide:` names; map `sf:`/`mdi:` through `STAND_INS` (`01-fit-rule.md`); `emoji:`, `text:`, `none` give nothing. For drawings Taskflow reuses from the top level or `journal/`, add the Lucide names from Taskflow's reuse map (`LUCIDE`, moved out of `taskflow-preview.ts` into a side-effect-free module). Names normalise to Lucide's PascalCase export name before lookup (`pencil` → `Pencil`). A reference used with `fill-current` in its note is measured filled. With several references the largest extent counts.
- **Exemptions.** A drawing with no reference must be listed in `FIT_EXEMPT` (id → reason) in `S/fit.ts`; the guard fails otherwise. Seeded with today's no-reference ids (type icons, `link`, `qr`, `event` if Taskflow's `Zap` isn't attached, `help`, logos with no Lucide icon…). TaskTray's drawings will hit this: each needs a `current` or an exemption.
- **Measure.** Pin one pipeline: sharp (version recorded in the table), SVG rasterised at a fixed density onto a 288 px canvas for a 24-unit box padded by 2 units each side (so overflow is visible), black ink, alpha > 64/255. Extent = larger side of the ink box in icon units.
- **Fit.** `ratio = pen / reference`. If `ratio < 0.95`: iterate scale (start `ref / pen`) about the ink-box centre, then translate so the ink stays inside `[0.75, 23.25]`; re-measure after each step (strokes don't scale and the wobble resamples, so `ref / pen` is only a start) until `ratio >= 1.0` or the bounds stop it (then the largest scale that fits). Never shrink; never touch a drawing with `ratio >= 0.95`, even if its ink already crosses the bounds (`reader` does today; recorded, not fixed).
- **Table.** `S/fit.generated.json` lists **every** referenced drawing: `{ ref, ratioBefore, scale, origin, translate, ratioAfter }` (`scale: 1`, no transform for passing ones). Rounded to 0.01; export replays `origin/scale/translate` exactly.
- **Guard** (in `packages/pen-icons/src/`, picked up by `bun run test -- --workspace packages/pen-icons`, sharing `export.ts`'s folder registry): every drawing has a table entry or a `FIT_EXEMPT` entry; the table is not stale (recompute matches); every fitted drawing's ink is inside `[0.5, 23.5]`; every referenced drawing's `ratioAfter >= 0.95`.
- **Scope of change.** Only drawings with `scale != 1` change. Proof: `git diff --name-only <base> -- assets/baby-sleep-tracker/icons` lists exactly their SVGs, and `export.ts --check` reports no drift.

## Cross-section interfaces

- `S/fit-references.json` (generated): `{ source, sharp, lucide: Record<Name, { markup, filled }> }`, from `S/taskflow-baseline.json` (lucide-react 0.577.0, what Taskflow drew) first, else `node_modules/lucide-react-native` 1.27.0. No capture date inside (keeps `--check` stable).
- `S/fit.ts`: `referenceNames(icon)`, `inkBox(svg)`, `fitTransform(art, ref)`, `applyFit(art, entry)`; `--write` / `--check`. `S/fit.generated.json` as above.
- `export.ts` `rendered()`: `applyFit` for entries with `scale != 1`; untouched drawings keep today's path.
- `S/fit-preview.ts` → `S/fit-preview.html`: changed ids sorted by scale; reference / before / after at 16, 24, 48 px, light and dark; each Pen version embedded as `<img src="data:image/svg+xml,…">` so clip/mask ids can't collide.
- `docs/design/pen-icon-fit-changes.md` (BearingKind `main/`): per consumer, each changed id, where it shows, ratio before → after. Consumers: `packages/pen-icons` users (`packages/journal-app`, `apps/ui-showcase`, `web/bearingkind` slices, `penUIIcons` users), BST (`apps/baby-sleep-tracker/src/assets/icons` + its tab and watch PNGs), Rookshade (`apps/rookshade/src/assets/icons`, incl. `rookshade/` marks), Journal tab PNGs (`packages/journal-app/scripts/generate-tab-icons.ts`), Taskflow (`scripts/pen-icons/manifest.ts`).

## Plan review log

- Round 1 (gpt-6.2-sol): 3 blockers, 6 majors, 3 minors; all confirmed and folded (clone ownership → Sections 2/3 restructured; pen-icons regenerated with the masters; final transform stored; references parser/filled; full table + exemptions + guard in pen-icons workspace; app copy steps; BST capture per revision; website + Taskflow captured before push; pinned raster; base diff; isolated preview ids). `reviews/round-1-triage.md`.
