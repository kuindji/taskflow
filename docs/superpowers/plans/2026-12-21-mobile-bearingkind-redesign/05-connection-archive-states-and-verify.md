# Section 5: Connection, Archive, Edge States & On-Device Verification

## Goal

Migrate all remaining screens (`MachinesScreen`, `PairScreen`, `ArchivedScreen`, `LicensesScreen`, `HtmlRenderScreen`, `CliSessionCard`, `TranscriptView`, `UnreachableNotice`, `CenterState`, `RevokedScreen`, `IncompatibleScreen`, `AlertBanner`) to floating gradient-edge chrome, Rubik typography, Pen icons, and borderless surfaces; run Codex diff review; and verify visual parity on physical iPhone 15 Pro and iPad Pro.

## Deliverables

### 1. Connection & Settings Screens (Opt Into Floating `NavBar` + Safe-Area Alignment)
For each screen below, switch its `SafeAreaView` to `edges={["left", "right"]}`, opt `NavBar` into `floating` with `onMeasuredHeight`, and apply the measured header height to its `ScrollView`/`FlatList`/`LegendList` `contentContainerStyle.paddingTop` and `scrollIndicatorInsets.top`:
- **`MachinesScreen.tsx`**:
  - `<AmbientGlow />` + `<NavBar floating title="Machines" onBack={...} right={Edit/Done glass pill} />`.
  - Paired machines in a BearingKind `ListSection` (`title="Paired machines"`, `footer="Taskflow connects to one machine at a time over Tailscale. Switching closes the current connection."`).
  - Each row: `38 × 38` rounded-12 avatar (`theme.secondary`) with `PenIcon name="monitor"` (`theme.accent` for current, `theme.mutedForeground` for others), `Rubik-SemiBold`/`Rubik-Medium` label, status line (`StatusDot` + `"Connected"` in `theme.success` or `"Paired <date>"`), trailing `PenIcon name="check"` (or danger pill `"Remove"` in edit mode).
  - Full-pill primary `"Pair a machine"` button (`icon="qr"`), followed by an `"About"` `ListSection` with `"Open source licenses"` (`PenIcon name="notes"` + `PenIcon name="chevron"`).
- **`PairScreen.tsx`**:
  - `<AmbientGlow />` + `<NavBar floating title="Pair a machine" onBack={...} />` (omits back button when onboarding with no machines).
  - **Scan QR**: borderless `24 pt` viewfinder with subtle corner reticles (`theme.accent`), centered `PenIcon name="qr"` when camera isn't active, frosted status pill, full-pill secondary `"Type the code instead"`, ghost `"Open source licenses"` when `onLicenses` is passed.
  - **Manual**: borderless `Field` inputs (`FONT_CODE`, centered wide-tracked code), full-pill primary `"Pair"`, ghost `"Scan QR code instead"` (`icon="qr"`).
  - **Confirm link**: borderless `18 pt` `theme.card` with `52 × 52` monitor avatar, `Rubik-SemiBold` `20 pt` heading, inline mono origin, and primary/secondary full-pill actions.
- **`LicensesScreen.tsx` & `LicenseScreen`**:
  - Floating `<NavBar floating onMeasuredHeight={setHeaderHeight} />`. Place the BearingKind pill search input (`borderRadius: 999`, `height: 44`, `theme.secondary`, leading `PenIcon name="search"`, clear button) inside a container with `paddingTop: headerHeight + 8` directly below the floating header (so the search field is never covered by the floating `NavBar`), with `FlatList` below it (`contentContainerStyle.paddingTop = 8`, `paddingBottom = 32`) rendering the grouped `ListSection` rows with mono version subtitle and borderless license pill.
  - `LicenseScreen` detail scrolls behind floating `<NavBar>` with `contentContainerStyle.paddingTop = headerHeight + 8` in `FONT_CODE`.

### 2. Archive, Edge States & Full-Screen HTML Modal
- **`ArchivedScreen.tsx`**:
  - Switch `SafeAreaView` to `edges={["left", "right"]}` with `<AmbientGlow />` + `<NavBar floating onMeasuredHeight={setHeaderHeight} title="Archived" onBack={...} />`.
  - Apply measured `headerHeight` to `LegendList` `contentContainerStyle={{ paddingTop: headerHeight + 8, paddingHorizontal: 16, paddingBottom: 32 }}`, `scrollIndicatorInsets={{ top: headerHeight }}`, and `RefreshControl progressViewOffset={headerHeight}` so the first row, `ListHeaderComponent` retry strip, and `ListEmptyComponent` empty/error states all clear the floating header.
  - Borderless `18 pt` `theme.card` items: project name (`Rubik-SemiBold`, `theme.accent`) + date row, `Rubik-SemiBold` title, 2-line muted description, and borderless mono branch pill (`PenIcon name="git-branch"`).
  - Borderless `theme.destructiveTint` retry strip (using `theme.destructiveTintForeground`) on load failure.
- **`CliSessionCard.tsx`**:
  - Centered state layout respecting `topInset`: `64 × 64` `22 pt`-rounded badge (`theme.card`) holding `PenIcon name="terminal"` (`28 pt`, `theme.accent`), `Rubik-SemiBold` `22 pt` heading, muted body copy, and colored pill status badge (`agentShellFill` + `StatusDot`).
- **`TranscriptView.tsx`**:
  - Keep `TranscriptBar` in normal flex flow inside `SessionConversation`'s bottom stack (under the shared `<BottomGradientSkirt />`) as a borderless elevated `18 pt` `theme.card` with `PenIcon name="warning"`, Rubik status text, and full-pill primary `"Resume"` (`icon="restart"`) + secondary `"Close"` buttons.
  - `TranscriptLoadFailed`: borderless `theme.destructiveTint` `18 pt` card (pinned above `SessionConversation` with Section 3's `topInset` clearance).
- **`UnreachableNotice.tsx`**:
  - Borderless `18 pt` `theme.destructiveTint` card with `PenIcon name="wifi-off"` kicker, Rubik copy, and full-pill subtle `"Try again"` (`icon="restart"`).
- **`CenterState.tsx`, `RevokedScreen.tsx`, `IncompatibleScreen.tsx`, `StartingView.tsx`, `SessionGone.tsx`**:
  - Add optional `icon?: MobilePenIconName` + `tone?: "default" | "danger"` badge (`64 × 64`, `22 pt` radius) to `CenterState`, centered `Rubik-SemiBold` `22 pt` heading + muted body, and stacked full-pill buttons.
  - `RevokedScreen`: `icon="warning"`, `tone="danger"`, `"Pair again"` (`icon="qr"`), `"Switch machine"` (`icon="monitor"`).
  - `IncompatibleScreen`: `icon="warning"`, `"Try again"` (`icon="restart"`), `"Switch machine"` (`icon="monitor"`).
- **`AlertBanner.tsx`**:
  - Borderless frosted pill (`GlassSurface`, `borderRadius: 18`, drop shadow), pulsing `StatusDot`, `Rubik-Medium` text, muted `+N` count.
- **`HtmlRenderScreen.tsx`**:
  - Uses upgraded in-flow `NavBar` (`floating={false}`) inside its full-screen modal with a glass `Close` pill.

### 3. Full Checks, Codex Diff Review & On-Device Verification
- Verify `bun packages/mobile/scripts/gen-licenses.ts` produces zero diff (licenses already regenerated in Sections 1 and 2).
- Run all automated checks:
  - `bun scripts/sync-pen-icons.ts --target mobile --check` (when BearingKind checkout is present)
  - `bun test packages/mobile/src/lib` + each UI test file individually from repo root (`ChatFeed.test.tsx`, `HtmlRender.test.tsx`)
  - `bun --cwd packages/mobile run typecheck`
  - `bun run lint` (0 warnings)
- Run Codex diff review (`gpt-6.2-sol`) on the full redesign diff and fix all verified findings.
- **Physical device verification** (`export AGENT_DEVICE_IOS_TEAM_ID=9SX8S58CA8`, devices muted):
  - Build and install on iPhone 15 Pro (`00008130-001E1D611ABA001C`) and iPad Pro 12.9" (`00008112-001615A90CA3C01E`) via `xcodebuild` + `xcrun devicectl device install app`.
  - Drive with `agent-device` (`open com.bearingkind.taskflow.dev --platform ios --udid ... --session ...`) and visually inspect screenshots covering:
    1. Overview sidebar (collapsed, task expanded, project expanded — verify `44 pt` rail, folded dot alignment, tight rhythm, repeated clipped/masked Pen icons)
    2. Live SDK chat (Rubik prose + `StrongRenderer` bold cut, work log category chips, borderless approval/question/plan/media/HTML cards, floating header, alert focus scroll clearance, growing capsule composer + keyboard transitions, interrupted transcript bar)
    3. New Task sheet (TaskTray frosted Project & Agent dropdowns on both iPhone and centered iPad `pageSheet`, including keyboard-open -> tap dropdown settle)
    4. Session Options / New Session sheets, Machines, Pairing, Archived, CLI & offline/revoked edge states
    5. iPad landscape two-pane split (sidebar + floating workspace header + pill session tabs + chat)
    6. Both dark (Baby Sleep / Journal Dark) and light (Journal Light) themes
  - Close all `agent-device` sessions and clean up temporary capture/build artifacts.
