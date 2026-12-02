# Round 3 triage

Reviewer: gpt-6.2-sol (Codex, Mode B). Each finding was checked against the code by Claude. Severity below is Claude's after verification.

## Blockers (as reported)

- B1 `sips` rejects the menu bar SVG: **rejected**. Outside a sandbox, `build.ts`'s exact `sips -s format png --resampleHeightWidth 18 18 build/menubar-icon.svg --out …` (and 36) exits 0 and writes 18/36 px PNGs with alpha that show the check and lines (checked 2026-12-02, Darwin 27). Codex's failure came from its read-only sandbox. Section 4 notes this so the check is run outside a sandbox.
- B2 owner redraws can break tests that name `chevron` / `date-time`: **confirmed, minor**. Only if the owner replaces those two reused drawings, and the tests would fail loudly. Fix: Section 2 picks a line-only light id by property; Section 3 picks the masked icon from `PEN_ICON_SOURCES`; Review Focus 1 updated.
- B3 sync manifest omits the six logos: **confirmed, minor**. Wording: the manifest said "every Pen id in the plan index table" and the logos sit under it (plan index already lists them in `TASKFLOW_LIGHT_IDS`); typecheck would have caught it. Fix: manifest names the six `agent-*` ids.

## Majors (as reported)

- M1 browser check lacks `VITE_BACKEND_PORT` / `VITE_BACKEND_TOKEN` / UI origin: **confirmed, minor**. `WebSocketProvider.tsx:10-19` throws without either; the sandbox `bun src/index.ts` sets no `TASKFLOW_UI_ORIGINS`. A launch-recipe gap with clear errors. Fix: Section 3 Step 5 gives the full recipe and seeds a `.claude/commands` command (`agent-commands.ts:73`) so both `ClaudeIcon` sites in `RunMenuItems.tsx` render.
- M2 shared `Button` spinner weight: **confirmed, major**. `button.tsx:300,310` draw `Loader2` `h-4 w-4`, which `xs`/`icon-xs` (`size-3`) and `icon-2xs` (`size-2.5`) override; TaskHeader's Pull (`TaskHeader.tsx:415`, `size="xs"`, `loading`) draws it at 12 px. A fixed weight is wrong for some variants (visible defect, same class as round 2 M1). Fix: weight derived from `size` in one helper used by both branches; visual step checks a loading `xs` and default button. Spec amended.
- M3 filled-state test can skip pins and its comparison can't match: **confirmed, minor**. The radio-only fallback is deliberate (TaskCard's pin item renders only inside an opened context menu, and Electron shows it natively), covered by the browser visual check. The comparison point is real: happy-dom serialises `<path/>` as `<path></path>` and ids are substituted. Fix: Step 1b compares through the same serialiser with the instance id prefix.

## Minors

- m1 FlowPanel selectors need a concrete target: **confirmed**. Stop / Re-run buttons have `tooltip` but no `aria-label` (`button.tsx` sets none from `tooltip`); tooltips portal in only on hover. Fix: add matching `aria-label`s and query by them.
- m2 BearingKind root checks for `packages/`: **confirmed**. `AGENTS.md` "Shared work" requires root `bun run typecheck` and `bun run lint` before committing shared-package changes; `@mobile-apps/pen-icons` is used by `apps/ui-showcase` and `packages/journal-app`. Fix: Global Constraints and Section 2 Task 3.

Outcome: one confirmed major in round 3, the round cap. Chain stopped for the owner.
