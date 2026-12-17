# Native Mobile App (TSK-11 Stage 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the rejected PWA with a native iPhone/iPad app (Expo / React Native) that pairs once per machine over Tailscale, shows Taskflow's sidebar of projects and tasks with agent pills, and continues SDK sessions started on the desktop.

**Architecture:**

- `packages/mobile-core` holds the platform-neutral client logic moved out of the PWA: connection, stores, launch flows and protocol checks.
- `@taskflow/session-ui/core` exposes the DOM-free session store and timeline helpers.
- `packages/mobile` becomes an Expo app that draws Taskflow's own UI over those two packages.
- The backend keeps the Stage 1 Tailscale + mobile principal, with small protocol changes.

**Tech Stack:**

- Bun workspaces (isolated linker), TypeScript, zustand
- Expo SDK 58 and React Native 0.88, matching t3code `8f52da1d`
- `expo-secure-store`, `expo-camera`, `expo-network`, `expo-haptics`, `expo-font`
- `@legendapp/list`
- two local Expo modules ported from t3code (Swift)

**Spec:** `docs/superpowers/specs/2026-12-16-native-mobile-app-design.md`. Visual reference: `previews/claude/` (approved v2, commit `c5dd3e9d`); its `NOTES.md` maps each piece to its desktop source.

**Sections live in this folder. Read `handoff.md` first, then `chain.md`.**

## Sections

| # | Section | File | Depends on | Delivers |
|---|---|---|---|---|
| 1 | Shared mobile core, session-ui core, PWA removal | [01-mobile-core.md](01-mobile-core.md) | — | `@taskflow/mobile-core`, `@taskflow/session-ui/core`, timeline helpers shared with desktop, task-launch flow controller; PWA package, `/mobile/*` serving and `build:mobile` wiring gone |
| 2 | Backend and desktop protocol changes | [02-backend-desktop.md](02-backend-desktop.md) | 1 | Sliding token life, 8-character codes, `taskflow://pair` link, allowlist changes, CLI status for mobile, pending-request kind, mobile protocol window, Settings → Mobile Access copy |
| 3 | Expo app scaffold and toolchain gate (**gate**) | [03-expo-scaffold.md](03-expo-scaffold.md) | 1, 2 | Expo app in `packages/mobile` that builds for simulator and device under bun's isolated linker, one React copy, ported WebSocket and background-grace modules, theme provider, fonts, markdown decision |
| 4 | Connection, pairing, saved machines | [04-connection.md](04-connection.md) | 2, 3 | Keychain machine list, QR / link / manual pairing, client lifecycle (foreground, network), protocol check, unreachable / revoked / switch states, machine theme |
| 5 | Sidebar and layout | [05-sidebar-layout.md](05-sidebar-layout.md) | 4 | Project rows, task cards, agent pills, one-expanded accordion, project workspaces, iPad two-pane with workspace header and tab bar, new task, archived, failed-worktree recovery |
| 6 | Sessions | [06-sessions.md](06-sessions.md) | 5 | Chat feed, markdown and code, work log, command output, approval / question / plan cards, composer with Interrupt → Force stop, new session, interrupted transcript, CLI and starting states |
| 7 | Alerts, licenses, release and on-device verification (**owner gate**) | [07-alerts-release.md](07-alerts-release.md) | 6 | Foreground banner + haptic, licenses screen, app icon, release install on iPhone 15 Pro and iPad Pro, scripted on-device checks, final review |

## Global Constraints

- Use `bun`, never `npm`, `yarn` or `pnpm`. Inside `packages/mobile`, run Expo through `bunx expo …`.
- No `as any`. Reuse existing types: `@taskflow/shared` first, then `@taskflow/mobile-core`. Export only what another module imports.
- oxlint (`bun run lint`) with no new rule disables. Format only the files you changed: `bun fmt <paths>`.
- No Co-Authored-By trailers in commits. Do not push unless the owner asks.
- The UI looks like desktop Taskflow (spec, "Look and layout"), not like t3code. Copy that matters: lowercase agent types in pills, the `SDK` tag, "needs approval", "has a question", "plan ready", "your turn", "working", "starting", "terminal", "Running in a terminal on <machine>", "Can't reach <machine>", "Pair again", "Switch machine", "New session", "New task".
- Colours come only from Taskflow theme tokens (`deriveTheme`), with tints mixed in JS. No hard-coded hex values in app code.
- Fonts: the system font for UI. JetBrains Mono (OFL, bundled) only for code: branches, commands, paths, code blocks.
- No voice input, model selector, git actions, diffs, files, push notifications, terminal view, subtasks, Android, TestFlight or OTA updates.
- One machine connected at a time. The connection is Tailscale HTTPS only. No hosted relay.
- iOS deployment target 18.0. Bundle id `com.bearingkind.taskflow` (`.dev` for development builds; was `com.kuindji.taskflow.mobile` until TestFlight). URL scheme `taskflow`. Team `9SX8S58CA8`. `supportsTablet: true`.
- t3code source commit for MIT attribution: `pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde`, "Copyright (c) 2026 T3 Tools Inc.". Every copied file keeps a header naming it, and `THIRD_PARTY_LICENSES.md` lists it.
- Device work uses `agent-device` with `AGENT_DEVICE_IOS_TEAM_ID=9SX8S58CA8`.
  - iPhone 15 Pro: `00008130-001E1D611ABA001C`. iPad Pro 12.9": `00008112-001615A90CA3C01E`.
  - Open apps by bundle id. Keep devices muted.
  - Use at most one simulator at a time, and shut it down when done.
  - Delete build products you won't reuse.
- Logic that can be tested without React Native lives in `packages/mobile-core` or `packages/mobile/src/lib/**`. Files under `packages/mobile/src/lib/**` must not import `react-native` or `expo-*`, so `bun test` runs them.

## Shared Interfaces (defined once, used across sections)

All in `packages/mobile-core/src/` unless noted. Exact signatures live in the owning section's Interfaces block.

- **`MobileTarget`** `{ origin: string; token: string }`: one paired machine's HTTPS origin (`https://<magicdns>[:port]`) and bearer token (Section 1).
- **`MobileClient implements SdkTransport`**:
  - Built from `MobileClientOptions` (target, socket factory, fetch, lifecycle source, `onUnauthorized`).
  - Methods: `connect()`, `close()`, `retry()`, `getStatus()`, `onStatusChange()`, `sendRequest()`, `subscribeEvents()`, `onReconnect()`, `logout()`.
  - It never reads `window`, `document` or `localStorage` (Section 1).
- **`LifecycleSignal`** `"foreground-long" | "foreground-probe" | "background" | "network-changed"`, and **`LifecycleSource`** `{ subscribe(listener: (signal: LifecycleSignal) => void): () => void }` (Section 1). Section 4 implements it with `AppState` and `expo-network`.
- **`useMobileStore`** (zustand): projects, tasks, archived tasks, agents, settings, session statuses (SDK and CLI), pending counts, load and event application. Moved unchanged from the PWA, plus `reset()` used on a machine switch (Section 1). Section 5 adds `changeStats` (by project or task id) and `pendingKindBySession`.
- **`SdkPendingAttentionKind`** `"approval" | "question" | "plan"` and `summarizePendingKind()` in `@taskflow/shared` (Section 2). The global pending-request event and list carry it, so the sidebar can say "needs approval", "has a question" or "plan ready" without subscribing.
- **Sidebar model** `buildSidebar()`, `PillModel`, `WorkspaceModel`, `sessionRowLabel()` in `packages/mobile/src/lib/sidebar-model.ts` (Section 5); Sections 6 and 7 read them.
- **`createTaskLaunchFlow(deps)`**: the PWA's `NewTaskSheet` create → wait for worktree → launch session flow as a framework-free controller with `subscribe()`. Its state type is `TaskLaunchFlowState` (Section 1).
- **`launchSdkSession()`, `newLaunchId()`**: moved unchanged (Section 1).
- **Pairing helpers:**
  - `formatPairingLink(origin, code)` (in `@taskflow/shared`, used by the backend)
  - `parsePairingLink(input)` and `normalizePairCode(input)` (Section 1; the backend uses the shared normaliser, Section 2)
  - `exchangeMobilePairCode(origin, code, deviceName, fetch)` (Section 1)
- **`checkMobileProtocol(info: SystemInfo, appVersion: number): MobileProtocolVerdict`** (Section 1). The constants `MOBILE_PROTOCOL_VERSION` and `MOBILE_PROTOCOL_MIN_SUPPORTED` live in `@taskflow/shared` (Section 1). The backend fills `SystemInfo.mobileProtocol` (Section 2).
- **`@taskflow/session-ui/core`** (`packages/session-ui/src/core.ts`) exports:
  - `useSdkSessionStore` and its types
  - `SdkTransport` and the other types from `types.ts`
  - `splitMarkdownBlocks`
  - the timeline helpers moved out of `SdkTimeline.tsx`: `buildTimelineSegments`, `isWorkLogKind`, `isItemActive`, `describeWorkItemPreview`, `TimelineSegment`
  - `FORCE_STOP_AFTER_MS = 10_000`

  The root export re-exports all of it, so the desktop is unchanged (Section 1).
- **`mixColors(a: string, b: string, amount: number): string`** in `packages/shared/src/themes/color-utils.ts` (Section 3). It is the JS equivalent of `color-mix(in srgb, a amount, b)`.
- **`MobileTheme`** (`packages/mobile/src/theme/theme.ts`): resolved RN colours from a `ResolvedTheme` (Section 3). Section 4 picks the machine's theme.

## Decisions taken in this plan (the spec left them to the builder)

- **Pairing codes** become 8 characters from the Crockford base-32 alphabet, shown as `XXXX-XXXX`, so they can be typed. They stay single-use, last 5 minutes, are rate-limited to 10 per minute, and are stored as sha256 hashes (Section 2). A 43-character base64url code can't be typed on a phone.
- **No uniwind or Tailwind** in the app. Styles come from a `MobileTheme` object built at runtime from the machine's theme. Imported themes are arbitrary JSON, which compile-time CSS themes can't follow (Section 3).
- **Code highlighting** uses `prismjs` tokens rendered as RN `Text` spans in theme ANSI colours (Section 6). t3code's `t3-highlights` Nitro module takes its colours from its own generated light and dark tables (`highlights.generated`), which can't follow Taskflow themes, and it needs `react-native-nitro-modules`. The markdown renderer is settled by the Section 3 spike, which tries the t3code fork first, as the spec prefers. **Owner to confirm:** this departs from the spec's stated preference (the fork *with* `t3-highlights`), because the owner asked that everything follow Taskflow themes.
- **No server-side WebSocket compression in v1.** Bun's server doesn't enable `perMessageDeflate`, so the ported native socket runs uncompressed; it stays for its frame limit and background behaviour (Section 3). Compression is a follow-up.
- **PWA removal comes before the native spike** (Section 1 Task 6, then Section 3). The spec asks for the spike before porting UI; Section 1 ports no UI, and the PWA remains on `main` until this branch merges.
- **Two-pane layout** when the window width is ≥ 700 pt (`REGULAR_WIDTH_MIN`), otherwise the iPhone stack (Section 5).
- **Pending-request kind on the wire** (Section 2 Task 3b). The approved rows name the kind of request, and the global event carried only a count. The fields are optional, so the desktop is unchanged.
- **Alerts** wait `ATTENTION_SETTLE_MS = 750` before "is waiting for you", because the backend sends `attention` just before the pending count when a request opens (Section 7).
- **Navigation** uses React Navigation's native stack (Section 3). The two panes are a JS split, not a navigator.
- **Native modules** are ported as local Expo modules: `modules/taskflow-websocket` (from `t3-web-socket`) and `modules/taskflow-background-grace` (from `T3BackgroundGraceSubscriber`). Nothing else from `t3-native-controls` comes along (Section 3).

## Review Focus

These five inputs or conditions are the most likely to hurt the owner, and no ordinary happy-path test would catch them. Each has a test or on-device check in the owning section.

1. **A pairing scanned or typed with stray input:** a code with spaces, lower case or a dash; a link with a trailing slash or non-default port. Pairing should still work. *Tests:* Section 1 Task 3 (`normalizePairCode`, `parsePairingLink`) and Section 2 Task 2.
2. **The app returning from a long background, or the network changing from Wi-Fi to cellular, while a request is in flight.** It should reconnect quietly, keep the session view and not duplicate a launch. This includes a handshake that never opens or closes. *Tests:* Section 1 Task 2 (lifecycle signals, the handshake deadline, a pending RPC rejecting on socket retirement), Section 4 Task 2 (unreachable during the first connect) and Section 7 on-device check 2.
3. **A machine switch while events from the old machine are still arriving.** Nothing from the old machine should land in the new machine's stores. *Tests:* Section 4 Task 2 (a connection generation that drops late handshake, load and event results; A → B → A; machine-scoped session-store keys).
4. **A theme with near-equal `card` and `background` (Gruvbox) or a dim `muted-foreground` (Nordic), or an imported theme with odd colours.** Text and pills should stay legible. *Tests:* Section 3 Task 4 (`buildMobileTheme` keeps a minimum contrast between surfaces and secondary text for all 14 bundled themes).
5. **A Mac update that bumps `PROTOCOL_VERSION` while the phone app is older.** The app should keep working unless the mobile subset changed. *Tests:* Section 1 Task 4 (`checkMobileProtocol` table) and Section 2 Task 4.
