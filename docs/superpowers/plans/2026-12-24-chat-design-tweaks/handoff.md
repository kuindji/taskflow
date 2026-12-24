# Handoff

**State:** all three sections built on the desktop, and the same design in the phone app.

**Next:** the owner tries it. The phone app needs a new version and TestFlight.

## For whoever builds a section

- Read the spec, the index (constraints, review focus) and only your section.
- The owner cares about spacing and motion. The preview file is what was approved; measure against it.
- The owner is testing other work in the installed app: never raise or restart it.

## Log

(one short entry per section: commit, what differed from the plan, what the next section must know)

- **Section 1:** "feat(chat): notes between steps fold into them, replies stay visible". As planned. A proposed plan also counts as something from the agent that follows a note.
- **Section 2:** "feat(chat): neutral Baby Sleep tints and a calmer input box (TSK-80, TSK-81)". The gear button moves left by 5px, not 6: from the edge to the paperclip it is 16.25px, from the paperclip to the gear 16.5px. A task card with its menu open uses `--row-hover`, too; the plan's table left it out. The chosen look of options is `utils/selected-row.ts`. Test page (uncommitted, delete after section 3): `packages/ui/scratch-chat.{html,tsx}`, run with `bunx vite --port 5199` in `packages/ui`.
- **Section 3:** "feat(chat): questions, keys and approvals come out from behind the input box". The panel's side padding is 13px plus its 1px outline, so 14px to its edge. The approval's kind badge is gone (the header names the kind), and a key's access note sits under its reason. In a narrow pane the "•••" row wraps above Deny and Allow. Checked in headless Chrome in Baby Sleep, Journal Dark and Journal Light: spacing, 400px width, 420px height, opening and closing, reduced motion, focus after each answer, and that a scrolled-up chat doesn't move.
- **Review (one Codex round) and a run with a real Claude agent** in the real UI against a sandboxed backend: marks, folding and answering a question work. Fixed: a late failure of a request that is gone no longer closes the next one; focus stays with a key whose form is replaced.
- **Known and left:** text before a command and a question in the same Claude message folds for the seconds until its mark arrives. In chats from before the marks, text before a question folds once work follows (the spec's rule for unmarked text). An opened "Notes" group closes when its first step joins. An unfinished answer in the panel is lost when switching tabs (as before this change).
- **Phone app:** same design, see section 6 of the spec. Shared with the desktop: which request is open, arriving or leaving (`requests/request-panel.ts`), the approval's buttons and menu (`requests/approval-options.ts`), and the timing (`utils/reveal-timing.ts`). `ui/Reveal.tsx` animates a box's height; while it moves, its content is out of the layout flow, because a closed box would otherwise make the content measure 0. A form scrolls to its focused field once the keyboard is up, because its scroll range is only final then. Checked in the iPhone simulator in Baby Sleep, Journal Dark and Journal Light: motion frame by frame, three requests at once, a real question answered, the slash menu, Reduce Motion. The keyboard was simulated by its events. Not checked: iPad, a real device.
- **Phone review (one Codex round):** fixed: the keyboard goes when another request opens over the one being typed into, a kept deny reason comes back without the keyboard, and an answer sent twice before a render goes out once. Left: on an iPhone in landscape with the keyboard up there is too little room, so a form with several questions can reach under the header.
