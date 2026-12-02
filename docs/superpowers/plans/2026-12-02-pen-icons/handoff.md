# Handoff: Pen icons (TSK-7)

Keep this file short. It is the only state carried between sessions. Update the row and add facts the next step needs. No narrative.

Plan: `../2026-12-02-pen-icons.md`. Spec: `docs/superpowers/specs/2026-12-02-pen-icons-design.md`. TaskTray: `TSK-7`. Chain protocol: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`.

## Next step

Plan amendment (regular pen only): fold the owner's 2026-12-02 picks below into the plan before any Section 2 code. Edit `02-export.md` (no `LIGHT_PEN`, no `light/` export, no `TASKFLOW_LIGHT_IDS`; `TASKFLOW_GROUPS` from the picks; zap → top-level `event`), `03-taskflow-swap.md` (no `weight` on `PenIcon` or the logo components, one markup per icon in the sources module, no weight-per-size rule, no Button spinner weight; 8–10 px sites keep their sizes), the plan index (Global Constraints icon-size rule, Cross-section interfaces, Review Focus 2 and 3, Pen ids table `Zap` → `event`), and the spec (new Amendments entry). Keep it a removal: no new design. Commit, then the next step is "Implement Section 2".

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (4 blockers, 6 majors folded); round 2 done (2 blockers, 4 majors, 3 minors folded); round 3 done (1 major, 6 minors folded, 1 rejected); owner approved going to implementation | |
| 1 | Light pen + candidates (BearingKind) | done, pushed; owner gate | BK 471ce1ab4, d03482088, d4ee56d54, 730e86aee, 2d8bc0709 (base 2c73a9b5b) |
| 2 | Picks, export, README (BearingKind) | pending | |
| 3 | PenIcon + swap (Taskflow) | pending | |
| 4 | App + menu bar icons | pending | |
| – | Final review | pending | |

## Owner picks

(Filled at the Section 1 and Section 4 gates.)

- 2026-12-02, round cap after review round 3: no round 4; proceed to Implement Section 1.
- 2026-12-02, Section 1 gate, light pen: **none. Every icon uses the regular pen (`ICON_PEN`) at every size**; the owner finds it reads fine at 8–14 px and prefers it to all three light pens. Consequences for the plan, to fold in before Section 2 (a plan-amendment step): no `LIGHT_PEN`, no `light/` export and no `TASKFLOW_LIGHT_IDS` (Section 2); `PenIcon` and the logo components drop `weight`, the sources module holds one markup per icon, and the effective-size weight rule and the Button spinner weight go (Section 3); spec gets an Amendments entry. Section 1's `Pen.name`/`lineScale`/skip guards and `LIGHT_PEN_VARIANTS` stay (tested, unused by exports). The candidates page now shows only the regular pen in its rows (BK 2d8bc0709).
- 2026-12-02, Section 1 gate, picks (final ids drop the `-a/-b/-c` suffix): archive-b, unarchive-a, arrow-down-to-line-b, arrow-up-from-line-b, bell-a, case-sensitive-a, dot-b, columns-a, copy-a, diff-a, download-b, external-link-b, eye-b, file-code-b, file-plus-b, file-text-b, filter-a, folder-open-a, folder-plus-a, folder-tree-a, git-branch-a, git-commit-a, git-fork-a, pull-request-b, globe-a, history-b, palette-a, panel-right-a, repeat-a, reset-c, search-a, server-a, server-off-b, wifi-off-a, skip-b, stop-b, terminal-b, workflow-a, zap-a, pin-off-a, pin-on-b, spinner-a, maximize-a, monitor-a, regex-a, whole-word-a, replace-a, replace-all-a, agent-claude-b, agent-codex-a, agent-opencode-a, agent-antigravity-a, agent-kimi-b, agent-pi-b.
- 2026-12-02: `zap-a` is BST's `event` bolt, so Lucide `Zap` maps to top-level `event`; no `taskflow/zap`.
- 2026-12-02: every reused id is kept as is (check, close, chevron, arrow, plus, minus, edit, more, settings (gear), restart, undo, info, help, warning, date-time, notes, journal/journal, journal/play, journal/pause, journal/delete). No redraws, no id changes.
- 2026-12-02: the 8–10 px sites keep their current sizes (no `size-*` changes).

## Facts for the next step

- Candidates page: served by `python3 -m http.server 8765 --bind 127.0.0.1 --directory ~/Projects/BearingKind/main/assets/baby-sleep-tracker/icons/source`, pid 74064 (registered dev server "Pen previews :8765"); tab "Pen icons: Taskflow candidates" at `http://127.0.0.1:8765/taskflow-preview.html`. Regenerate: `bun assets/baby-sleep-tracker/icons/source/taskflow-preview.ts` (in BearingKind). Section 2 stops the server and runs `taskflow-cli devserver remove --pid 74064` once done with it.
- `taskflow-baseline.json` is committed (lucide-react 0.577.0 + today's logos); `--capture-baseline [--taskflow <path>]` rewrites it.
- BearingKind code added: `Pen.name`, `Pen.lineScale` (scales only lines that set their own width; `lineW` is the default for the rest), `second: 0` / `hatch.frac: 0` skip those passes; `light-pens.ts` exports `LIGHT_PEN_VARIANTS` (names `light-a/b/c`); `taskflow-art.ts` exports `TASKFLOW_CANDIDATES` (group `title` = final id, icon ids `<id>-a/b/c`), `TASKFLOW_GROUPS` and `TASKFLOW_LIGHT_IDS` (both empty). `art.ts` now exports `Draw`, `L`, `C`, `S`, `polar`, `head`, `restart`, `event`. Tests: `packages/pen-icons/src/render.test.ts`.
- `zap-a`'s draw is `event` itself; if picked, Section 2 maps Lucide `Zap` to top-level `event` (plan index table).
- Section 2 moves picks into `TASKFLOW_GROUPS` under the final ids; the preview's `LUCIDE` table in `taskflow-preview.ts` already keys every final id and renders `TASKFLOW_GROUPS` in a "Picked" section.

- A round 4, if the owner asks for one: copy `reviews/round-3-prompt.md`, retitle, extend "Rounds 1 and 2 fixes" to round 3. Codex logs are git-ignored (`reviews/.gitignore`). Codex's read-only sandbox can't run `sips` or write temp dirs; rerun such checks yourself.

- Plan-time inventory (2026-12-02): 69 files in `packages/ui/src` import `lucide-react`, 77 names (aliases included); props used are only `className` and `aria-label`; `fill-current` on `Pin` (TaskCard, TaskHeader) and `CircleIcon` (dropdown-menu); 9 `animate-spin` sites.
- BearingKind `packages/pen-icons/src/export.test.ts` asserts `writeIconExport(root)` returns `83` today; Section 2 changes that.
- `lucide-react-native` 1.27.0 is installed in BearingKind (`dist/esm/icons/<kebab>.mjs`, node array passed to `createLucideIcon`).

## Deviations from the spec

(None yet.)
