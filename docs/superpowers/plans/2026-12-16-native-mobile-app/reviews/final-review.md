Pairing can switch machines after dismissal, chat reconnects can fetch the same snapshot twice, and interrupted CLI sessions are presented as running. Workspace typechecks and 398 focused tests passed; the desktop Mobile Access test could not start because the read-only sandbox blocked temporary-directory creation.

Full review comments:

- [P2] Prevent pairing from switching machines after Back — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/navigation/RootNavigator.tsx:115-117
  If the user starts pairing and then taps Back or swipes back while the exchange is pending, `beforeRemove` clears only the link. A later successful reply still switches machines and clears the previous machine’s drafts and routes. I reproduced the switch with a delayed exchange. Cancel the pending switch when the route is dismissed, or prevent dismissal until pairing finishes.

- [P2] Resubscribe only once when a chat reconnects — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/SessionScreen.tsx:220-224
  On the first reconnect after opening a chat, the SDK store’s reconnect handler sends `SDK_SESSION_SUBSCRIBE` before this effect replaces it and sends the same request again. I verified both RPCs with a fake transport. If the missed events no longer fit in the replay buffer, the backend builds and sends two uncompressed snapshots of up to 1 MiB each, and the phone discards the first. Give one handler ownership of reconnection and use its sync state to gate the stop controls.

- [P2] Show interrupted CLI sessions as stopped — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/session/CliSessionCard.tsx:19-24
  After a backend restart, task and project CLI agent sessions can remain listed with `state: "interrupted"` even though their PTYs are gone. The card shows an “interrupted” status but still says the agent is running and tells the user to open its terminal to type. Show that the session stopped and direct the user to resume it on the paired machine when it is resumable.
