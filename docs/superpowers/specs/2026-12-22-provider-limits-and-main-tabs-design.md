# Provider limits and main tabs

TaskTray: TSK-32 (Provider usage) and TSK-33 (Main tabs). One design, because the
Limits tab of TSK-33 is where TSK-32 lives on mobile.

Status: approved by the owner on 2026-12-22.

"My call" marks a choice the owner has not made; everything else is the owner's
request or how the code works today.

## Why

UsageTray is a temporary menubar app; its README says it is retired once Taskflow
shows usage limits. The owner wants the same card on the desktop and in the iOS app.
The iOS app gets its main navigation at the same time.

## Goals

- Desktop: an icon at the bottom right of the sidebar opens a dialog with the weekly
  limits of each account.
- iPhone and iPad: three tabs, **Projects**, **Limits**, **Settings**, in a native
  glass bar, with content fading out under it.
- iPad: the bar sits at the bottom of the sidebar column. The chat pane stays visible
  and mounted while tabs change.
- The card looks like UsageTray's "Weekly limits" card.
- The code that reads limits is ported from t3code.

## Non-goals

- Token or cost history, charts, reset credits, widgets, and t3code's hub accounts.
- Push notifications. The app has none today.
- Session (5-hour), monthly and per-model limits (my call: UsageTray shows weekly only).
- Limits of other attached machines on the desktop (my call: primary machine only).
- Removing UsageTray. The owner does that after using this.

## What would make it a failure

- Refreshing often enough that Claude's usage endpoint locks the account out.
- An old reading shown as if it were current (one accepted exception for Claude, below).
- Changing tabs on the iPad losing a chat draft, scroll position or connection.

## Approaches

**Tab bar on the iPad**

1. The tab library's native bar, patched to believe it is in a narrow layout. Same code
   as the iPhone, but a patched dependency to keep up.
2. Our own bar in the sidebar column, as t3code does. No patch. **Picked by the owner.**

t3code's version of 2 is a real `UITabBar` in a small Expo view, with its size class
set to compact, so it keeps the system glass and selection animation
(`apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift`).
It uses the same view on compact iPhones. My call: do that here too, so there is one bar
rather than two.

**Reading limits**

1. Ask each agent's CLI or SDK, as t3code does. No Keychain access.
   **Picked by the owner ("take it from t3code").**
2. UsageTray's way for Claude: read the OAuth token from the Keychain and call the
   endpoint. Rejected: Keychain prompts, and macOS only.

t3code's code is written with the Effect library. Taskflow doesn't use Effect, so the
parsing rules are ported to plain TypeScript, as earlier ports were.

Reference checkout: t3code commit `fadb18476218cbc5b8c9d9b9cf0d0000accdb1ae`.

## Reading limits (backend)

A usage-limits service in `packages/backend/src/services`, exposed as one WebSocket
request.

**Accounts**, in this order:

1. Claude: the default account, then `settings.claude.accounts`.
2. Codex: the default account, then `settings.codex.accounts`.
3. Antigravity: one account.

An agent whose CLI is not installed has no rows. Accounts that resolve to the same home
folder appear once. The home folder is applied with the existing helpers in
`agent-accounts.ts`.

**Sources**

| Agent | Call | Weekly value |
|---|---|---|
| Claude | Agent SDK `usage_EXPERIMENTAL_…({ skipBehaviors: true })` on a query whose prompt never yields, so nothing is sent to a model | `rate_limits.seven_day` |
| Codex | `account/rateLimits/read` over `codex app-server`; reuse the probe helper behind `fetchCodexModels` | the weekly-length window of the `codex` limit |
| Antigravity | `agy usage --json` in an empty temporary folder, with CLI self-update off | the Gemini group's weekly bucket, as UsageTray shows |

All three were run on this Mac on 2026-12-22 and returned a weekly value: Claude through
SDK 0.3.341 with CLI 2.1.354 (3.4 seconds), codex-cli 0.179.0, and agy 1.6.1. Codex
reported the weekly window as `primary` with no `secondary`, so pick it by length, not
by position.

**Refresh rules**

- Nothing is read until a client asks. There is no background polling.
- Each account is read at most once every 2 minutes, counting failed attempts. This
  also applies to the refresh button. A request inside that window gets the last
  reading with its real time.
- Simultaneous requests for one account share one read.
- Accounts are read in parallel, each with a 25-second timeout: both clients give up on a
  request after 30 seconds, and one slow agent must not hide the others. Child processes
  are always stopped.
- A failed read keeps the last good reading, with its original time, and adds the error.
- Readings are kept in memory only (my call).
- After a failed Claude read, the wait grows to 10, 30, then 60 minutes until one
  succeeds (my call). UsageTray found that retrying after a refusal turns a short lockout
  into an hour, and the SDK doesn't report `Retry-After`. During a wait, the error line
  says when the next try is allowed.

**Known limit: the age of a Claude reading.** The Claude CLI sometimes answers from its
own saved copy without asking the server, and the SDK response doesn't say so. For Claude,
"as of" is therefore when Taskflow asked, and the number can be somewhat older. Accepted
(my call): a true time would need the rejected Keychain route.

**What a client receives**, per account: id, agent, label, plan (if known), weekly used
percent, reset time, window length, time of reading, and an error (kind and a short
message). No emails, tokens or folder paths from the agents; the label is
the name typed in Settings.

- Label: the account's Taskflow name; for a default account, the agent's name.
  UsageTray's "Neon" row therefore reads "Antigravity" (my call).
- Not signed in: the row stays, with "—" and "Not signed in".
- Signed in with an API key, where weekly limits don't exist: no row.

The request must be added to `MOBILE_ALLOWED_READ_WS_TYPES` in `ws/mobile-policy.ts`.

## The card

Same content on desktop and mobile, drawn with each app's own components and theme
colors. The reference is
`~/Projects/usage-tray/docs/plans/2026-12-17-usage-tray/evidence/card-dark.png`.

```
 Weekly limits                               (⟳)
 ------------------------------------------------
 [icon] Codex  Pro                           61%
 [=======|=======|=======|=====::::|        |   ]
 resets Sat 21:11                    as of 16:18
```

- Fill: below 70% accent, below 90% warning, otherwise danger. The percentage uses the
  same three bands.
- Ghost fill: where an even pace would be now. Hidden once usage passes it.
- Day marks: one per day boundary, counted from the start of the window. Today's is the
  brightest. Fill past today's mark is drawn in danger.
- No ghost or marks once the reset time has passed.
- Times are local, 24-hour. The card redraws every minute without fetching.
- Errors appear in one line above the card, as "Codex: …", joined with " · ".

The pacing and formatting rules go in `packages/shared`, ported from UsageTray's
`Pacing.swift`, `UsageFormatting.swift` and `MeterBar`, and are used by both apps.

## Desktop

- A new button in `SidebarToolbar`, after Schedules, labelled "Limits". It uses a
  gauge-like Pen icon from the existing icon source.
- It opens a popover above the button, holding the card (the owner's change on 2026-12-22;
  it was a dialog). Opening it asks for readings; cached ones show at once.
- States: loading for the first time, no supported agents, machine offline.

## Mobile

**Structure.** The tabs live inside the existing Home route. Session, Pair, Archived and
Licenses still open over them on the root stack, so the bar is not visible in a chat on
the iPhone.

```
 iPhone                 iPad
 +--------------+       +-------------+----------------+
 | Projects…    |       | Projects…   | chat           |
 |              |       |             |                |
 | fade         |       | fade        |                |
 | [Pr Lim Set] |       | [Pr Lim Set]| composer       |
 +--------------+       +-------------+----------------+
```

- The bar is an Expo module ported from t3code's `T3SidebarTabBarView`, without its
  compose button. Icons and short labels (my call: t3code shows icons only). The icons are
  Pen icons, like the rest of the app, passed to UIKit as template images.
- iOS 26 and later get Liquid Glass. iOS 18–25 get the system's older bar.
- All three tabs stay mounted. The selected tab is not saved between launches; the app
  opens on Projects.
- A gradient fades content out under the bar, matching `GradientEdgeHeader`. Lists get
  enough bottom padding to scroll clear of the bar.
- Resizing across the 700 pt split keeps the selected tab.
- Opening an alert switches to Projects.

**When the tabs show**

| State | Shown |
|---|---|
| No paired machine | The pair screen, no tabs |
| Connected, connecting, unreachable | Tabs |
| Revoked, incompatible | Tabs, with that screen in Projects; "Switch" selects Settings |

**Projects.** Today's sidebar. The Machines button leaves the top-right pill, so only
the "…" menu stays (New task, Archived tasks; it replaced + on 2026-12-22). Tapping the machine name selects Settings.

**Limits.** The card for the connected machine, with pull to refresh. It asks for
readings when the tab is selected, and again when the app returns to the foreground on
that tab. If the machine runs an older Taskflow without this request, it says "Update
Taskflow on this machine to see limits."

**Settings.** One scrolling screen that replaces the Machines screen:

1. Machines: the current list, with switch, edit, remove and pair. Switching returns to
   Projects.
2. Notifications: "Show notifications", on by default, saved on this device. Off means
   no in-app banner and no buzz when a session needs attention. Session status in the
   sidebar still updates.
3. About: open source licenses.

## Checks

- Unit tests: each parser against recorded output, pacing and formatting (cases ported
  from UsageTray's tests), the 2-minute rule, the longer Claude wait, shared reads, failure keeping the last
  reading, the mobile allowlist, and the notification switch.
- A real read of all three agents on this Mac, compared with UsageTray.
- Simulator: iPhone; iPad in landscape, portrait and Split View; light and dark; a chat
  draft surviving tab changes.
- `THIRD_PARTY_LICENSES.md` and the generated mobile license list cover the new ports.

## Left to the builder

Message and type names, file layout, exact spacing, the icons, and how probes are
injected for tests.
