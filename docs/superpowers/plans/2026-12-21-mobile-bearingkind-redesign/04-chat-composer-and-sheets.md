# Section 4: Borderless Chat, Capsule Composer & New Task TaskTray Dropdowns

## Goal

Bring BearingKind's borderless card language, Rubik typography, Pen icons, gradient-edge top/bottom chrome, and sheet-hosted TaskTray custom frosted dropdowns to the entire SDK chat feed, media cards, composer, and modal sheets.

## Deliverables

### 1. Floating Chat Header & Scroll Offset Safety (`RootNavigator.tsx`, `SessionScreen.tsx`, `ChatFeed.tsx`)
- In `RootNavigator.tsx` (`SessionRoute`):
  - Replace top `SafeAreaView` + flat `NavBar` + separate subtitle `<Text>` with `<SafeAreaView edges={["left", "right"]}>` hosting `<SessionScreen topInset={headerHeight} topInsetReady={headerHeight > 0} ... />` underneath `<NavBar floating onMeasuredHeight={setHeaderHeight} title={...} subtitle={...} onBack={...} />`.
  - Subtitle renders `StatusDot` + `PenIcon` (`agentPenIconName`) + agent type + `/` + workspace title (no middle dots).
- In `SessionScreen.tsx`:
  - Keep `TranscriptLoadFailed` pinned above `SessionConversation` with the Section 3 `topInset` clearance wrapper so Retry remains immediately visible when a failed reload opens a long cached transcript.
  - Wrap the bottom banner-and-dock stack (`error` banner, `actionError` banner, `reconnecting` banner, and `Composer` or read-only `footer` (`TranscriptBar`)) inside a single in-flow container with `<BottomGradientSkirt />` mounted once at that container's top boundary (`bottom: "100%"`), so the `28 pt` fade sits strictly at the bottom edge of `ChatFeed` and never paints over error/reconnect banners.
- In `ChatFeed.tsx`:
  - Apply `topInset` to `LegendList`'s `contentContainerStyle.paddingTop` and `scrollIndicatorInsets.top`, and set `contentContainerStyle.paddingBottom` to `BOTTOM_SKIRT_HEIGHT + 12` (`40 pt`) so the last message at scroll end clears the `28 pt` upward bottom skirt cleanly.
  - Apply `topInset` to **both** request-scroll paths (`registerScroll` used by `QuestionCard` validation: `viewOffset: topInset - offsetY`, and `focusRequestId` alert focus: `viewOffset: topInset`), and gate the `focusRequestId` one-shot `focusedRef` effect on `topInsetReady !== false` so an alert opening a newly mounted chat with cached rows waits for the floating header's `onLayout` height instead of consuming focus at `topInset = 0`. Add a unit test in `ChatFeed.test.tsx` verifying this readiness gate.
  - Keep `ChatFeed` + error/reconnect banners + `Composer` / `TranscriptBar` in normal flex column layout inside `KeyboardAvoider` (no absolute-positioned dock over the list), so autogrowing multiline input, attachment strips, reconnect banners, and `maintainScrollAtEnd` never overlap.
  - Style `"Jump to latest"` as a borderless frosted pill (`GlassSurface` or `theme.secondary` pill with `Rubik-SemiBold` label) positioned at `bottom: BOTTOM_SKIRT_HEIGHT + 10` (`38 pt`) so the entire pill stays clear above the fade skirt.

### 2. Borderless Chat Rows, Work Log Chips & Media Cards
- **`UserTurn.tsx`**: remove `borderWidth` / `borderColor`. Keep soft `theme.userBubble` fill, `borderRadius: 20` (`borderBottomRightRadius: 6`), `Rubik-Regular` `15 pt` text (`lineHeight: 22`).
- **`AssistantText.tsx` & `markdown-style.ts`**:
  - Set `fontFamily: FONT_SANS.regular` on body/paragraph/list/blockquote/table and `FONT_SANS.semibold` on `h1`–`h4`.
  - **Vendored `StrongRenderer.m` compatibility:** set `strong: { color: theme.foreground, fontFamily: FONT_SANS.semibold, fontWeight: "normal" }` (and verify headings' `fontWeight: "normal"` against `react-native-enriched-markdown`'s native heading renderer) so `ENRMUpdateFont` uses the exact `Rubik-SemiBold` static cut instead of requesting synthetic bold and falling back to system font.
  - Keep inline code in `FONT_CODE` on soft tinted pill fill.
- **`CodeBlock.tsx`**: borderless `16 pt` `theme.card` container (remove `borderWidth` / `borderColor`), subtle internal header divider, `FONT_CODE`, and `Rubik-SemiBold` Copy button.
- **`feed-rows.ts` & `WorkGroup.tsx` & `WorkItemRow.tsx` & `CommandOutput.tsx`**:
  - Extend the `"work"` variant of `FeedRow` in `packages/mobile/src/lib/feed-rows.ts` to carry `counts: ReturnType<typeof summarizeWorkGroup>["counts"]` from `summarizeWorkGroup` (no new `@taskflow/session-ui` export needed). Update `WorkGroup`'s memo comparator and `feed-rows.test.ts`.
  - In `WorkGroup.tsx`: borderless `18 pt` `theme.card` container, `PenIcon name="chevron"` (`turn={open ? "down" : undefined}`), `Rubik-Medium` preview line, and compact color-coded category chips (`reads` cyan, `edits` green, `cmds` yellow, `searches` blue, `tools` magenta, `checklists` muted).
  - In `CommandOutput.tsx`: borderless nested darker well (`mixColors(theme.background, theme.card, 0.72)`, `12 pt` radius).
- **Borderless Attention Cards (`ApprovalCard.tsx`, `QuestionCard.tsx`, `PlanCard.tsx`)**:
  - **Remove all `borderWidth`, `borderLeftWidth: 3`, `borderColor`, and `borderLeftColor`.**
  - Use soft semantic fills (`theme.warningTint`, `theme.questionTint`, `theme.planTint`), `18 pt` radius, `15–16 pt` padding.
  - Add Pen kicker row (`PenIcon name="warning"` / `"help"` / `"notes"`) in semantic accent color with `Rubik-SemiBold` `12.5 pt`.
  - Command/scope wells and feedback `TextInput`s use borderless `mixColors(theme.background, tint, 0.68)` fills (`12–14 pt` radius).
  - Question options use borderless `13 pt` rows (`mixColors(theme.background, theme.questionTint, 0.55)` unselected; `mixColors(theme.questionAccent, theme.background, 0.18)` selected) with radio indicator or `PenIcon name="check"` for multi-select.
  - Actions use BearingKind full-pill `Button` (`size="sm"`, `variant="primary"` / `"subtle"`, `icon="check"` on `Allow once`; `variant="success"` on `Approve plan`).
- **Existing In-Feed Media & HTML Cards (remove remaining borders & text glyphs)**:
  - **`HtmlRenderRow.tsx`**: remove `borderWidth` / `borderColor` on the expand button (use borderless `theme.card` circular pill + `PenIcon name="maximize"`), and style the title in `Rubik-Medium`.
  - **`ChatAudio.tsx`, `ChatVideo.tsx`, `MediaUnavailable.tsx`**: remove card `borderWidth` / `borderColor`, adopt `18 pt` borderless `theme.card` surfaces and `Rubik` typography.
  - **`ComposerAttachments.tsx`**: remove thumbnail & remove-badge borders; replace `×` and `↻` text glyphs with `PenIcon name="close"` and `PenIcon name="restart"`.

### 3. Flex-Flow Capsule Composer (`Composer.tsx`)
- Keep `Composer` in normal flex layout inside `SessionConversation`'s bottom stack (inside `KeyboardAvoider`) and remove `borderTopWidth` / `borderTopColor`. The shared `<BottomGradientSkirt />` mounted at the top of `SessionConversation`'s banner-and-dock stack fades feed content into the bottom edge without painting over error/reconnect banners or `"Jump to latest"`.
- Add subtle running whisper above the capsule when `turnKey !== null` (`StatusDot` + `"Working…"` / `"Stopping…"` in `Rubik-Medium` `12 pt`).
- Capsule container: borderless (`borderWidth: 0`), `borderRadius: 999` single-line (easing to `22 pt` when multiline or holding attachments), `backgroundColor: planActive ? theme.planTint : theme.card`, gentle elevation shadow.
- Leading controls: `PenIcon name="settings"` (becomes borderless magenta `Plan` pill when Plan mode is active) and `PenIcon name="photo-add"`.
- Trailing controls: borderless `Stop` / `Force stop` pill (`PenIcon name="stop"` + label) and circular `36 × 36` Send button (`theme.accent`, `PenIcon name="arrow" turn="up"`).

### 4. Modal Sheets (`NewTaskSheet.tsx`, `NewSessionSheet.tsx`, `SessionOptionsSheet.tsx`)
- Shared BearingKind sheet chrome: centered grabber pill (`38 × 4`), transparent header with `GlassIconButton` (`close`) or `Done` pill and centered `Rubik-SemiBold` `17 pt` title, and in-flow footer with `<BottomGradientSkirt />` above it.
- **`NewTaskSheet.tsx`**:
  - Wrap the sheet content root `View` (inside the `pageSheet` `<Modal>`, **outside** the `ScrollView`) in `<DropdownHost>`.
  - **Replace Project chips** with `<Dropdown>`: compact derived `2–4` char code-well (`TF`, `FLR`, etc.) + project name + muted branch from `changeStats[project.id]?.branch` + trailing Pen `check`.
  - **Replace Agent chips** with `<Dropdown>`: Pen agent mark (`agentPenIconName`) + `AGENT_DISPLAY_NAMES[agent]` + `SDK` tag + trailing Pen `check`, separated by a divider from `No agent` (`PenIcon name="close"`).
  - Title & Description use borderless `Field` / multiline input (`theme.secondary`, `14 pt` radius).
  - Worktree toggle sits in a BearingKind `ListSection` row (`PenIcon name="git-branch"`, `"Worktree"`, `"Dedicated branch and folder"`, native `Switch`).
  - Status & worktree-failure cards (`waiting-worktree`, `launching-session`, `worktree-failed`, `main-checkout-ready`, `launch-failed`) use borderless `18 pt` tinted cards with Pen icons and full-pill buttons.
- **`NewSessionSheet.tsx`**:
  - Borderless workspace banner (`PenIcon name="git-branch"` + workspace title), 2-column grid of borderless `16 pt` agent tiles (`PenIcon` at `20 pt` + display name; active uses `theme.selected`), and full-pill primary CTA (`"Start <Agent> session"`).
- **`SessionOptionsSheet.tsx`**:
  - Model list in a BearingKind `ListSection` (borderless `18 pt` `theme.card`, `theme.selected` active row + `PenIcon name="check"`).
  - Effort and Permissions as borderless full-pill BearingKind chips (`theme.secondary`, `theme.accent`, `theme.planTint` for active `Plan`).

## Verification

- Update `feed-rows.test.ts` for `counts` on `"work"` rows; verify `ChatFeed.test.tsx`, `HtmlRender.test.tsx`, and all mobile tests pass (running UI test files individually from repo root).
- Grep `packages/mobile/src/session/` and `NewTaskSheet.tsx` to confirm zero `borderLeftWidth` and zero card borders remain.
- `bun --cwd packages/mobile run typecheck` and `bun run lint` pass with 0 warnings.
