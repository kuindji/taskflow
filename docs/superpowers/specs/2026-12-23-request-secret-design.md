# Agents can ask for a key

TaskTray: TSK-67.

Status: approved by the owner on 2026-12-23, built and checked with real agents the same day.

"My call" marks a choice the owner has not made. Everything else is the owner's request,
something the owner agreed to in conversation, or how the code works today.

## Why

An agent sometimes needs an API key or a password to go on. Today the owner has to paste it
into the chat, where it stays in the transcript and in the model's context. The owner wants to
hand it over when the agent needs it, without the value showing up in the chat. t3code has
this as `request_secret`.

## Goals

- An agent in an SDK chat can ask for one value, or for several at once.
- The owner answers from desktop, iPhone or iPad, right away or hours later.
- The value never reaches the transcript, the model's context through Taskflow, or a log.
- The agent goes on by itself once it has the answer.

## Non-goals

- Recognising keys pasted into the composer (t3code's chips). Not what the owner asked for.
- A permanent key store. A key that should last can be copied by the agent from the file into
  the macOS Keychain or wherever the project keeps its keys.
- 1Password and other secret providers.
- Terminal (CLI) sessions and the TUI. Could come later through `taskflow-cli`.
- Multi-line values such as PEM files (my call).

## What would make it a failure

- The value turning up in a transcript, a log, a notification or a synced folder.
- A card nobody has answered yet keeping the owner from writing to the chat.
- An answer that is saved but never reaches the agent.
- An agent asking for the key in the chat because it doesn't know about the tool.

## Approaches

1. Keep the tool call open until the owner answers, as t3code does. The agent goes on where it
   was, but the card is gone after 10 minutes.
2. Return at once and send the answer later as a message. The card can wait for hours, but the
   agent stops every time.
3. Keep the call open for a while, then leave the card open and send the answer as a message.
   **Picked by the owner, with a wait of 5 minutes.**

## The tool

`request_secret`, next to `html_render` on Taskflow's own tool server, so every SDK agent has
it. It never needs a permission prompt; the card is the prompt.

| Input | |
|---|---|
| `label` | Card title, e.g. `OPENAI_API_KEY` |
| `reason` | What it is for and where to get it |
| `url` | Optional http(s) page where the owner gets the value |
| `placeholder` | Optional |
| `fields` | Optional, 1 to 8 values in one card, each with `name`, `label`, `placeholder`, `secret` (false shows the text, e.g. an email) and `optional` |

| Result | The agent is told |
|---|---|
| `saved` | The path of the file, or one path per field. Read it inside commands, never print it. Deleted after 24 hours. |
| `declined` | Don't ask again, in the chat or elsewhere. Say what is blocked and go on without it. |
| `waiting` | The card is still open. The answer comes as a message after the turn. Finish what works without it, then end the turn. Don't wait for it or ask again. |
| `cancelled` | The card was closed with the turn. Ask again only if still needed. |

The description tells the agent to call the tool instead of asking for a key in the chat.
Codex hides the tools of a server until it searches for them, and shows only the server's own
short text. So that text names `request_secret` as well; without it Codex asked in the chat.

## How a request runs

1. The agent calls the tool. The card appears in the chat, and the chat counts as needing the
   owner, with the same dot, sidebar entry and notification as a question has today.
2. Answered within 5 minutes (less for Antigravity, see below): the tool returns the result and the agent goes on.
3. Not answered: the tool returns `waiting`. The card stays, and so does the mark on the chat.
4. A later answer is sent to the chat as a message: the label and the file path, or that the
   owner declined. An idle chat starts a turn with it. In a running turn it waits
   for the end of that turn and then goes first, ahead of queued messages (my call, changed in
   the plan review: Codex can lose a message sent into a running turn).
5. If Taskflow can't tell whether an answer arrived (a crash, a Stop, a failed start at that
   moment), the card comes back: "This may not have reached the agent", with Dismiss and Send
   again. Taskflow doesn't send it again by itself then (my call, added in the plan review).

Rules around it:

- **An open card never blocks the chat.** Today any open request holds back every message, so
  secret requests are kept apart from approvals and questions.
- If the owner sends a message into the running turn while the tool waits, the tool returns
  `waiting` at once, so the message isn't stuck behind it (my call).
- Stop during the 5 minutes closes the card. Stop later leaves it open.
- If the agent's own program gives up on the call early, that counts as step 3, not as a
  failure. An agent with a shorter limit still gets its answer.
- An open card survives a restart of Taskflow, and doesn't hold up an update once the tool has
  returned. A card whose call was cut off by a restart becomes a waiting card.
- After a crash or a plain quit, a chat waits for the owner to press Resume, as today. Its open
  cards can be answered once it is resumed, and not before (my call: answering would otherwise
  have to start an agent the owner hasn't resumed). After an update, chats resume by themselves.
- Closing the chat closes its cards. A restored chat doesn't bring them back (my call), except an
  answer that was saved and hadn't reached the agent: that card returns with Send again.
- At most 5 open cards per chat (my call). Two devices answering at once: the first one wins,
  and the other sees that it was already answered.

## What the owner sees

Desktop shows the card above the composer, where questions are. The phone shows it in the feed.

```
🔑 OPENAI_API_KEY                    Agent access for 24h
Needed to run the transcription test.
Get it at platform.openai.com ↗
[ ••••••••••••••••••••      👁 ]   [Decline] [Save]
```

- Secret values are masked, with a button to show them. Password managers and autofill are kept
  out of the field.
- Save is off until every required field has a value. A failed save keeps what was typed.
- The link shows its real host and opens in the browser.
- Afterwards the chat shows one quiet row, "OPENAI_API_KEY · Saved" or "· Declined". The
  message that carries a late answer is shown as such a row, too, not as something the owner
  wrote (my call).
- An app that is too old to know these cards shows nothing for them and keeps working.

## Where the value goes

- From the app to the machine the agent runs on, over the connection the app already uses, in a
  message type of its own that is never logged or stored.
- Into a file only the owner's user account can read (folder `0700`, file `0600`), under a
  random name in `secrets/` in Taskflow's config folder. Never in the data folder: it can be
  moved to a synced place. Moving the data folder doesn't touch `secrets/`.
- Files are deleted 24 hours after they were saved, checked once Taskflow has started and every hour. An
  agent that finds its file gone can ask again. Closing
  the chat doesn't delete them earlier, because a running command may still need them (my call).
- Taskflow's media links can't serve them: the config folder is already off limits there. Its
  file views can't open the files and search leaves them out, in case a project contains the config folder.
- The agent is told to pass a value through the environment or stdin, not as an argument, where
  other programs could see it.
- The value is stored as typed, up to 4096 characters. Only a line break at the end is removed.
- With a card, Taskflow keeps the label, reason and link. Never the value.

**What this doesn't do:** the agent's commands can read the file, so a careless command can
still print the value into the chat. The tool tells the agent never to do that. t3code has the
same limit.

## Waiting 5 minutes

Measured on 2026-12-23 with a test server that held one tool call for 330 seconds. "Keep-alive"
means the server sends a sign of life every 15 seconds while it waits.

| Agent | Plain reply | Keep-alive |
|---|---|---|
| Claude 2.1.357 (limit set to 420 s) | works | works |
| Codex 0.179.0 (limit set to 420 s) | works | works |
| OpenCode 2.0.29, through Taskflow's bridge | cut off after 303 s | works |
| Antigravity 1.6.3 | cut off after 180 s | cut off after 180 s |
| Kimi 2.10.2 | not tested, not signed in | not tested, not signed in |

Checked again with the finished build, nobody answering: Claude, Codex and OpenCode got
`waiting` after 5 minutes, Antigravity after 2:45. All four ended their turn and took the
answer later. Kimi still isn't tested.

What follows from it:

- The wait is 5 minutes for Claude, Codex, OpenCode and Kimi. **Antigravity gets 2 minutes 45
  seconds**: it ends every call after 3 minutes and no setting for that was found.
- The reply is sent with keep-alive.
- Taskflow's server and its Claude and Codex settings end a tool call after 2 minutes today. For
  this they have to allow more than 5.
- Kimi reads its limit from `KIMI_MCP_TOOL_TIMEOUT_MS`, so Taskflow sets that. If it doesn't work
  as expected, the card still stays open and the answer comes as a message.
- The bridge for OpenCode and Kimi handles one call at a time. It has to handle several, or a
  waiting card holds up every other Taskflow tool.

## Left to the builder

- How open cards are stored and sent to clients, within the rules above.
- Names of types and messages, and what is shared between desktop and phone.
- What to port from t3code (MIT, `38ca159`): `packages/client-runtime/src/secretRequest.ts`,
  `apps/web/src/components/chat/SecretRequestCard.tsx`,
  `apps/mobile/src/features/threads/SecretRequestCard.tsx`,
  `apps/server/src/secrets/SecretRequests.ts`.
