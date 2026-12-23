# Section 4: Mobile menu

### Task 4.1: Menu in the mobile composer

**Files:**
- Create: `packages/mobile/src/session/SlashMenu.tsx`
- Modify: `packages/mobile/src/session/Composer.tsx`, `packages/session-ui/src/core.ts` (export `slashQuery`, `buildSlashMenu`, `applySlashPick`)
- Test: `packages/mobile/src/session/Composer.test.tsx`

**Consumes:** the Section 3.1 functions, and `commandsBySession` and `loadCommands` from 3.2.

**Produces:** `SlashMenu(props: { rows: SlashMenuRow[]; loading: boolean; onPick: (name: string) => void })`.

- [ ] **Step 1: Failing tests** (extend `FakeTextInput` with `onSelectionChange`)
  - draft `/` → one `sdk-session:commands` request, rows shown; `/com` filters without a second request
  - pressing a row sets the draft to `/compact ` and sends no prompt
  - loading with no list → "Loading commands…"; a failed request → no menu and no composer error
  - closed session → no menu, no request; `/Users/me` → no menu
  - switching to another session never shows the first one's list
- [ ] **Step 2:** `bun test packages/mobile/src/session/Composer.test.tsx` → FAIL.
- [ ] **Step 3: Implement.** Take the caret from `onSelectionChange`; until the first event for the current text, use the text's length. Draw the list between the status row and the capsule in a `ScrollView` with `keyboardShouldPersistTaps="always"`, at most five rows tall (row height 44), `theme.card` and the capsule's radius and shadow. Check that the feed around the composer doesn't dismiss the keyboard on tap; if it does, set `keyboardShouldPersistTaps` there too. Rows: `accessibilityRole="button"`, label `/<name>, <description>`.
- [ ] **Step 4:** Run → PASS. Run `ChatFeed.test.tsx` → PASS.
- [ ] **Step 5:** `bun run typecheck` in `mobile` and `session-ui`, lint, format, commit `feat(mobile): slash command menu in the composer (TSK-34)`.
