# Handoff: Pen icons (TSK-7)

Keep this file short. It is the only state carried between sessions. Update the row and add facts the next step needs. No narrative.

Plan: `../2026-12-02-pen-icons.md`. Spec: `docs/superpowers/specs/2026-12-02-pen-icons-design.md`. TaskTray: `TSK-7`. Chain protocol: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`.

## Next step

Implement Section 3 (`03-taskflow-swap.md`): gpt-6.1-sol implements from `reviews/impl-3-brief.md` (chain.md, "Implementation steps"); this session verifies and does Task 3 Step 5 itself. Record the Taskflow base (`git rev-parse HEAD`) first.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (4 blockers, 6 majors folded); round 2 done (2 blockers, 4 majors, 3 minors folded); round 3 done (1 major, 6 minors folded, 1 rejected); owner approved going to implementation | |
| – | Plan amendment (regular pen only) | done: 02, 03, plan index, spec Amendments | b8bb4da5 |
| 1 | Light pen + candidates (BearingKind) | done, pushed; owner gate | BK 471ce1ab4, d03482088, d4ee56d54, 730e86aee, 2d8bc0709 (base 2c73a9b5b) |
| 2 | Picks, export, README (BearingKind) | done, pushed; review: 3 minors, all fixed (`reviews/impl-2-triage.md`) | BK 84d5b1648, e51470363, 9e9a2db0b, 390f099b3 (base 2d8bc0709) |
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

- BearingKind pushed state for the sync: `origin/main` at 390f099b3 has `assets/baby-sleep-tracker/icons/taskflow/*.svg`, 53 files: the 47 UI ids of the plan index table's `taskflow/` column (`zap` excluded: Lucide `Zap` → top-level `event.svg`) and the six `agent-*` logos. Every export uses `bst-<id>-` id prefixes (`ICON_PEN`, unnamed).
- Reused files Taskflow also syncs: top level `check close chevron arrow plus minus edit more settings restart undo info help warning date-time notes event`; `journal/` `journal play pause delete`.
- `pin-on` is a hatched pin, `pin-off` outlined; `dot` a small solid dot (`fills`); `spinner` an open ring (for `animate-spin`).
- Preview server stopped and removed (pid 74064); tab closed. To look again: `bun assets/baby-sleep-tracker/icons/source/taskflow-preview.ts` in BearingKind and serve `source/` as in the plan's Global Constraints.
- `packages/pen-icons` (BearingKind) now generates modules for `taskflow/` too (`scripts/options.ts`); README has a "Taskflow" section.
- Plan-time inventory (2026-12-02): 69 files in `packages/ui/src` import `lucide-react`, 77 names (aliases included); props used are only `className` and `aria-label`; `fill-current` on `Pin` (TaskCard, TaskHeader) and `CircleIcon` (dropdown-menu); 9 `animate-spin` sites.
- Codex logs are git-ignored (`reviews/.gitignore`). Codex's read-only sandbox can't write temp dirs; rerun such checks yourself.

## Deviations from the spec

- Section 2: `art.ts`'s `restart` and `event` lost the `export` Section 1 gave them (nothing imports them after the picks). Picked draw functions are renamed to the camelCased Pen id; `bell`/`palette` shape helpers became `bellShape`/`paletteShape`. `taskflow-preview.ts` now opens with the light pens, then "2. Taskflow drawings"; candidates appear only when `TASKFLOW_CANDIDATES` is non-empty.
