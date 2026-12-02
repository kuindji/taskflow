# Section 1: Light pen and Taskflow candidates (BearingKind)

Repo: `~/Projects/BearingKind/main`. Source folder below: `S = assets/baby-sleep-tracker/icons/source`.
Read first: `S/../README.md` (drawing rules), `S/render.ts`, `S/geom.ts`, the top of `S/art.ts` (helpers like `S(...)`) and how one Journal drawing is built (e.g. `warmth`, `saturation`).

Ends at an owner gate: the chain stops after Task 3 and notifies the owner to pick.

### Task 1: Named pens and light-pen variants

**Files:**
- Modify: `S/render.ts` (`Pen`, `iconBody`)
- Create: `S/light-pens.ts`
- Test: `packages/pen-icons/src/render.test.ts`

**Interfaces:**
- Produces: `Pen.name?: string`; `iconBody` uid rule (plan index); `LIGHT_PEN_VARIANTS: readonly Pen[]` in `S/light-pens.ts`, three entries named `light-a`, `light-b`, `light-c`.

- [ ] **Step 1: Write the failing tests** in `packages/pen-icons/src/render.test.ts`:
  - `iconBody(art, "x")` contains `id="bst-x-` and no `bst-x-light`, for an `art` with one body (so it has a clip path).
  - `iconBody(art, "x", { ...ICON_PEN, name: "light" })` contains `id="bst-x-light-` and every `url(#` in it points at `bst-x-light-`.
  - `checkIconExport()` still returns `[]` (existing SVGs unchanged).
- [ ] **Step 2: Run** `bun test packages/pen-icons/src/render.test.ts`. Expected: the named-pen test FAILS.
- [ ] **Step 3: Implement** the `name` field and uid rule in `render.ts`. Write `LIGHT_PEN_VARIANTS` in `S/light-pens.ts`: all three with `outline` ≤ 1.2, `lineW` ≤ 1.35; `light-a` keeps a faint second pass (`second` 0.45) and sparse hatching (`sp` ≥ 2.2); `light-b` drops the second pass (`second: 0`) and keeps sparse hatching; `light-c` drops both (`second: 0`, `hatch.frac: 0`). If `second: 0` or `frac: 0` still emits empty paths, make `inkArt` skip them for that pen only (unnamed `ICON_PEN` output must stay byte-identical).
- [ ] **Step 4: Run** the test file and `bun assets/baby-sleep-tracker/icons/source/export.ts --check`. Expected: PASS, and "Pen icon SVGs match source/art.ts."
- [ ] **Step 5: Commit** `feat(pen-icons): named pens and light-pen variants for small icons`.

### Task 2: Taskflow drawings and logos as candidates

**Files:**
- Create: `S/taskflow-art.ts`
- Modify: `S/geom.ts` only if a new shape helper is needed by more than one drawing.

**Interfaces:**
- Consumes: `Group`, `IconDef`, `Draw` types and helpers from `art.ts`/`geom.ts` (export what you need from `art.ts`, e.g. `S`, `type Draw`, and any existing draw reused as a candidate such as `event`).
- Produces: `TASKFLOW_CANDIDATES: Group[]`: one `Group` per Pen id in the plan index's new-id column plus the six logos, `title` = the final id, `icons` = 2–3 variants with ids `<final-id>-a`, `-b`, `-c`, `current` = the Lucide name(s), `use` = where Taskflow shows it (file names from the plan index table). For `zap`, one variant is BST's `event` drawing. `TASKFLOW_GROUPS` and `TASKFLOW_LIGHT_IDS` exported empty for now.

- [ ] **Step 1: Draw** every candidate in `taskflow-art.ts`, following the README's rules (24-unit box, bodies outlined and hatched, lines for strokes). Logos: recognisable silhouette of each agent's mark (look at `packages/ui/src/components/icons/*Icon.tsx` in Taskflow for the shapes), single ink.
- [ ] **Step 2: Run** `bun run typecheck:assets` and `bun assets/baby-sleep-tracker/icons/source/export.ts --check`. Expected: PASS (candidates are not exported).
- [ ] **Step 3: Commit** `feat(pen-icons): Taskflow icon and agent logo candidates`.

### Task 3: Taskflow candidates page

**Files:**
- Create: `S/taskflow-preview.ts` (writes `S/taskflow-preview.html`)
- Modify: `.gitignore` (or the existing ignore rule for `preview.html`) to ignore `taskflow-preview.html`
- Modify: `S/tsconfig.json` `files` to include `taskflow-preview.ts`

**Interfaces:**
- Consumes: `TASKFLOW_CANDIDATES`, `LIGHT_PEN_VARIANTS`, `ICON_PEN`, `iconBody`, `GROUPS`/`JOURNAL_GROUPS` (for the reused ids).

- [ ] **Step 1: Implement** `taskflow-preview.ts`. The page has, in Taskflow's colours (dark: `--background #1e1e2e`, `--foreground #cdd6f4`, `--muted-foreground #585b70`, `--accent #89b4fa`, `--warning #ffb703`; light: the colours of Taskflow's bundled light theme from `~/Projects/taskflow/packages/shared` `bundledThemes`, if one exists):
  1. **Light pen pick:** ten mixed ids (`chevron`, `close`, `more`, `edit`, plus six candidates) at 12 and 14 px in each of `light-a/b/c`, and in `ICON_PEN` for comparison.
  2. **Candidates:** per `TASKFLOW_CANDIDATES` group, each variant at 12 and 14 px in all three light variants and at 16 and 20 px in `ICON_PEN`, on dark and light, and, for `play`, `pause`, `stop`, `skip`, `repeat`, `reset`, `download`, `dot`, also at 8 and 10 px. Beside each row, the Lucide icon it replaces at the same sizes, taken from `node_modules/lucide-react-native/dist/esm/icons/<kebab-name>.mjs`: extract the node array literal passed to `createLucideIcon` and evaluate it with `new Function("return " + literal)()`, then emit `<path>`/`<circle>`/… elements in a `stroke="currentColor" stroke-width="2" fill="none"` 24-box svg.
  3. **Reused drawings:** each reused id from the plan index (top level and `journal/`) at the same sizes, with its Lucide counterpart, labelled "reuse — keep or redraw?".
  4. A sidebar-like strip (a task row: `chevron`, `pin-*`, `more`, an agent logo at 14 px) so the owner sees icons in context.
- [ ] **Step 2: Run** `bun assets/baby-sleep-tracker/icons/source/taskflow-preview.ts` and `bun run typecheck:assets`. Expected: the HTML file written, typecheck PASS.
- [ ] **Step 3: Render-check.** Open the page in a Taskflow browser tab, screenshot it, and look at every row yourself at 12 px light and 16 px regular. Redraw (in `taskflow-art.ts`, amending Task 2's commit with a new `fix(pen-icons):` commit) any variant that mushes or doesn't read as its Lucide counterpart, before the owner sees it.
- [ ] **Step 4: Commit** `feat(pen-icons): Taskflow candidates page`, then `git pull --rebase && git push`.
- [ ] **Step 5: Owner gate.** Open the page in a Taskflow browser tab (`taskflow-cli browser open "file://…/taskflow-preview.html" --label "Pen icons: Taskflow candidates"`). Record in `handoff.md` what the owner must decide: light pen variant; one variant per row (or redraw); keep/redraw per reused id; `zap` vs `event`; whether 8–10 px sites move to `h-3 w-3`. Stop the chain and notify.
