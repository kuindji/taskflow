# Round 1 triage

Reviewer: gpt-6.2-sol (Codex, Mode B). Each finding was checked against the code by Claude.

## Blockers

- B1 `file://` preview URL refused by Taskflow's browser: **confirmed**. `electron/src/browser-host/electron-views.ts:265` `load()` drops non-navigable schemes; `permission-policy.test.ts:43` lists http/https/about/data/blob only. Fix: serve the previews on loopback (`bunx serve`-free: `Bun.serve` static one-liner) and open `http://127.0.0.1:<port>/…`.
- B2 Lucide baseline lookup by kebab name fails: **confirmed**. BearingKind's `lucide-react-native` has `funnel.mjs`, `loader-circle.mjs`, no `filter`/`loader-2`/`more-horizontal`/`alert-triangle`/`circle-help`. Taskflow's `lucide-react` 0.577.0 maps aliases in `dist/esm/lucide-react.js` (e.g. line 131 `Loader2` → `./icons/loader-circle.js`), each icon file exports `__iconNode`. Fix: resolve names through Taskflow's installed `lucide-react` export map; logos use today's `*Icon.tsx` SVGs; fail loudly on unresolved names.
- B3 BearingKind oxlint gate fails on asset files: **confirmed**. Ran `bunx oxlint --max-warnings 0 assets/.../render.ts` → "No files found to lint", exit 1 (`.oxlintrc.json:71` ignores `/assets/**`). AGENTS.md:108 also says bare/relative `bun test` paths enter discovery mode. Fix: lint only non-asset changed files; tests via `bun run test -- --workspace packages/pen-icons`.
- B4 root `scripts/sync-pen-icons.ts` cannot import `sharp`: **confirmed**. `Bun.resolveSync("sharp", "<root>/scripts")` fails; resolves from `electron/`. Fix: app icon rasteriser lives under `electron/scripts/`, separate from the UI sync.

## Majors

- M1 light pen ignores explicit line widths; zero settings still emit markup: **confirmed**. `render.ts:150` uses `l.w ?? c.pen.lineW`; `chevron` passes 1.9 (`art.ts:137`), 54 `S(…, w)` calls pass widths. Second pass and hatching are emitted unconditionally (`render.ts:139-146`, `hatchFor`). Fix: `Pen.lineScale?` applied to explicit widths; skip second pass when `second === 0` and hatching when `hatch.frac === 0`; tests for both; unnamed pen untouched.
- M2 new sketches not typechecked; light export test can pass vacuously: **confirmed**. `source/tsconfig.json` `files` = `export.ts`, `preview.ts` only. Fix: add `taskflow-art.ts` in Task 2, `taskflow-app-icon.ts` in Section 4; export test asserts a light file contains `bst-<id>-light-` and a bad folder/id throws.
- M3 SVG id collisions on the preview page; weak isolation test: **confirmed in part**. Inline repeats of one drawing+pen would collide; `preview.ts:11` already uses one `<symbol>` per drawing + `<use>`: adopt it, one symbol per (drawing, pen). Taskflow test: use `date-time` (has a mask) at both weights and assert non-empty id sets. **Rejected:** a real-Chromium `display:none` test (per-instance unique ids remove the cause; happy-dom can't render it; covered by the visual check) and an `href` fixture (`iconBody` emits only `url(#…)`).
- M4 size rule ignores parent CSS: **confirmed**. `button.tsx:47` `icon-2xs` sets `[&_svg:not([class*='size-'])]:size-2.5`, so `h-2 w-2` draws at 10 px; `dropdown-menu.tsx:114` parent sets `size-4` on svgs without a `size-` class, so a radio `h-3 w-3` would draw at 16 px; `badge.tsx:8` sizes `>svg` to 12 px; context-menu icons without a class draw 16 px. Also found: `MarkdownInputHelper.tsx:420` defines a local `function PenIcon()`, which clashes with the new import. Fix: weight from the effective size; `size-*` classes for any resize; delete the local component.
- M5 swap breaks `FlowPanel.loop.test.tsx` and checks miss wrong icon choices: **confirmed**. Lines 88 and 189 query `.lucide-square` / `.lucide-rotate-ccw`. Fix: query by accessible name; add rendered assertions for pin states and the radio dot; list logo call sites (`AgentDropdownMenu.tsx`, `RunMenuItems.tsx`, `tab-constants.ts`). Value-selected branches stay pinned by visual check (a per-branch render test of CommandPalette/TaskHeader costs more than it buys).
- M6 tray states and Windows outputs unchecked: **confirmed**. `tray-manager.ts:77-79` paints a r=3 dot at (32, 26) on the 36 px bitmap, inverting ink in dark mode. Fix: preview shows idle/working/attention on light and dark strips; output step checks PNG sizes/alpha and every ICO frame.

## Minors

- m1 inventory/spec wording (chevron aliases spelled out, `BookText` listed as new in the spec but reused in the plan, logo props narrowed): **confirmed**, folded.
- m2 preview inputs (`use` column has no file names; `IconDef.name` required; all 14 bundled themes are dark; `play`/`pause` not in the 8–10 px list; Section 2 preview must read `TASKFLOW_GROUPS`): **confirmed**, folded.
- m3 Section 4 preflight (`git log --follow` takes one path; history `d4859b39` has no recipe; only Linux names an icon path; preview needs ignoring; `assets/taskflow/` must be created; `bun run package` from root): **confirmed**, folded.
