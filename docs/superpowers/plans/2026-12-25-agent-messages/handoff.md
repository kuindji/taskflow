# Handoff: messages between agents (TSK-88)

**Next step:** Section 4, `04-phone.md`.

| Section | Status | Commits | Neon |
|---|---|---|---|
| 1. Sender and delivery | done | 167eb351, fc46e217 | round 1: one blocking finding, fixed; round 2: Clear |
| 2. Tools and CLI | done | 9bda9500, ab34805b, ce16f291, 3f2ff9fe, 572705fb, 616a5bf6 | round 1: Clear with non-blocking follow-ups; two of three fixed in 616a5bf6 (not reviewed again) |
| 3. Desktop | done | 7a3dfa4e, 489fd3f3 | round 1: Clear with two non-blocking follow-ups, both fixed in 489fd3f3 (not reviewed again) |
| 4. Phone | not started | | |
| 5. Skill and the real check | not started | | |

**Base of section 4:** 489fd3f3

## Facts

- The plan was reviewed by Neon in two rounds; the second was clear.
- A checkout of t3code at 6d49115c is in `/tmp/t3code-OwK9/repo`. If it is gone, the wording that is needed is already in the sections. Section 5 deletes it.

- `sendPrompt(id, text, undefined, { mode: "steer", sender })` is the whole call for an agent's message; `sender` is `SdkMessageSender` from `@taskflow/shared`. `sdk/agent-message.ts` adds and removes the line; nothing outside the manager needs to.
- `sendPrompt` rejects when nothing was sent: chat not running or closing, queue full, message too big. It also rejects when delivery is unknown; then the message stays in the queue as unconfirmed and holds it ("Accepted" in the index). `SendCutOffError` is a stop during the send.
- `isStopped(id)` is true for a chat that was just resumed by a Taskflow restart and hasn't had its "continue" message yet (`awaitsContinue` in the manager): its last turn was cut off. A message sent then puts the queue on hold. The design says "not ready yet" for that moment, so the service has to check it before it sends.
- When the owner stopped a chat and an agent's message waits there, the queue is paused. What the owner writes next joins that paused queue, as with any paused queue today; it takes Resume to go on. The design's "until the owner resumes it or writes" is therefore only half true. For the owner to judge when trying it.
- `ubuntu-desktop` can run typecheck, lint and the backend tests (clone from a bundle, `bun install --frozen-lockfile`; all green at fc46e217).
- Section 2: `agent-message-service.ts` is behind both the MCP tools (`mcp/chat-tools.ts`) and `/api/chats` (`routes/agent-message-routes.ts`). `chat_list` and `GET /api/chats` answer `{ chats }`.
- An agent sees new tools and the new prompt only in a chat started by a Taskflow that has them. Section 5 needs a build with these commits.
- `restart-resumer.test.ts`, "says nothing about a chat that is closed while its failure is dealt with", sometimes times out on `ubuntu-desktop`: 4 of 12 runs at fc46e217, 1 of 12 after section 2. It passes on the Mac. Not from this work.
- The shell CLI has to run under `dash`, too: a bare `shift` without arguments ends the script there. `ubuntu-desktop` finds that, the Mac doesn't.
- An automated security check asked for the owner's approval before `chat_send`. Not done: the owner decided there are no limits on who may message whom.
- Section 3: `isSaidAfter` (used by the phone through `@taskflow/session-ui/core`) already skips agents' messages.
- An agent's queued message that starts with `/` is not a command: the backend puts the sender line in front and lets it be sent into a turn. The desktop offers "Send now" for it. The phone's check is in `feed-rows.ts` (`isSdkSlashCommandPrompt(prompt.text)`) and needs the same exception.
- Nothing tells a drawn name that its chat opened or closed. The desktop asks again on hover and on click.
- `ubuntu-desktop` also runs typecheck, lint and all `session-ui` and `ui` tests, one file at a time; all green at 7a3dfa4e. Lint has 26 older warnings, and six older simulator files in `packages/ui` aren't formatted.

## Deviations

- Section 1: trimming a long transcript (`TaskStore.compactSdkLogBuffer`) rebuilds a message from known fields, so it now keeps `sender` too. The plan didn't list `task-store.ts`.
- Section 1: the check for a closing chat also covers `SdkSteerUnsupportedError`, not only `SdkDefinitivePreDeliveryError` (Neon's finding).
- Section 2: chats that a restart has yet to resume are listed too, as `starting`. Otherwise an agent could take a missing chat for a closed one.
- Section 2: the paragraph for agents is its own constant next to `PROMPT_BASE`, because `PROMPT_BASE` is how older Kimi conversations are recognized. It says "a running server": a test forbids "dev server" in the prompt.
- Section 2: `drainNextQueuedPrompt` still throws a plain `Error` for unconfirmed delivery (Neon's follow-up). No agent's message takes that path.
- Section 3: `chatOpener` goes through the session media context (`MediaHostCallbacks`), as the other host callbacks do, so `media-context.ts` and `MediaContext.tsx` changed too. The name may be as wide as a bubble can get (85%), not as the bubble under it: a short "ok" would otherwise hide the name.
- Section 3: `sessionOwner` counts a tab that is being closed as not open.
