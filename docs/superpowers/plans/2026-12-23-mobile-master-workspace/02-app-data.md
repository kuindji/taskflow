# Section 2: app data (`packages/mobile-core`, `packages/shared`)

- `packages/shared/src/utils/`: a small `isUnsupportedRequest(error, type)` that knows both answers of an older backend ("No handler for message type: …", "… is not permitted for mobile"). `isClosedChatsOutdated` uses it.
- `session-launch.ts`: export `MobileSessionOwner = ClosedChatOwner | { master: true }`. It replaces the copies in `lib/session-lookup.ts` and `lib/launch-retry.ts`.
- `closed-chats.ts`: `closedChatOwner(owner)` returns the task or project owner, or null for master. This one rule decides both the Chats buttons and the close text.
- `mobile-store.ts`: `masterSessions: SessionRef[] | null` (null: not loaded, or not offered by this machine).
  - Loaded in `loadInitialData` and in `refreshTasks`, whose callers need the list to be current after a close or resume. Only an unsupported request becomes null; other errors behave as for the other lists.
  - The broadcast carries the whole list, so ordering needs one sequence shared by both loaders and the broadcast: each request takes a number when it is sent, each broadcast when it arrives, and a list (or an "unsupported" answer) is applied only if nothing with a higher number has been. `reset()` takes a number too, which drops responses in flight.

Tests: load, older backend, another failure, broadcast during a load, reset during a load, overlapping loads finishing in either order, launch payload for master.
