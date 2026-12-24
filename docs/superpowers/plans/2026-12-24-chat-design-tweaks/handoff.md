# Handoff

**State:** sections 1 and 2 built.

**Next:** section 3.

## For whoever builds a section

- Read the spec, the index (constraints, review focus) and only your section.
- The owner cares about spacing and motion. The preview file is what was approved; measure against it.
- The owner is testing other work in the installed app: never raise or restart it.

## Log

(one short entry per section: commit, what differed from the plan, what the next section must know)

- **Section 1:** "feat(chat): notes between steps fold into them, replies stay visible". As planned. A proposed plan also counts as something from the agent that follows a note.
- **Section 2:** "feat(chat): neutral Baby Sleep tints and a calmer input box (TSK-80, TSK-81)". The gear button moves left by 5px, not 6: from the edge to the paperclip it is 16.25px, from the paperclip to the gear 16.5px. A task card with its menu open uses `--row-hover`, too; the plan's table left it out. The chosen look of options is `utils/selected-row.ts`. Test page (uncommitted, delete after section 3): `packages/ui/scratch-chat.{html,tsx}`, run with `bunx vite --port 5199` in `packages/ui`.
