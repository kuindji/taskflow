# Handoff

## Status

- Owner picked look A ("Quiet") and approved the spec on 2026-12-22.
- Owner on 2026-12-22: after the plan is written and reviewed, go straight to implementation without asking. Claude implements, Sol reviews, chained in Taskflow.
- Plan review by Sol. Round 1: 10 findings, all confirmed. Round 2: 7, all confirmed. Most came from keeping closed Radix content mounted for the fade, so that approach was dropped for an inert copy (Section 1, Task 1). Round 3: 6 P2, all details of the copy, all fixed in the plan. No round 4: Section 1 gets Sol's review on the real code. Left as a follow-up: the media and approval menus in `session-ui` never register as overlays, so a browser view beside them can cover them. True before this work too.
- Sections 1–4: not started.

**Next step:** Section 1.

## Facts

- Worktree: `/Users/kuindji/Projects/taskflow/.worktrees/dialog-button-design-polish`, branch `task/dialog-button-design-polish`. Stay in it.
- Lint is a no-op in worktrees, because the config ignores `.worktrees`. Use: `grep -v '"\*\*/.worktrees/' .oxlintrc.json > .oxlintrc.tmp.json && bunx oxlint -c .oxlintrc.tmp.json <files>; rm .oxlintrc.tmp.json`
- Format only your own files: `bun fmt <paths>`. A bare `bun fmt` rewrites the repo.
- Menus had their closing animation removed on purpose in `9ed4bbb4`, because of `overlayRects()`. Section 1, Task 1 keeps the fading copy registered instead.
- Menus and dialogs render in `document.body`, outside the element carrying the interface font from Settings. They stay in the system font (owner was told, didn't object).
- The icon rule `[&_svg:not([class*='size-'])]:size-*` beats `h-3.5 w-3.5` at call sites, so icon size is set by the primitive.
- `--ansi-comment` is contrast-corrected per theme in `packages/shared/src/themes/derive.ts`. `--destructive-text` and `--accent-button-foreground` come from `deriveUiColors` (Section 1, Task 2).
- Sandboxed backend: `TASKFLOW_CONFIG_DIR=<absolute scratch dir>` and `TASKFLOW_PORT_FILE`, seeded by `packages/mobile/scripts/dev-seed.ts`. A bare `TASKFLOW_DEV` shares the owner's real data. UI in a browser: `VITE_BACKEND_TOKEN` (line 2 of the port file), and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend.
- Approved values as live CSS: variant `.a` in `/tmp/tf-preview/build.py`, if it still exists. Its delete colours were replaced (see the spec).

## Log
