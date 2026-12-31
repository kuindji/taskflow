# Section 5: the phone gets tickets

Read the spec's "App check without a database", "Tickets", "Encryption", "What people see" and "Older versions".

## Files

- `packages/mobile/src/lib/relay-access.ts` (new, no native imports), `src/native/relay.ts` (new)
- `src/lib/push-sync.ts`, `src/push/PushProvider.tsx`, `app.config.ts`, `package.json`, `bun.lock`

New dependencies: `@expo/app-integrity ~58.0.2`, `expo-constants` at the version `bunx expo install` picks.

`extra.relayUrl`: `TASKFLOW_RELAY_URL` when set at build time (empty means none), else the development or production address from the Global Constraints by variant. A comment says that someone who builds under their own team must set their own or none.

### Task 5.1: Storage

**Produces** (`relay-access.ts`):

```ts
export const PUSH_KEYS_STORAGE_KEY = "taskflow.push-keys.v1";
export interface RelayEntry { /** The pairing's public ID. */ device: string; url: string; token: string; ticket: string; renewAt: number; keyId: string; secret: string; /** The computer hasn't confirmed it yet. */ pending?: true; /** Set once replaced. */ expiresAt?: number }
export interface RelayStore {
    /** The pending entry if there is one, else the confirmed one. Never a replaced one. */
    current(device: string, token: string, url: string): Promise<RelayEntry | null>;
    /** Saved as pending before the computer hears of it, in place of an earlier pending one. */
    add(entry: RelayEntry): Promise<void>;
    /** The computer has this one: older entries of the device end in an hour. An end already set stays, and nothing is written when nothing changes. */
    confirm(entry: RelayEntry): Promise<void>;
    /** The computer refused this one. */
    drop(entry: RelayEntry): Promise<void>;
    /** The pairing is over. */
    forget(device: string): Promise<void>;
    /** Drops the entries of every other pairing, and expired ones. */
    keepOnly(devices: readonly string[]): Promise<void>;
}
export function createRelayStore(deps: { read(): Promise<string | null>; write(raw: string): Promise<void>; now(): number }): RelayStore;
```

- One hour, because a notification sent just before the change can arrive that late. The confirmed entry stays usable while another is pending.
- Changes run one after another. A failed read rejects and never leads to a write. Unreadable JSON counts as empty.
- `native/relay.ts` reads and writes with expo-secure-store: `accessGroup` = `extra.pushKeyGroup`, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`.
- Don't follow the controller's machine list: it shows removals and new pairings before they are saved, and puts them back when saving fails or the pairing is cancelled. Give the controller a dependency `forgetPairing(device)`, called where a pairing is really over: in `remove` beside `forgetMachine` (also for a newer or older token of that machine), after a successful re-pair where the replaced token is signed out, in `onUnauthorized` for the rejected token, and in `rollBack` for the new token.
- `keepOnly` runs once per app start, after the saved machines loaded, to clear leftovers. Not after a failed load.

- [ ] Test `relay-access.test.ts`: another token, URL or device gives null; `add` without `confirm` keeps the old entry's key and `current` gives the pending one, also after a reload; `confirm` ends the old one in an hour; confirming again half an hour later doesn't move that end and doesn't write; `drop` of a pending one leaves the confirmed one; `keepOnly([])` empties, a failed read writes nothing; two `add` calls at once keep both.
- [ ] Test in `connection-controller.test.ts`: `forgetPairing` gets the right ID after a removal, a revoke and a re-pair; a removal whose save fails and a cancelled re-pair don't forget the pairing that stays. `keepOnly` isn't called after a failed load. And with the real controller, the real store and the guard as `PushProvider` builds it: the only machine is removed while `request` is pending, `request` then answers, and the store stays empty; the same for a revoke and a re-pair.
- [ ] Implement, run, commit `feat(mobile): keep relay tickets and message keys`.

### Task 5.2: Getting and renewing

**Produces:**

```ts
// relay-access.ts
export class RelayUnsupportedError extends Error {}
export function requestTicket(address: PushAddress, deps: { url: string; fetch: typeof fetch; attest(text: string): Promise<{ keyId: string; attestation: string }>; timeoutMs?: number }): Promise<RelayTicketResponse>;
// native/relay.ts
export function attest(text: string): Promise<{ keyId: string; attestation: string }>; // RelayUnsupportedError when `isSupported` is false
```

`attest` passes `attestedText(...)` unhashed: `attestKeyAsync` hashes it itself. After `ERR_APP_INTEGRITY_SERVER_UNAVAILABLE` it reuses the same App Attest key for the next try, as Apple asks; after any other error it makes a new one.

`createPushSync` lives as long as the app and sees every machine, so the relay belongs to the connection. In `push-sync.ts`, `PushConnection` gains:

```ts
relay: {
    current(address: PushAddress): Promise<RelayEntry | null>;
    /** Asks the relay and makes the new key. Stores nothing. */
    request(address: PushAddress): Promise<RelayEntry>;
    add(entry: RelayEntry): Promise<void>;
    confirm(entry: RelayEntry): Promise<void>;
    drop(entry: RelayEntry): Promise<void>;
} | null; // null without a relay address
```

`PushProvider` builds it with the pairing ID of the machine that connection was made for, read once, not from the controller's state later. After `request`, check `isCurrent()` before `add`: otherwise a switch or an unpairing during the request would store a key for the wrong or a forgotten pairing. The connection must be over before `forgetPairing` runs, so that a late `add` can't follow it. `teardown` does that, but `remove` in `connection-controller.ts` has its own copy of those steps without `setReadyEpoch(0)`, so today `isCurrent()` stays true after the shown machine is removed. Add it there, right after `live = null`. Backoff is kept per pairing ID. One run:

1. Register with `current`'s access, if there is one. If the request fails or its answer is lost, the entry stays as it is and the next run sends the same one.
2. `route` is `own-key`: done, and nothing is confirmed or dropped.
3. `relay`: `confirm` the entry that was sent. If its `renewAt` has passed, renew.
4. `none`: `drop` the entry that was sent, if any, and renew. This covers no ticket and a refused one.
5. Renewing is `request`, the check above, `add` as pending, and registering again. The answer to that is handled by 1 to 4, except that it never renews a second time in one run. A failed renewal in case 3 leaves the status `ready`.
6. No `route`: an older computer. `key: "set"` is as today, `"missing"` is `old-machine`.

Renewing needs notifications to be wanted and allowed, and a current connection. A new ticket always comes with a new key ID and secret (`getRandomBytesAsync` from `expo-crypto`; the synchronous one can fall back to `Math.random` in development). After a failure `deps.schedule` starts the next attempt by itself, without waiting for another event, after 1 minute, doubling up to 1 hour; coming to the foreground doesn't reset it, a restart of the app does. A second `none` right after a new ticket counts as a failure. An unsupported device isn't asked again until the app restarts.

When a push key is removed on the computer while the app is open and idle, the phone learns of it at its next sync, at the latest when the app is opened again. That is accepted.

A later run that skips renewing because of the wait or an unsupported device keeps `relay-failed` or `relay-unsupported`; it doesn't go back to `checking`.

New statuses and their lines:

- `relay-failed`: `Couldn't set up notifications for when the app is closed. Taskflow will try again.`
- `relay-unsupported`: `This device can't confirm that it runs the real app, so notifications only arrive while the app is open.`

`no-key` with its line stays for builds without a relay address.

- [ ] Tests in `push-sync.test.ts`: the existing ones pass; each numbered case with the exact payloads sent; switched off or denied never calls `request`; a refused ticket gives one renewal, and ten more `sync()` calls within a minute give no more, and the retry after a minute comes without a call; a lost answer to a new ticket sends the same ticket again and then confirms it; `none` and `own-key` as the second answer; `dispose` cancels the retry; the key added and then removed on the computer; a new device token gets a new ticket; a machine switch, an unpairing and a revoke during `request` each store nothing and send nothing to the new machine; one machine's backoff doesn't hold up another; the failure line stays during the wait; both new lines.
- [ ] Tests in `relay-access.test.ts` for `requestTicket`: the exact text attested and body sent; 403, 429, 500, HTML with status 200 and a timeout reject without the token in the message.
- [ ] Implement, wire in `PushProvider.tsx`, run, commit `feat(mobile): get notifications through the relay`.

### Section checks

- [ ] Mobile and shared tests one file at a time, typecheck, lint. A simulator build starts and shows no push token as today. Delete build output.
