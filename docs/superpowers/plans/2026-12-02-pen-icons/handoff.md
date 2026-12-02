# Handoff: Pen icons (TSK-7)

Keep this file short. It is the only state carried between sessions. Update the row and add facts the next step needs. No narrative.

Plan: `../2026-12-02-pen-icons.md`. Spec: `docs/superpowers/specs/2026-12-02-pen-icons-design.md`. TaskTray: `TSK-7`. Chain protocol: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`.

## Next step

Implement Section 4 Task 2 (`04-app-icons.md`): outputs for the owner's pick, candidate **C · Flow into check** (`id: "c"`), into BearingKind `assets/taskflow/` and Taskflow `electron/build/`. Stop the :8765 preview server when done.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (4 blockers, 6 majors folded); round 2 done (2 blockers, 4 majors, 3 minors folded); round 3 done (1 major, 6 minors folded, 1 rejected); owner approved going to implementation | |
| – | Plan amendment (regular pen only) | done: 02, 03, plan index, spec Amendments | b8bb4da5 |
| 1 | Light pen + candidates (BearingKind) | done, pushed; owner gate | BK 471ce1ab4, d03482088, d4ee56d54, 730e86aee, 2d8bc0709 (base 2c73a9b5b) |
| 2 | Picks, export, README (BearingKind) | done, pushed; review: 3 minors, all fixed (`reviews/impl-2-triage.md`) | BK 84d5b1648, e51470363, 9e9a2db0b, 390f099b3 (base 2d8bc0709) |
| 3 | PenIcon + swap (Taskflow) | done (gpt-6.1-sol implemented, verified + visual check here); review: 1 P2 confirmed + fixed (`reviews/impl-3-triage.md`) | 85da920a, 69dd8286, e27f21ce, dde12833 (base 553fdd9c) |
| 4 | App + menu bar icons | Task 1 done, pushed; owner gate | BK 25201cb27 (base c1a5b10bb) |
| – | Final review | pending | |

## Owner picks

(Filled at the Section 1 and Section 4 gates.)

- 2026-12-02, round cap after review round 3: no round 4; proceed to Implement Section 1.
- 2026-12-02, Section 1 gate, light pen: **none. Every icon uses the regular pen (`ICON_PEN`) at every size**; the owner finds it reads fine at 8–14 px and prefers it to all three light pens. Consequences for the plan, to fold in before Section 2 (a plan-amendment step): no `LIGHT_PEN`, no `light/` export and no `TASKFLOW_LIGHT_IDS` (Section 2); `PenIcon` and the logo components drop `weight`, the sources module holds one markup per icon, and the effective-size weight rule and the Button spinner weight go (Section 3); spec gets an Amendments entry. Section 1's `Pen.name`/`lineScale`/skip guards and `LIGHT_PEN_VARIANTS` stay (tested, unused by exports). The candidates page now shows only the regular pen in its rows (BK 2d8bc0709).
- 2026-12-02, Section 1 gate, picks (final ids drop the `-a/-b/-c` suffix): archive-b, unarchive-a, arrow-down-to-line-b, arrow-up-from-line-b, bell-a, case-sensitive-a, dot-b, columns-a, copy-a, diff-a, download-b, external-link-b, eye-b, file-code-b, file-plus-b, file-text-b, filter-a, folder-open-a, folder-plus-a, folder-tree-a, git-branch-a, git-commit-a, git-fork-a, pull-request-b, globe-a, history-b, palette-a, panel-right-a, repeat-a, reset-c, search-a, server-a, server-off-b, wifi-off-a, skip-b, stop-b, terminal-b, workflow-a, zap-a, pin-off-a, pin-on-b, spinner-a, maximize-a, monitor-a, regex-a, whole-word-a, replace-a, replace-all-a, agent-claude-b, agent-codex-a, agent-opencode-a, agent-antigravity-a, agent-kimi-b, agent-pi-b.
- 2026-12-02: `zap-a` is BST's `event` bolt, so Lucide `Zap` maps to top-level `event`; no `taskflow/zap`.
- 2026-12-02: every reused id is kept as is (check, close, chevron, arrow, plus, minus, edit, more, settings (gear), restart, undo, info, help, warning, date-time, notes, journal/journal, journal/play, journal/pause, journal/delete). No redraws, no id changes.
- 2026-12-02: the 8–10 px sites keep their current sizes (no `size-*` changes).
- 2026-12-02, Section 4 gate: app + menu bar icon = **C · Flow into check** (no speed lines; one stroke waves in and ends in the check).

## Facts for the next step

- Section 4 Task 1: `S/taskflow-app-icon.ts` (`S` = `assets/baby-sleep-tracker/icons/source`) holds `CANDIDATES` (ids `a`, `b`, `c`); each has `app` art (+ optional `fade`: speed lines drawn at opacities 0.7/0.5/0.32) and `menu` art. App: 120-unit square, macOS-grid plate (824/1024, radius 185.4/1024), `BACKGROUND #141414`, `BORDER #333333`, `INK #F4F1EA`, mark box 66 units, `APP_PEN` = `SPLASH_PEN` with `lineScale 0.8`. Menu bar: 24-unit art in a 36-px SVG, black, `MENU_PEN` = `ICON_PEN` without hatching or second pass. `appSvg(c)` / `menubarSvg(c)` produce the files Task 2 writes; today only `--preview` writes anything. Task 2 adds the output writing for the picked id and can drop the rest.
- Preview server for the owner: pid 53165, `python3 -m http.server 8765 --bind 127.0.0.1 --directory ~/Projects/BearingKind/main/assets/baby-sleep-tracker/icons/source`, registered with `taskflow-cli devserver add` ("Pen previews :8765"). Regenerate the page with `bun S/taskflow-app-icon.ts --preview` (gitignored). Stop + `devserver remove --pid 53165` in Task 2 when done.
- Preview rasterizes in the browser (Chromium, not rsvg/sips/sharp); Task 2 Step 3 still checks the three real rasterizers. Tray dot clearance checked at ×4 for all three: no ink under the dot.

- Section 3 base for the final review: `553fdd9c`. Taskflow re-sync: `bun scripts/sync-pen-icons.ts` (`--check` in CI-like runs); manifest `scripts/pen-icons/manifest.ts` (74 ids).
- Section 3 visual check (2026-12-02, browser run on a sandbox backend, DPR 2): sidebar, task header (Push = `arrow-up-from-line`, Commit = `git-commit`), Run/agent menus with `.claude` logos, task/context menus (pin-on hatched vs pin-off outlined: distinct but subtle at 14 px), file context menu, search panel, command palette (action = `event` bolt, script = `terminal`), flow panel transport at 8–10 px (running/paused-loop/completed), gruvbox-dark. Hidden instances: with the first `edit` (clip) and the first `date-time` (mask + clips) hidden, the second still draws. Not seen: the Create PR branch (needs a GitHub remote; mapping checked in the diff), remote-machine offline indicator (`wifi-off`/`server-off`, needs a remote backend), dropdown radio `dot` (no app usage; covered by `filled-states.test.tsx`).
- Sandbox recipe that worked: backend `TASKFLOW_CONFIG_DIR=<scratch> TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=18799 TASKFLOW_UI_ORIGINS=http://localhost:5173 bun src/index.ts`; seed over REST with `Authorization: Bearer $(cat <scratch>/api-token-dev-main)` (`POST /api/projects {path,name}`, `POST /api/projects/:id/tasks {title,description}`, `PATCH /api/tasks/:id {pinned}`); Playwright via `taskflow-cli browser open` endpoint (no `newCDPSession`: Taskflow refuses `Target.attachToBrowserTarget`); store state injectable with `await import("/src/stores/flow-store.ts")` in `page.evaluate`.
- Follow-up for the owner (not in plan scope): `packages/ui/components.json` still says `"iconLibrary": "lucide"` (shadcn generator config); `no-lucide.test.ts` catches any generated Lucide import.
- Earlier facts (BearingKind exports, picks) are in git history of this file and Section 2's triage.

## Deviations from the spec

- Section 3 (from `reviews/impl-3-report.md`): `scripts/tsconfig.json` added so type-aware oxlint resolves Bun types in `scripts/`; `sources.generated.ts` excluded from `bun fmt` (bunfig `ignorePatterns`) because fmt rewrote it; filled-state test covers the dropdown radio `dot` only (rendering `TaskCard` starts backend flow requests), pin states checked visually. Review fix: `PenIcon` memoises the `{ __html }` object.

- Section 2: `art.ts`'s `restart` and `event` lost the `export` Section 1 gave them (nothing imports them after the picks). Picked draw functions are renamed to the camelCased Pen id; `bell`/`palette` shape helpers became `bellShape`/`paletteShape`. `taskflow-preview.ts` now opens with the light pens, then "2. Taskflow drawings"; candidates appear only when `TASKFLOW_CANDIDATES` is non-empty.
