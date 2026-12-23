# Section 2: buttons and fields

## Task 1: button

**Files:** modify `packages/ui/src/components/ui/button.tsx` (`buttonVariants`); create `packages/ui/src/components/ui/button.test.tsx`.

- [ ] Write tests on the rendered `className`, and see them fail:
  - default button has `bg-accent`, `text-accent-button-foreground`, `h-7`, `text-xs`, and not `transition-all`
  - `size="sm"` has `h-6.5`; `size="xs"` has `h-5.5` and `text-[11px]`
  - `variant="destructive"` has `bg-destructive/10` and `text-destructive-text`
- [ ] Base: `text-xs font-medium rounded-md transition-colors duration-100`. Focus ring, disabled and invalid rules stay.
- [ ] Variants:

| Variant | Classes |
|---|---|
| `default` | `bg-accent text-accent-button-foreground`, hover: accent with 10% foreground mixed in, exactly as in `deriveUiColors` |
| `destructive` | `bg-destructive/10 text-destructive-text hover:bg-destructive/14`, its focus ring stays |
| `outline` | `border border-foreground/11 bg-transparent hover:bg-foreground/8`, no shadow |
| `secondary` | `bg-foreground/8 text-foreground hover:bg-foreground/13` |
| `ghost` | `text-foreground/90 hover:bg-foreground/8 hover:text-foreground` |
| `transparent`, `link`, `sidebar` | unchanged |

- [ ] Sizes: `default` `h-7 px-3 gap-1.5`; `sm` `h-6.5 px-2.5 gap-1.5`; `xs` `h-5.5 px-2 gap-1 text-[11px]`; `icon` `size-7`; `icon-sm` `size-6.5`. Icons are 13px in `default`, `sm`, `icon` and `icon-sm`, 12px in `xs`. `icon-xs` and `icon-2xs` stay. Delete `lg` and `icon-lg`: nothing uses them.
- [ ] Commit: `feat(ui): quiet buttons (TSK-54)`

## Task 2: button call sites

- [ ] Remove the accent override from the main button in: `TrustHostKeyDialog`, `NewProjectDialog`, `MissingLocationDialog`, `NewTaskDialog`, `ConnectBackendDialog` (sidebar), `ForkProjectDialog`, `RenameProjectDialog`, `CommitDialog` (workspace).
- [ ] Replace `bg-destructive text-destructive-foreground hover:bg-destructive/90` with `variant="destructive"` in `MissingLocationDialog:111`, `TaskCard:393`, `Workspace:495`. In `DialogHost`, pass `variant` instead of merging `buttonVariants`, then stop exporting `buttonVariants` (and drop its lint comment) if nothing else imports it.
- [ ] `--destructive-text` is corrected for card and background only. Check what every destructive button sits on. The notice bar in `EditorPaneImpl.tsx:415` is `bg-muted`, where it can fall to 1.7:1: make that bar `bg-card`.
- [ ] List every `<Button` without a literal `variant`. The default is now accent instead of cream, so check each one is really the main action where it sits. Two accent buttons side by side, or an accent icon button in a toolbar, means that one becomes `secondary` or `ghost`. Record the ones you changed in the handoff.
- [ ] Remove size and text overrides on `Button` that only repeated the old look: `text-[13px]` and `h-8 ... text-sm` on the font and model pickers in `components/settings/`. Those pickers act as fields, so give them `size="default"` (28px). Leave the deliberately tiny buttons (`h-5`, `h-4`) in panes and tabs.
- [ ] Type check, lint, and run the tests next to each changed file. Commit: `refactor(ui): drop one-off button styles`

## Task 3: fields and labels

**Files:** modify `input.tsx`, `textarea.tsx`, `label.tsx`, `select.tsx` (trigger) in `components/ui/`, and their call sites.

- [ ] Input and select trigger: `h-7 px-[9px] text-xs rounded-md border-foreground/11 bg-background`, no shadow. Focus and invalid rules stay. Delete the `sm` and `lg` sizes and remove `size="sm"` from every `Input` and `SelectTrigger`. `xs` stays at `h-6`.
- [ ] Textarea: same colours and text, `px-[9px] py-1.5`, `min-h-16` stays.
- [ ] Label: `text-ansi-comment text-xs`, without uppercase, tracking or medium weight.
- [ ] At call sites remove what is now redundant or fights it: `text-[13px]` on select triggers and inputs (`components/settings/`, `components/shared/*Options.tsx`, `AgentAccountSelect`, `AgentOptionsPanel`); `text-sm` on inputs and textareas (the model pickers, `FontFamilySelect`, `TaskInfoPanel`, `ArchivedTaskView`, `BrowserPane`); `tracking-normal normal-case` on labels.
- [ ] Hand-styled field labels that copy the old uppercase look (`ActionEditor.tsx:213` and any others `rg "tracking-wider uppercase"` finds above a field) become `Label`. Section headings in panels are not field labels: leave them.
- [ ] Type check, lint, tests next to changed files. Commit: `feat(ui): quiet fields and labels (TSK-54)`
