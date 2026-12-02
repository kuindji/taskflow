# Section 1: Light pen and Taskflow candidates (BearingKind)

Repo: `~/Projects/BearingKind/main`. Source folder below: `S = assets/baby-sleep-tracker/icons/source`.
Read first: `S/../README.md` (drawing rules), `S/render.ts`, `S/geom.ts`, the top of `S/art.ts` (helpers like `S(...)`) and how one Journal drawing is built (e.g. `warmth`, `saturation`).

Ends at an owner gate: the chain stops after Task 3 and notifies the owner to pick.

### Task 1: Named pens and light-pen variants

**Files:**
- Modify: `S/render.ts` (`Pen`, `iconBody`)
- Create: `S/light-pens.ts`; `S/tsconfig.json` `files` gains `light-pens.ts`
- Test: `packages/pen-icons/src/render.test.ts`

**Interfaces:**
- Produces: `Pen.name?: string`; `Pen.lineScale?: number` (multiplies every line width, explicit `Line.w` included; unset = 1); `iconBody` uid rule (plan index); `LIGHT_PEN_VARIANTS: readonly Pen[]` in `S/light-pens.ts`, three entries named `light-a`, `light-b`, `light-c`.

Why `lineScale`: `inkArt` draws a line at `l.w ?? pen.lineW` (`render.ts:150`), and most drawings pass explicit widths (`chevron` 1.9, 54 `S(…, w)` calls), so a lighter `lineW` alone leaves them at regular weight.

- [ ] **Step 1: Write the failing tests** in `packages/pen-icons/src/render.test.ts`:
  - `iconBody(art, "x")` contains `id="bst-x-` and no `bst-x-light`, for an `art` with one body (so it has a clip path).
  - `iconBody(art, "x", { ...ICON_PEN, name: "light" })` contains `id="bst-x-light-` and every `url(#` in it points at `bst-x-light-`.
  - `iconBody(chevron art, "x", { ...ICON_PEN, name: "light", lineScale: 0.7 })`: every line `stroke-width` is 0.7 × the regular render's (compare the two renders' `stroke-width` lists for `chevron`, whose line passes `w: 1.9`).
  - with `second: 0` the output has no `stroke-opacity="0.45"` path; with `hatch.frac: 0` it has no `<clipPath` and no `stroke-opacity="0.7"` hatch path (use a one-body `art`).
  - `checkIconExport()` still returns `[]` (existing SVGs unchanged).
- [ ] **Step 2: Run** `bun run test -- --workspace packages/pen-icons`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the `name` and `lineScale` fields and the uid rule in `render.ts`; `inkArt` skips the second-pass paths when `pen.second === 0` and calls `hatchFor` only when `pen.hatch.frac > 0`. These guards must not change `ICON_PEN` output (its values are non-zero, so the random stream is consumed exactly as today). Write `LIGHT_PEN_VARIANTS` in `S/light-pens.ts`: all three with `outline` ≤ 1.2, `lineW` ≤ 1.35, `lineScale` ≈ `lineW / ICON_PEN.lineW`; `light-a` keeps a faint second pass (`second` 0.45) and sparse hatching (`sp` ≥ 2.2); `light-b` drops the second pass (`second: 0`) and keeps sparse hatching; `light-c` drops both (`second: 0`, `hatch.frac: 0`).
- [ ] **Step 4: Run** `bun run test -- --workspace packages/pen-icons`, `bun run typecheck:assets` and `bun assets/baby-sleep-tracker/icons/source/export.ts --check`. Expected: PASS, and "Pen icon SVGs match source/art.ts."
- [ ] **Step 5: Commit** `feat(pen-icons): named pens and light-pen variants for small icons`.

### Task 2: Taskflow drawings and logos as candidates

**Files:**
- Create: `S/taskflow-art.ts`
- Modify: `S/geom.ts` only if a new shape helper is needed by more than one drawing; `S/tsconfig.json` `files` gains `taskflow-art.ts` (otherwise `typecheck:assets` never sees it until Task 3).

**Interfaces:**
- Consumes: `Group`, `IconDef`, `Draw` types and helpers from `art.ts`/`geom.ts` (export what you need from `art.ts`, e.g. `S`, `type Draw`, and any existing draw reused as a candidate such as `event`).
- Produces: `TASKFLOW_CANDIDATES: Group[]`: one `Group` per Pen id in the plan index's new-id column plus the six logos, `title` = the final id, `icons` = 2–3 variants with ids `<final-id>-a`, `-b`, `-c`, `name` = a short human label (required by `IconDef`), `current` = `lucide:<Name>` (all Lucide names that map to it), `use` = the Taskflow files that import those names (`grep -rl` in `~/Projects/taskflow/packages/ui/src`; the plan index table has no file names). For `zap`, one variant is BST's `event` drawing. `TASKFLOW_GROUPS` and `TASKFLOW_LIGHT_IDS` exported empty for now.

- [ ] **Step 1: Draw** every candidate in `taskflow-art.ts`, following the README's rules (24-unit box, bodies outlined and hatched, lines for strokes). Logos: recognisable silhouette of each agent's mark (look at `packages/ui/src/components/icons/*Icon.tsx` in Taskflow for the shapes), single ink.
- [ ] **Step 2: Run** `bun run typecheck:assets` and `bun assets/baby-sleep-tracker/icons/source/export.ts --check`. Expected: PASS (candidates are not exported).
- [ ] **Step 3: Commit** `feat(pen-icons): Taskflow icon and agent logo candidates`.

### Task 3: Taskflow candidates page

**Files:**
- Create: `S/taskflow-preview.ts` (writes `S/taskflow-preview.html`), `S/taskflow-baseline.json` (committed; written by `taskflow-preview.ts --capture-baseline`)
- Modify: `.gitignore` (or the existing ignore rule for `preview.html`) to ignore `taskflow-preview.html`
- Modify: `S/tsconfig.json` `files` to include `taskflow-preview.ts`

**Interfaces:**
- Consumes: `TASKFLOW_CANDIDATES`, `TASKFLOW_GROUPS` (empty now; Section 2 moves the picks there, so the page must already render both), `LIGHT_PEN_VARIANTS`, `ICON_PEN`, `iconBody`, `GROUPS`/`JOURNAL_GROUPS` (for the reused ids).

- [ ] **Step 1: Implement** `taskflow-preview.ts`. Ids: follow `preview.ts`: one `<symbol id="i-<id>-<pen>">` per (drawing, pen) holding `iconBody(draw, id, pen)`, and every sample is `<svg><use href="#i-<id>-<pen>"/></svg>`; never inline the same drawing+pen twice (its clip ids would repeat). Colours: Taskflow's default dark theme (`--background #1e1e2e`, `--foreground #cdd6f4`, `--muted-foreground #585b70`, `--accent #89b4fa`, `--warning #ffb703`). All 14 bundled themes are dark, so there is no light canvas; add a second dark canvas from `gruvbox-dark` (`~/Projects/taskflow/packages/shared/src/themes/bundled/`) instead. The page has:
  1. **Light pen pick:** ten mixed ids (`chevron`, `close`, `more`, `edit`, plus six candidates) at 12 and 14 px in each of `light-a/b/c`, and in `ICON_PEN` for comparison.
  2. **Candidates:** per `TASKFLOW_CANDIDATES` group, each variant at 12 and 14 px in all three light variants and at 16 and 20 px in `ICON_PEN`, on both canvases, and, for the ids drawn at 8–10 px today (every `icon-2xs` site in the plan index's Global Constraints plus the radio dot: `stop`, `skip`, `repeat`, `reset`, `download`, `dot`, `case-sensitive`, `whole-word`, `regex`, `replace`, `replace-all`, `filter`, `copy`, and the reused `play`, `pause`, `restart`, `close`, `chevron`, `check` in item 3), also at 8 and 10 px. Beside each row, the Lucide icon it replaces at the same sizes; where a Lucide name maps to a turn (`ChevronDown` → `chevron` turned `down`, `ArrowLeft` → `arrow` turned `left`), the Pen sample beside it is drawn at that turn. The Lucide drawings come from `S/taskflow-baseline.json`, never from Taskflow at page-build time (Section 3 removes `lucide-react`, and the page must still regenerate after that). `--capture-baseline` builds the fixture once from Taskflow's installed `lucide-react` 0.577.0 (the exact drawings being replaced; BearingKind's `lucide-react-native` renames several, e.g. `Filter` → `funnel`, `Loader2` → `loader-circle`): locate it with `Bun.resolveSync("lucide-react/package.json", "<taskflow>/packages/ui")`, map each Lucide name to its icon file by parsing the `export { default as <Name>, … } from './icons/<file>.js'` lines of `dist/esm/lucide-react.js`, then read that file's `__iconNode` array literal and evaluate it with `new Function("return " + literal)()`; store per Lucide name the inner `<path>`/`<circle>`/… markup of a `stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"` 24-box svg. It throws, listing them, if any name is unresolved, before writing the fixture. Logo rows show today's logo instead: the fixture also holds each `packages/ui/src/components/icons/<Agent>Icon.tsx` `<svg>`, serialised as SVG (JSX attribute names converted, e.g. `strokeWidth` → `stroke-width`, `fillRule` → `fill-rule`; `{...props}` dropped). The fixture carries a header field naming its source (`lucide-react` 0.577.0, ISC) and capture date.
  3. **Reused drawings:** each reused id from the plan index (top level and `journal/`) at the same sizes, with its Lucide counterpart, labelled "reuse — keep or redraw?".
  4. A sidebar-like strip (a task row: `chevron`, `pin-*`, `more`, an agent logo at 14 px) so the owner sees icons in context.
- [ ] **Step 2: Run** `bun assets/baby-sleep-tracker/icons/source/taskflow-preview.ts --capture-baseline`, then `bun assets/baby-sleep-tracker/icons/source/taskflow-preview.ts` and `bun run typecheck:assets`. Expected: fixture and HTML file written, typecheck PASS.
- [ ] **Step 3: Render-check.** Open the page in a Taskflow browser tab over loopback (plan index, Global Constraints), screenshot it, and look at every row yourself at 12 px light and 16 px regular. Redraw (in `taskflow-art.ts`, amending Task 2's commit with a new `fix(pen-icons):` commit) any variant that mushes or doesn't read as its Lucide counterpart, before the owner sees it.
- [ ] **Step 4: Commit** `feat(pen-icons): Taskflow candidates page`, then `git pull --rebase && git push`.
- [ ] **Step 5: Owner gate.** Leave the loopback server running (registered as a dev server) and the tab open (`taskflow-cli browser open "http://127.0.0.1:8765/taskflow-preview.html" --label "Pen icons: Taskflow candidates"`); record the server's pid and the regenerate-and-serve commands in `handoff.md`. Record in `handoff.md` what the owner must decide: light pen variant; one variant per row (or redraw); keep/redraw per reused id; `zap` vs `event`; whether the 8–10 px sites (every `icon-2xs` site in the plan index's list, and the radio dot) keep their size or move up to a `size-*` class. Stop the chain and notify.
