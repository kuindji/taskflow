# Handoff: Pen icons (TSK-7)

Keep this file short. It is the only state carried between sessions. Update the row and add facts the next step needs. No narrative.

Plan: `../2026-12-02-pen-icons.md`. Spec: `docs/superpowers/specs/2026-12-02-pen-icons-design.md`. TaskTray: `TSK-7`. Chain protocol: `chain.md`. BearingKind clone: `~/Projects/BearingKind/main`.

## Next step

**Chain finished (2026-12-02).** TSK-7 is ready for the owner's review and push. Nothing is pushed in Taskflow. Owner: review the range `553fdd9c..HEAD`, push, and after installing the new build run `killall Dock` if the dock keeps the old icon.

## Status

| # | Step | Status | Commits |
|---|---|---|---|
| – | Plan reviews | round 1 done (4 blockers, 6 majors folded); round 2 done (2 blockers, 4 majors, 3 minors folded); round 3 done (1 major, 6 minors folded, 1 rejected); owner approved going to implementation | |
| – | Plan amendment (regular pen only) | done: 02, 03, plan index, spec Amendments | b8bb4da5 |
| 1 | Light pen + candidates (BearingKind) | done, pushed; owner gate | BK 471ce1ab4, d03482088, d4ee56d54, 730e86aee, 2d8bc0709 (base 2c73a9b5b) |
| 2 | Picks, export, README (BearingKind) | done, pushed; review: 3 minors, all fixed (`reviews/impl-2-triage.md`) | BK 84d5b1648, e51470363, 9e9a2db0b, 390f099b3 (base 2d8bc0709) |
| 3 | PenIcon + swap (Taskflow) | done (gpt-6.1-sol implemented, verified + visual check here); review: 1 P2 confirmed + fixed (`reviews/impl-3-triage.md`) | 85da920a, 69dd8286, e27f21ce, dde12833 (base 553fdd9c) |
| 4 | App + menu bar icons | done; Task 2 review: Taskflow clean, BK 1 major (already fixed) + 1 minor fixed (`reviews/impl-4-triage.md`) | BK 25201cb27, 6637c8922, 6105bbb48, 68a9c6737 (pushed; base c1a5b10bb); Taskflow 39c098b6, b6bcce11 (base cdd35e8e) |
| – | Final review | done; 1 P2 confirmed + fixed (search rows draw Pen action icons only when revealed), `reviews/final-triage.md` | 7dff4356 |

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

- Section 4 Task 2: BK `S/taskflow-app-icon.ts` writes `assets/taskflow/{app-icon,menubar-icon}.svg` (pick C only; pen ids `taskflow-app-c`/`taskflow-menubar-c` kept because the wobble is seeded from the id). Taskflow re-sync: `bun electron/scripts/sync-app-icons.ts [--from <bk>]` (macOS only; copies both SVGs, writes `icon.png` 1024, `icon.icns` via iconutil, `icon.ico` 16–256 PNG frames via `electron/scripts/app-icons/ico.ts`; checks its outputs; deterministic). New `electron/scripts/tsconfig.json`, added to electron's `typecheck` script.
- Checked: `bun build.ts` menubar PNGs 18/36 RGBA; rsvg-convert, sips and sharp all correct at 18/36 on light/dark (`reviews/menubar-rasterizers.png`); app rasters (`reviews/app-icon-rasters.png`); `iconutil -c iconset` round-trip gives all 10 sizes. `bun run package` not run (owner didn't ask).
- **Owner:** after installing the new build, the dock may keep the old icon until `killall Dock`.
- Preview server :8765 stopped and unregistered.
- Section 3 base for the final review: `553fdd9c`. Taskflow re-sync: `bun scripts/sync-pen-icons.ts` (`--check` in CI-like runs); manifest `scripts/pen-icons/manifest.ts` (74 ids).
- Section 3 visual check (2026-12-02, browser run on a sandbox backend, DPR 2): sidebar, task header (Push = `arrow-up-from-line`, Commit = `git-commit`), Run/agent menus with `.claude` logos, task/context menus (pin-on hatched vs pin-off outlined: distinct but subtle at 14 px), file context menu, search panel, command palette (action = `event` bolt, script = `terminal`), flow panel transport at 8–10 px (running/paused-loop/completed), gruvbox-dark. Hidden instances: with the first `edit` (clip) and the first `date-time` (mask + clips) hidden, the second still draws. Not seen: the Create PR branch (needs a GitHub remote; mapping checked in the diff), remote-machine offline indicator (`wifi-off`/`server-off`, needs a remote backend), dropdown radio `dot` (no app usage; covered by `filled-states.test.tsx`).
- Sandbox recipe that worked: backend `TASKFLOW_CONFIG_DIR=<scratch> TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=18799 TASKFLOW_UI_ORIGINS=http://localhost:5173 bun src/index.ts`; seed over REST with `Authorization: Bearer $(cat <scratch>/api-token-dev-main)` (`POST /api/projects {path,name}`, `POST /api/projects/:id/tasks {title,description}`, `PATCH /api/tasks/:id {pinned}`); Playwright via `taskflow-cli browser open` endpoint (no `newCDPSession`: Taskflow refuses `Target.attachToBrowserTarget`); store state injectable with `await import("/src/stores/flow-store.ts")` in `page.evaluate`.
- Follow-up for the owner (not in plan scope): `packages/ui/components.json` still says `"iconLibrary": "lucide"` (shadcn generator config); `no-lucide.test.ts` catches any generated Lucide import.
- Earlier facts (BearingKind exports, picks) are in git history of this file and Section 2's triage.

## Deviations from the spec

- Final review: search result rows draw their hover-action Pen icons only once hovered or focused (Pen markup is ~1–33 KB per icon; a broad search mounts thousands of rows). Other many-row lists use only small icons (`chevron` ~1.3 KB) or non-Pen `FileIcon`.

- Section 3 (from `reviews/impl-3-report.md`): `scripts/tsconfig.json` added so type-aware oxlint resolves Bun types in `scripts/`; `sources.generated.ts` excluded from `bun fmt` (bunfig `ignorePatterns`) because fmt rewrote it; filled-state test covers the dropdown radio `dot` only (rendering `TaskCard` starts backend flow requests), pin states checked visually. Review fix: `PenIcon` memoises the `{ __html }` object.

- Section 2: `art.ts`'s `restart` and `event` lost the `export` Section 1 gave them (nothing imports them after the picks). Picked draw functions are renamed to the camelCased Pen id; `bell`/`palette` shape helpers became `bellShape`/`paletteShape`. `taskflow-preview.ts` now opens with the light pens, then "2. Taskflow drawings"; candidates appear only when `TASKFLOW_CANDIDATES` is non-empty.
