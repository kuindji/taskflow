# Handoff: messages between agents (TSK-88)

**Next step:** Section 2, `02-tools-and-cli.md`.

| Section | Status | Commits | Neon |
|---|---|---|---|
| 1. Sender and delivery | done | 167eb351, fc46e217 | round 1: one blocking finding, fixed; round 2: Clear |
| 2. Tools and CLI | not started | | |
| 3. Desktop | not started | | |
| 4. Phone | not started | | |
| 5. Skill and the real check | not started | | |

**Base of section 2:** fc46e217

## Facts

- The plan was reviewed by Neon in two rounds; the second was clear.
- A checkout of t3code at 6d49115c is in `/tmp/t3code-OwK9/repo`. If it is gone, the wording that is needed is already in the sections. Section 5 deletes it.

- `sendPrompt(id, text, undefined, { mode: "steer", sender })` is the whole call for an agent's message; `sender` is `SdkMessageSender` from `@taskflow/shared`. `sdk/agent-message.ts` adds and removes the line; nothing outside the manager needs to.
- `sendPrompt` rejects when nothing was sent: chat not running or closing, queue full, message too big. It also rejects when delivery is unknown; then the message stays in the queue as unconfirmed and holds it ("Accepted" in the index). `SendCutOffError` is a stop during the send.
- `isStopped(id)` is true for a chat that was just resumed by a Taskflow restart and hasn't had its "continue" message yet (`awaitsContinue` in the manager): its last turn was cut off. A message sent then puts the queue on hold. The design says "not ready yet" for that moment, so the service has to check it before it sends.
- When the owner stopped a chat and an agent's message waits there, the queue is paused. What the owner writes next joins that paused queue, as with any paused queue today; it takes Resume to go on. The design's "until the owner resumes it or writes" is therefore only half true. For the owner to judge when trying it.
- `ubuntu-desktop` can run typecheck, lint and the backend tests (clone from a bundle, `bun install --frozen-lockfile`; all green at fc46e217).

## Deviations

- Section 1: trimming a long transcript (`TaskStore.compactSdkLogBuffer`) rebuilds a message from known fields, so it now keeps `sender` too. The plan didn't list `task-store.ts`.
- Section 1: the check for a closing chat also covers `SdkSteerUnsupportedError`, not only `SdkDefinitivePreDeliveryError` (Neon's finding).
