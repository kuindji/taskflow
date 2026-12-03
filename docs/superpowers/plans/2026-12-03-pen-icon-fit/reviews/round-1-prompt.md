You are reviewing an implementation plan (not code). Read, in this order:
- /Users/kuindji/Projects/taskflow/docs/superpowers/plans/2026-12-03-pen-icon-fit.md (index: problem, goal, Global Constraints, Fit rule, Cross-section interfaces)
- the section files in /Users/kuindji/Projects/taskflow/docs/superpowers/plans/2026-12-03-pen-icon-fit/: 01-fit-rule.md, 02-downstream.md, 03-app-captures.md, 04-taskflow.md, chain.md, handoff.md
Context: a previous plan (docs/superpowers/plans/2026-12-02-pen-icons*) replaced Taskflow's Lucide icons with hand-drawn "Pen" icons from the BearingKind monorepo (~/Projects/BearingKind/main, sketch code in assets/baby-sleep-tracker/icons/source/). The Pen icons look smaller than the Lucide ones. This plan fits each Pen drawing to the icon it replaced, in BearingKind, so every app consuming them (Baby Sleep Tracker, Journal, Rookshade, ui-showcase, Taskflow) changes, with previews and captures before push, and a guard so the next set (TaskTray) can't regress.

Check the plan against the real code in both repos (read source files; do not modify anything). In particular:
1. Is the fit rule sound and implementable with the existing geometry (geom.ts mapArt/tf, Art, render.ts inking, export.ts, IconDef.current in art.ts and taskflow-art.ts, taskflow-preview.ts LUCIDE map, taskflow-baseline.json)? Will scaling geometry with wk=1 actually keep pen weight uniform (hatching spacing, outline, second pass, dots, `over`/`clear` nested art, `wk` levels)? Does the seeded wobble depend on coordinates such that unrelated icons could change?
2. Is the "only changed ids differ" claim (byte-identical exports for the rest) achievable?
3. Measuring by rasterising with sharp in tests: feasible in this repo's test setup (bunfig, AGENTS.md test rules, where assets tests live, scripts/assets/render.ts)? Determinism risks?
4. Downstream generators: are all consumers of the exported SVGs listed (packages/pen-icons, apps/baby-sleep-tracker, apps/rookshade, packages/journal-app tab icons, apps/ui-showcase, Taskflow scripts/sync-pen-icons.ts)? Any missed copy?
5. Capture sections: are the referenced tools/docs real and usable as described (BST visual-review gallery scripts, catalogue, Journal pen-icons handoff)?
6. Anything contradicting repo rules (BearingKind AGENTS.md / CLAUDE.md, Taskflow CLAUDE.md) or the user's constraints in the index.
Report: findings grouped as BLOCKER / MAJOR / MINOR, each with file:line evidence and a concrete suggested fix. Be terse. If something is fine, don't list it.
