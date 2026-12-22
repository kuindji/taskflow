# Section 2: Desktop dialog

**Consumes:** `MSG.USAGE_LIMITS_GET`, `UsageLimitsResponse`, and the rules from `packages/shared/src/utils/usage-limits.ts` (Task 1.1).

## Task 2.1: Store

**Files:**
- Create: `packages/ui/src/stores/usage-limits-store.ts`, `packages/ui/src/stores/usage-limits-store.test.ts`

**Produces:**

```ts
interface UsageLimitsStoreState {
    backendId: string | null; // whose rows these are
    accounts: UsageLimitAccount[] | null; // null before the first answer
    loading: boolean;
    error: string | null;
    fetchUsageLimits(backendId: string): Promise<void>;
}
```

The rows, `loading` and `error` always belong to `backendId`; a fetch for another backend clears them before it starts. Follow `dev-server-store.ts`: `sendRequest`, `registerBackendReset`, and a request token so late answers are dropped.

- [ ] **Step 1: Failing tests:** a fetch fills `accounts`; a second fetch keeps the old rows while `loading`; a failed fetch keeps rows and sets `error`; an answer for backend A that lands after a fetch for B, or after A is reset, changes nothing; a second fetch for the same backend while one runs sends nothing.
- [ ] **Step 2:** Implement; tests pass; commit `feat(limits): desktop usage limits store`.

## Task 2.2: Card, dialog and button

**Files:**
- Create: `packages/ui/src/components/limits/{WeeklyLimitsCard,LimitsDialog}.tsx`, `packages/ui/src/components/limits/{WeeklyLimitsCard,LimitsDialog}.test.tsx`
- Modify: `packages/ui/src/stores/ui-store.ts` (`limitsOpen`, `setLimitsOpen`), `packages/ui/src/App.tsx` (beside `<AppearanceDialog />`), `packages/ui/src/components/sidebar/SidebarToolbar.tsx` (`onLimits`), `packages/ui/src/components/sidebar/TaskSidebar.tsx`, `packages/ui/src/components/pen-icons/plugin-icons.ts` (`gauge: ["lucide", "gauge"]`), `packages/ui/src/components/pen-icons/plugin-components.ts` (the matching `pen-icons/react/lucide/gauge` import and entry)

**Card**, from UsageTray's `WeeklyLimitsCard.swift` and `card-dark.png`:
- Header: "Weekly limits" and a round refresh button (`restart` icon; `spinner` and disabled while loading; label "Refresh limits").
- Row: agent icon, label, plan, percent on the right in the band colour; a 4 px bar; then `usageResetsLabel` left and `usageAsOfLabel` right, each left out on its own when its time is null.
- Bar layers, back to front: track, ghost (band-neutral accent at low opacity), fill in the band colour, danger over the stretch from `overBudgetFrom` to `fill`, then 1.5 px marks: current in foreground, future in secondary foreground, past in muted.
- Second line when `weekly` is null: "Not signed in" for that error, otherwise "No weekly limit".
- `usageErrorLine` in `text-ansi-red` above the rows.
- Colours come from the theme. Bar fills: `accent`, `warning`, `destructive`; track: `muted`. Text in band colours: `text-ansi-accent`, `text-ansi-yellow`, `text-ansi-red` (errors too, not `text-destructive`); plan, "—", times and other quiet text: `text-ansi-comment`. Those four stay at 4.5:1 or better in every bundled theme. `muted` and `muted-foreground` don't (as low as 1.02:1 and 1.45:1), so use neither for text.
- `now` ticks every minute while mounted.

**Dialog:** title "Limits", about 380 px wide, at most `calc(100dvh - 2rem)` high. The rows scroll inside it; the title, refresh, error line and close button stay in view. While open it follows `useBackendStore`'s `primaryId`: it calls `fetchUsageLimits(primaryId)` on opening, whenever that id changes, and on that backend's `onBackendReady`, and draws rows only when the store's `backendId` equals it. Empty states: first load "Reading limits…"; `accounts` empty "Install and sign in to Claude, Codex or Antigravity to see limits."; request failed or no `primaryId` "Can't reach this machine." If the request fails, or the primary machine goes offline, while rows are showing, that line appears above them in `text-ansi-red` and the rows keep their own times.

**Button:** after Schedules, `aria-label` and tooltip "Limits", icon `gauge`, same props as its neighbours.

- [ ] **Step 1: Failing tests** for the card: a 61% row shows "61%", "Pro", both labels and six marks; a signed-out row shows "—" and "Not signed in"; one failed account keeps its percent and adds the error line; refresh calls the handler and is disabled while loading; advancing the clock past the reset removes ghost and marks without a fetch.
  Dialog: with A's fetch still running, changing the primary to B while open fetches B, and A's late answer never shows; a failed refresh keeps the rows and shows the line above them; the primary going offline shows the line, and its ready event reloads and removes it.
- [ ] **Step 2:** Implement; run the test file on its own (see handoff on `mock.module`); it passes.
- [ ] **Step 3:** `bun run typecheck`, `bun run lint`, and the pen-icons tests (`no-lucide.test.ts`, `PenIcon.test.tsx`) pass.
- [ ] **Step 4:** Look at it in the browser dev UI in one dark and one light theme beside `card-dark.png` / `card-light.png`. With twelve fake accounts in a 600 px high window, the rows scroll and refresh and close stay reachable. Register the dev server with `taskflow-cli devserver add`, and stop it afterwards.
- [ ] **Step 5:** Commit `feat(limits): weekly limits dialog in the sidebar`, update the handoff.
