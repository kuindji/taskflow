# Section 3: Desktop

## Task 3.1: Store

**Files:**
- Create: `packages/ui/src/stores/provider-update-store.ts`, `provider-update-store.test.ts` beside it
- Modify: `packages/ui/src/hooks/useAgentAvailability.ts`, `packages/ui/src/App.tsx` or wherever `fetchDevServers` is called on backend ready

**Produces:**

```ts
interface ProviderUpdateStoreState {
    providers: Scoped<ProviderStatus>[];
    fetchProviderUpdates(backendId: string, recheck?: boolean): Promise<void>;
    /** Resolves with the live session count when the backend wants a new confirmation. */
    updateProvider(row: Scoped<ProviderStatus>, confirmedSessions: number): Promise<{ confirm: number } | null>;
}
```

- Follow `dev-server-store.ts`: `createSlices`, `registerBackendReset`, `onEvent` for the broadcast.
- A backend too old to know the message rejects the request: keep no rows for it and log nothing. A rejected `updateProvider` sets the row's `run` to `failed` with the error.
- `not-available` refetches that backend's rows and leaves no local state behind.
- `useAgentAvailability`: an `AGENTS_LIST` broadcast carries the list, so apply it directly: add `set(backendId, value)` to `per-backend-cache.ts`, which also forgets any fetch still running, and update mounted hooks. A fetch that started earlier must not overwrite it, in the cache or in a hook.

- [ ] **Step 1: Failing tests:** a broadcast replaces one backend's rows only; a reset drops them, and a late answer brings nothing back; an unknown-message error leaves the list empty; `sessions-changed` resolves `{ confirm: 3 }`; `not-available` refetches; an `AGENTS_LIST` broadcast updates a mounted `useAgentAvailability`, and an older fetch that answers afterwards changes nothing.
- [ ] **Step 2:** Implement; tests pass; commit `feat(ui): provider update store`.

## Task 3.2: Icon and list

**Files:**
- Create: `packages/ui/src/components/sidebar/ProviderUpdatesPopover.tsx`, `ProviderUpdatesPopover.test.tsx`
- Modify: `packages/ui/src/components/sidebar/SidebarToolbar.tsx` (render `<ProviderUpdatesButton />` first), `packages/ui/src/components/sidebar/DevServerPopover.tsx`

- Move the attached-machine filter out of `useLiveDevServers` into a shared hook (`packages/ui/src/hooks/useLiveBackendIds.ts`) and use it in both.
- **Button:** `aria-label` and tooltip `Provider updates`, icon `download`, same props as its neighbours, badge as in `DevServerButton` but in `accent`. `spinner` with `animate-spin` while any row is waiting or updating. A row **can start** when it is `available` and has no `waiting` or `updating` run; `Update`, `Retry`, `Update all` and the badge all use that one rule. Rendered when any row can start or is waiting or updating, or the popover is open. The badge counts the rows that can start.
- **Popover:** `w-96`, opens upward and stays in the window. Title `Provider updates` and an `Update all` button, disabled when no row can start. Opening calls `fetchProviderUpdates(id, true)` for every live backend.
- **Rows:** `available` and `blocked` ones, plus any with a run. Icon and label from the existing agent icon and label helpers. Text by state:
  - available: `2.0.29 → 2.6.6`, button `Update`
  - blocked: versions, then the reason; no button
  - waiting: `Waiting…`; updating: `Updating…`; no button, no versions (they can be unknown here)
  - updated: `Updated to 2.6.6`
  - confirm: versions, `More sessions started. Confirm to update.`, button `Update`, which opens the dialog with the current count
  - failed: versions, `Update failed: <message>` in the error colour, selectable, at most 6 lines, button `Retry` if it can start
  - second line `1 session running` or `2 sessions running` when there are any
- Machine headings only when more than one backend is live, in the sidebar's machine order.
- An `updated` row that was seen is hidden after the popover closes.
- **Confirming** uses `AlertDialog`. One row: title `Update OpenCode?`, text `2 OpenCode sessions are running. Updating replaces files they may be using.`, buttons `Cancel` and `Update`. **Update all**: title `Update all providers?`, one line per affected agent, with the machine name when there are several. No sessions: no dialog. A `{ confirm }` answer opens the same dialog with the new count.

- [ ] **Step 1: Failing tests:** only `current` rows, or only `blocked` ones, show no button; an `available` one shows badge `1`; it is the first button of the toolbar; the popover stays when the last row finishes; each row text above; a failed row that is no longer `available` has no `Retry` and is not counted; two sessions ask first, and Cancel sends nothing; Update all with two affected agents asks once and sends one request per available row with its count; `{ confirm: 3 }` asks again; an offline machine's rows are gone.
- [ ] **Step 2:** Implement; run the test file on its own.
- [ ] **Step 3:** Look at it in the browser dev UI against a sandboxed backend (handoff) with every row state, in one dark and one light theme, at the narrowest sidebar width. Register the dev server and stop it afterwards.
- [ ] **Step 4:** `bun run typecheck`, lint, the pen-icons tests and the sidebar tests pass. Commit `feat(ui): update providers from the sidebar`. Update the handoff.
