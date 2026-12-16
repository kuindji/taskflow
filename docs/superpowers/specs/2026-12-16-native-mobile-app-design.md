# Native mobile app design (TSK-11 Stage 3)

## Intent

The owner wants to check on and talk to Taskflow's agents from an iPhone and an iPad, wherever they are, in a real native app. Stage 1 built a PWA (`packages/mobile`) for this. The owner tested it, and it works, but it is not what they want.

What they value, in their words and from the brainstorm (2026-12-16):

- **A saved connection.** Opening the app away from the desk reconnects to the Mac. They never go home to rescan a QR code.
- **T3's look and cross-device flow.** Start a session on the desktop, continue on the iPhone, then the iPad, then back on the desktop, with the agent's output on every device. t3code's mobile app (`apps/mobile`, Expo / React Native, MIT) is the model. Its designs are fine.
- **Taskflow's sidebar,** which T3 lacks: projects, tasks, worktrees and their git state, and which agent runs where.

Success: the owner pairs each device once at the Mac. After that they open the app anywhere on their tailnet, see the sidebar, open a session that was started on the desktop, and keep working in it. The desktop shows the same conversation.

## Goals

1. A native iOS app (iPhone and iPad) in this repo, built with Expo and React Native, styled after t3code.
2. Pair once per device over Tailscale. The token is stored in the iOS Keychain, and it stays valid while it is used.
3. Several saved machines, **one connected at a time**, with a switcher. These include the other machines the desktop attaches through remote projects. Each one is paired from its own screen, the next time the owner is at it (owner, 2026-12-16). The phone talks to each machine directly and never goes through the desktop. In this document, "Mac" is shorthand for any paired machine: one may be Linux, so the UI says "machine" or shows the machine's name.
4. A sidebar: projects, then tasks, then worktree state (branch, behind count, +/- change stats), plus running agents and sessions with their status. On iPad it is a fixed left column. On iPhone it is the home screen, and you drill down from it.
5. SDK sessions: live streaming chat, work log and tool rows, command output, pending approvals, user-input questions, proposed plans, a text composer, interrupt and force stop, starting a new session on a task, resuming an interrupted session, and read-only transcripts. Sessions started on the desktop appear on the phone and continue there, and the other way round.
6. Creating a task from the phone, as the PWA could, including worktree setup and the failed-worktree recovery.
7. In-app alerts while the app is open: an approval or question waiting, and a session finishing or failing. These show as a banner and haptic, plus badges on sidebar rows.
8. Remove the PWA.

## Non-goals

These are the owner's decisions unless marked otherwise.

- Voice input, read-aloud, a model selector.
- Files, Diffs, t3code's Review screen, Pull requests, Issues, Browser, Workflows, Usage, Sharing, and Cloud / T3 Connect / Clerk.
- **Git actions from the phone** (stage, commit, push). The sidebar shows git state only. *(Proposed in the brainstorm; the owner did not object.)*
- **Push notifications.** Alerts only while the app is open.
- **A terminal view of CLI sessions.** Deferred to a later version. CLI sessions are listed read-only, with their status.
- Several machines connected at the same time.
- Pairing a remote machine from this desktop. Mobile Access stays a local-machine setting (owner, 2026-12-16).
- **Desktop-to-desktop over pairing.** Desktop to desktop stays on the remote-projects SSH tunnel.
- Android, TestFlight, the App Store, and over-the-air JS updates (EAS Update is a hosted service). *(Builder's call; the owner only named iPhone and iPad.)*
- Localization. Strings are plain English.

## Anti-goals

- The app must never send the owner back to the Mac for routine use. A fixed token expiry or a forced re-pair counts as a failure.
- The app must not need a hosted relay or any third-party service besides Tailscale. That was the owner's Stage 1 decision, and it stands.
- No T3 concepts leak into the UI: no threads, environments or clones. The app speaks Taskflow: Macs, projects, tasks, worktrees, sessions.

## Constraints

- **Network:** the phone reaches the Mac only through Tailscale, using the backend's existing `tailscale serve` HTTPS listener (`TailscaleServeService`). The Tailscale iOS app must be connected.
- **Backend auth stays as built in Stage 1** (`packages/backend/src/ws/auth.ts`, `ws/mobile-policy.ts`, `services/mobile-auth.ts`):
  - Requests must go to the exact MagicDNS host:port.
  - The credential is a Bearer header or a `taskflow.mobile.<token>` WebSocket subprotocol.
  - A request with no `Origin` header is accepted, which is what a native client sends.
  - The mobile principal is limited to an allowlist.
  - SDK sessions owned by a task or project are visible to mobile whoever started them (`isSessionMobileEligible`). Master sessions and CLI (PTY) sessions are not controllable.
- **Cross-device continuity covers SDK sessions only.** A session the desktop starts in CLI mode stays a terminal. The owner gets continuity for desktop-started sessions by launching them in SDK mode: the Section 10 default-mode setting, or Shift+Click.
- **Signing:** the owner's paid team is `9SX8S58CA8`. The app is installed on the iPhone 15 Pro and the iPad Pro with `xcodebuild` + `xcrun devicectl`. A paid-team development profile lasts a year, unlike the 7-day free profile that the Stage 1 spec worried about.
- **Bun monorepo:** workspaces are `packages/*` and `electron`, and this checkout uses bun's isolated linker (`node_modules/.bun/`). Expo / Metro must resolve workspace packages under it.
- **MIT attribution:** code copied from t3code keeps its notices. `THIRD_PARTY_LICENSES.md` names the source commit, `pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde`, "Copyright (c) 2026 T3 Tools Inc.". The app has a licenses screen.
- **Project rules:** use bun, never `npm`; no `as any`; types are reusable and shared where they already exist; export only what is used; oxlint without disabling rules.

## What exists today

**Backend.** These pieces are built in Stages 1–2 and carry over unchanged unless listed under "Backend changes":

- `TailscaleServeService`
- `MobileAuthService`, with 5-minute single-use pairing codes and hashed tokens; each record has `deviceName`, `createdAt`, `lastSeenAt` and `expiresAt`
- `/api/mobile/pair/exchange`, `/api/mobile/auth/status` and `/api/mobile/auth/logout`
- the mobile allowlist
- the SDK session manager and its five drivers
- transcripts for interrupted sessions
- launch dedupe via `launchId`
- `GIT_CHANGE_STATS` broadcasts. The change tracker re-sends current stats to every client on connect.

**PWA client logic** (`packages/mobile/src/lib`, `src/store`) is plain TypeScript with its platform injected through interfaces: `MobileWebSocketLike`, `StorageLike`, `VisibilityDocumentLike`.

- `mobile-client.ts` (803 lines): reconnect policy, 15 s heartbeat, request/response, 4401 handling, auth probe.
- `mobile-store.ts` (490 lines): projects and tasks with replay buffers during fetches.
- `session-launch.ts`, `agent-options.ts`, `sdk-session-cache.ts`.

**Session store.** `@taskflow/session-ui`'s `useSdkSessionStore` uses zustand and `@taskflow/shared` and has no DOM dependency, so it runs under React Native. Its components (`SdkTimeline`, `SdkComposer` and the rest) are DOM / Radix / Tailwind and cannot run there.

**t3code mobile** (inventory at `8f52da1d`). The app does not split apart cleanly:

- About 600 non-test files import `@t3tools/contracts` or `client-runtime`, about 340 import Effect, and about 500 use `gt-react-native` i18n.
- The screens (thread feed 5,500 lines, work log 2,000, composer 1,300, app shell, navigator) are wired into that data layer.
- What ports cleanly:
  - the theme: uniwind + Tailwind v4 tokens, DM Sans, the typography scale
  - the `components/ui` kit
  - the small cards: approval, user input, plan
  - code block frames and command output
  - pairing URL parsing and the QR scan screen layout
  - `app-state-wakeups.ts`, and the core of `network-state.ts`
  - two native pieces: `t3-web-socket` (URLSession WebSocket with permessage-deflate and a 128 MiB message limit), and the 23-line background-grace subscriber from `t3-native-controls`

## Approaches considered

1. **New Expo app: port t3code's look and leaf components, keep Taskflow's client logic.** Chosen by the owner. The app owns only what it uses and speaks Taskflow's protocol through the existing PWA logic and `useSdkSessionStore`. Cost: the large screens are rewritten in T3's style rather than copied.
2. **Fork all of t3code `apps/mobile` and replace its data layer.** Rejected. It would mean either squeezing tasks and worktrees into T3's thread and environment model, or rewriting the data layer under 244k lines and then deleting about two-thirds of the features. T3's concepts would leak into the UI.
3. **Teach the backend t3code's server protocol** and run their app nearly unchanged. Rejected. The sidebar still needs a fork, and the backend would carry a second large protocol.

Connection options considered:

- **Tailscale + pair once.** Chosen.
- **SSH over Tailscale.** Rejected. iOS has no ssh binary, so the app would need a native SSH library, and the phone would get full shell access. It still needs Tailscale for reachability, and setup is no simpler.
- **Both.** Rejected: more code for no gain.

## Design

### Packages

- **`packages/mobile-core`** (new, `@taskflow/mobile-core`): the PWA's platform-neutral logic, moved here with its tests.
  - `MobileClient`, the mobile store, launch helpers, agent options and the session cache.
  - Storage becomes async (Keychain is async). The client takes a connection target (origin + token) instead of reading `window.location`.
  - Visibility becomes a generic "foreground / background / probe" signal source.
- **`packages/mobile`**: the PWA is deleted, and the Expo app takes its place under the same path and the package name `@taskflow/mobile`. *(Builder's call: one mobile package, the root `dev:mobile` script keeps its meaning, and no second name to explain.)*

### Backend changes

- **Sliding token life.** A token expires 90 days after `lastSeenAt` instead of 90 days after pairing. `lastSeenAt` is already persisted, throttled, on use. Desktop Settings → Mobile Access keeps the device list with last-seen times and revoke.
- **Pairing link for the native app.** The QR code encodes `taskflow://pair?host=<https origin>&code=<code>`, so the iPhone Camera app opens Taskflow directly. The settings panel also shows the host and code as text, for manual entry.
- **Remove the PWA surface:**
  - `/mobile/*` static serving (`ws/mobile-static.ts`), the `mobile-public` GET branch, the CSP, and the `TASKFLOW_MOBILE_DIR` / `build:mobile` packaging wiring
  - `/mobile/THIRD_PARTY_LICENSES.txt`
- **What stays:**
  - The pair-exchange POST stays public.
  - The `TASKFLOW_DEV=1` loopback mobile access stays. It is how a simulator on the same Mac connects without Tailscale. Its browser dev origins no longer matter, since a native client sends no `Origin`.
- **Trim the mobile allowlist.** Remove `GIT_STAGE`, `GIT_UNSTAGE`, `GIT_COMMIT`, `GIT_PUSH`, `GIT_DIFF_FILE` and `GIT_DIFF_FILE_CONTENT`. Nothing will use them any more. *(Builder's call: fewer powers for a phone token.)* `GIT_STATUS` stays for the branch shown on worktree rows.
- **Protocol compatibility with a window, not an exact match.** `SYSTEM_INFO` (allowed for mobile) carries `protocolVersion` today; `GET /` returns only the banner, which remote projects and the TUI also parse, so it stays unchanged. Add `mobileProtocol: { current, minSupported }` to `SYSTEM_INFO`, with a separate `MOBILE_PROTOCOL_VERSION` that is bumped only when the mobile subset changes incompatibly. The app checks it right after the socket connects:
  - It blocks with "App needs update" only when its version is below `minSupported`.
  - It blocks with "Mac needs update" when its own minimum is above the Mac's `current`.
  - Otherwise it works, at most showing a quiet "update the app when you're at the Mac" note.

  *(Builder's call: the app updates only from the desk, so an exact match would send the owner back to the Mac on every protocol bump, which the anti-goals rule out.)*
- **Status for CLI sessions.** Mobile currently receives `SESSION_STATUS` only for SDK sessions (`isSessionVisibleToMobileBroadcast`). Widen it so the phone also gets status events (`working` / `attention` / `initializing` only, no output or control) for CLI sessions owned by tasks and projects, so the sidebar can show which agents run where. *(Builder's call: the status leaks nothing beyond what the task list already shows, and the owner called seeing which agents run where essential.)*

### Connection

- **Saved machines:** a list of `{ id, label, origin, token, pairedAt }` kept in `expo-secure-store` (Keychain, this-device-only). The last-used Mac id is a plain preference.
- **Pairing:** scan with `expo-camera`, or follow a `taskflow://pair` link, or type the host and code. Then `POST /api/mobile/pair/exchange` with the device name, and store the token.
- **One Mac at a time.** Switching closes the client and clears the stores: projects and tasks, session store, drafts. Then it connects to the other Mac.
- **Transport:** port t3code's `t3-web-socket` Swift module (permessage-deflate, large frames) behind the `MobileWebSocketLike` interface. RN's built-in WebSocket is the fallback if the module fails to load. *(Builder's call: snapshots and transcripts are large, and RN's SocketRocket never compresses.)*
- **Lifecycle:**
  - Port `app-state-wakeups.ts`: a return to the foreground after 10 s or more restarts a stuck attempt, and a shorter one probes and resets backoff.
  - Port the background-grace subscriber, so the socket survives a quick app switch.
  - On a network change, reconnect.
  - A 401 / 4401 means this Mac revoked the device: show a re-pair screen for that Mac only. Anything else retries quietly, and shows "Can't reach <Mac>, is Tailscale on?" after a few attempts.

### Navigation and layout

- **iPhone:** a stack. Mac (header switcher) → projects and their tasks (the sidebar) → task (worktree state, sessions, and a "new session" button) → session (chat).
- **iPad:** two panes. The sidebar on the left; the task or session on the right. The panes are built in JS, using size classes and width the way t3code's `deriveLayout` does. *(Builder's call: t3code's native split view depends on a forked `react-native-screens` tarball, and a JS two-pane layout avoids carrying that fork.)* iPad multitasking widths fall back to the iPhone stack.
- **Theme:** t3code's default light/dark tokens and DM Sans, following the system appearance. *(Builder's call: the owner said T3's designs are fine. The Stage 1 "OLED Slate" palette belonged to the PWA.)*

### Sidebar

- Projects in the Mac's order, then their active tasks, with subtasks nested.
- **Task rows show:**
  - the worktree branch, the behind count, and +/- change stats from `GIT_CHANGE_STATS`
  - a "setup failed" mark with the recovery action
  - the sessions running in the task: agent icon, mode (SDK, or CLI read-only), and a status dot
  - a badge when an approval or question is pending (`SDK_PENDING_REQUESTS_*`)
- **Project rows** show project-level sessions the same way.
- **Actions:** pull to refresh, new task (the PWA's flow, including worktree readiness), and archived tasks (read-only list).

### Sessions

The chat screen is rewritten in t3code's visual style over `useSdkSessionStore`:

- a virtualized feed (`@legendapp/list`, as t3code uses)
- assistant markdown with highlighted code blocks
- collapsible work-log and tool rows, and command output with ANSI
- the approval, user-input and plan cards, ported from t3code's leaf components with Taskflow types as props
- the error / interrupted / failed-worktree banners

**Composer:** a text `TextInput` with send, interrupt, and force stop after 10 s, the same behaviour as `SdkComposer`. No model selector and no voice. Agent config the session supports (for example plan mode) stays, if the store exposes it.

**New session sheet:** pick an agent from those that support SDK mode. Models come from the agent's defaults. A launch reuses `launchId` on retry.

**Other session states:**

- An interrupted session shows its read-only transcript with Resume and Close.
- A CLI session shows a read-only card: "Running in a terminal on <Mac>".

**Markdown renderer:** prefer t3code's `react-native-enriched-markdown` fork plus the `t3-highlights` Nitro module, if they build cleanly in this monorepo. Otherwise use a maintained RN markdown renderer and plain code blocks. *(Builder's call, settled by a spike in the scaffold section.)*

### Alerts

While the app is in the foreground, these events anywhere on the connected Mac show a tappable in-app banner with a haptic:

- a new pending approval or question (`SDK_PENDING_REQUESTS_*`)
- a session that turns from `working` to `attention` with no pending request: its turn ended, or it errored
- a session that exits (`SESSION_EXITED`)

The global `SESSION_STATUS` folds idle and error into `attention`, so the banner says "<agent> in <task> is waiting for you" and the session screen shows which one it was. *(Builder's call: this needs no backend change. Telling "failed" apart in the banner would need a new global status value, which isn't worth it for a banner.)* Sidebar badges persist until handled. Nothing happens while the app is in the background.

### Desktop

Settings → Mobile Access:

- the new QR payload, plus the host and code shown as text
- wording that no longer mentions a web app
- the device list with last-seen times and revoke

### Build and install

- Expo SDK and React Native matching t3code (Expo 58, RN 0.88), with a dev client (Expo Go can't load native modules).
- Bundle id `com.kuindji.taskflow.mobile`, URL scheme `taskflow`, team `9SX8S58CA8`, `supportsTablet: true`, iOS deployment target 18.0.
- App icon from the Taskflow icon.
- Scripts:
  - dev: Metro + dev client on a simulator or device
  - release: a Release build with the bundle embedded, installed by `devicectl` on the two devices
- `THIRD_PARTY_LICENSES.md` covers the copied files and modules, and the app has a licenses screen.

### Testing

- `mobile-core` keeps the PWA's unit tests, moved along with the code.
- Backend tests cover sliding expiry, the QR payload, removal of the static route, and the trimmed allowlist.
- App logic (stores, layout derivation, pairing URL parsing) gets unit tests that run under bun where possible.
- On-device checks use `agent-device` on the owner's iPhone and iPad:
  - pair
  - reconnect after the app was in the background and after a network change
  - a session started on the desktop, continued on the phone, then on the iPad, then back on the desktop
  - approvals
  - a revoked device
  - the Mac switcher
- Simulators are used only when needed and shut down afterwards.

## Left to the builder

- Section order and boundaries. The plan should open with a toolchain spike (Expo under bun's isolated linker, uniwind, the native modules, a device build) before porting UI.
- The exact list of t3code files copied, and where each lands.
- Banner and haptic details, the empty states, and the exact sidebar row layout within t3code's style.
- Whether the iPad also gets a third column (session list | chat). The default is two panes.
