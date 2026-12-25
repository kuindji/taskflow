# Messages between agents (TSK-88)

Status: approved by the owner on 2026-12-25.

"My call" marks a choice the owner has not made. Everything else is the owner's decision, something they agreed to in conversation, or how the code works today.

## Why

Agents from different providers run at the same time and share the owner's devices. When Claude and Astra (Codex) both need the iPad, they have no way to talk about it. Claude can message other Claude sessions; nothing works across providers.

`agent-device` already lets only one session hold a device and names that session in its error. But agents pick names like `tfph`, so the blocked agent can't tell whose session it is.

## Goals

- An agent in Taskflow can see which other chats are running, and message any running SDK chat, whatever the provider.
- The receiving agent knows which agent wrote, and can answer.
- The owner sees in the chat that an agent wrote the message, not they.
- An agent blocked on a device knows which chat to ask.

It fails if an agent takes a message from another agent for the owner's word, if the sender is told a message was accepted when it wasn't, or if agents still close each other's device sessions.

## Not included

- Terminal agents receiving messages (owner's decision). Taskflow would have to type the text and press Enter, which could answer an open approval prompt.
- Device tools in Taskflow, or Taskflow tracking who has a device (approach B).
- Other machines. Only chats of the same backend.
- Images, waiting for another chat's turn, interrupting or configuring another chat, sending to several chats at once.
- Changing Claude's own messaging between Claude sessions.
- Marking the first prompt of a chat that another agent started (my call). It still looks like the owner's message, so existing chains of sessions don't change.
- Telling the sender about an accepted message that is dropped later (my call): the owner stops the turn before the agent read it, removes it from the queue, or closes the chat. The owner did that on purpose and is there.

## Approaches

- **A. Messaging, plus a naming rule. Picked by the owner.** Agents get list, read and send. The `agent-device` skill makes the Taskflow chat ID the session name, so the "in use" error says whom to message. It also serves other shared things, such as a dev server or a branch. It relies on agents following the skill.
- **B. A, plus device tools like t3code's.** Taskflow opens devices and says which chat has one. Doesn't rely on naming, but is much more work, and t3code's tools cover only simulators and emulators, not the owner's iPad and iPhone.
- **Copying t3code's code as it is.** Ruled out: it is written against their orchestrator. The behaviour and wording are ported instead. References (MIT, commit 6d49115c): `apps/server/src/mcp/toolkits/orchestrator/tools.ts` (`t3_thread_list`, `t3_thread_read`, `t3_thread_send`), `packages/contracts/src/orchestrationV2.ts` (`withMessageSenderNote`), `apps/server/src/mcp/toolkits/device/handlers.ts`.

## How it goes

```
Astra:  opens the iPad -> "in use by session <Claude's chat ID>"
Astra -> Claude:  "I need the iPad for about 10 min. Tell me when you're done."
Astra:  goes on with other work, or ends its turn
Claude: finishes, closes its device session -> Astra: "The iPad is free."
Astra:  the message starts a new turn, and it opens the iPad
```

If Claude's chat is idle but its device session is still open, the message starts a turn there, and Claude closes the session.

## What agents can do

| | SDK chats | Terminal agents |
|---|---|---|
| List running chats | MCP tool | `taskflow-cli session list` |
| Read a chat's latest messages | MCP tool | `taskflow-cli session messages <id>` |
| Send a message | MCP tool | `taskflow-cli session send <id> "<text>"` |
| Receive a message | yes | no |

The MCP tools go into the existing `taskflow` server (`packages/backend/src/services/mcp`), which every SDK chat already has. The CLI commands and the tools share one service in the backend. `session input` stays as it is, for terminals.

**List.** For each chat: ID, name, agent type, task and project, whether it is working, idle or waiting for the owner, and whether it can receive. The caller's own chat is marked. Terminal agents are listed as unable to receive. Background runs (`isInternal`) are left out (my call), as in Broadcast.

**Read.** The newest messages of one SDK chat: the user's, agents' and the assistant's text, without tool calls (my call). Limited in size, with a way to get older ones. It lets an agent see what the other is doing before it interrupts.

**Send.** Takes a chat ID and text. A message that doesn't fit in the chat's queue (20 messages, and a limit on total size) is refused with a reason. The builder sets a lower limit for one message, so the same text doesn't pass or fail depending on whether the chat is idle.

There are no limits on who may message whom: the owner decided on 2026-12-22 that SDK chats have the same access as the CLI. t3code's permission checks are not ported.

## Delivery

Sending uses `SdkSessionManager.sendPrompt` with `mode: "steer"`, and without `ahead`, so the owner's queued messages keep their place (my call).

| The chat is | What happens | The sender is told |
|---|---|---|
| idle | the message starts a turn | started |
| stopped by the owner, no newer turn | it waits in the paused queue until the owner resumes it or writes (owner's decision) | queued, the owner stopped this chat |
| working, Claude or Codex | it goes into the current turn | delivered into the running turn |
| working, other agents | it is queued until the turn ends | queued |
| waiting for the owner's answer, approval or secret | it is queued | queued, waiting for the owner |
| its queue is paused | it is queued until the owner resumes it | queued, paused |
| Taskflow waits to restart | it is queued and goes out afterwards | queued |
| its queue is full | nothing is sent | that the queue is full |
| starting, or not yet resumed after a restart | nothing is sent | not ready yet, try again shortly |
| closed or not running | nothing is sent | that the chat is closed |
| a terminal agent or background run | nothing is sent | that it can't receive |
| the sender's own chat | nothing is sent | an error |

An open secret card needs care (my call): today any message, sent or queued, ends the card's waiting call, because it is assumed to come from the owner. A message from an agent must leave the card waiting, and must not be steered in past it.

"Not ready yet" must never be reported as closed: the skill lets an agent close the device session of a closed chat.

"Started" and "delivered" don't mean the other agent agreed. The tool's description says so, and says not to poll: an answer arrives as a message and starts a new turn. It also says not to send thanks or bare confirmations, so two agents don't keep waking each other.

A queued message survives a Taskflow restart like any other, and keeps its sender.

## Who sent it

**For the agent:** a line above the text, after t3code's:

```
[Taskflow: the agent in chat "<name>" (<chat ID>) sent this message, not the user. Reply with <the send tool>.]
```

A message from a terminal agent says instead that the sender can't receive a reply.

The line goes in front of every message from an agent, also one that starts with `/` (my call; t3code leaves those bare). Another agent then can't run a slash command such as `/compact` in the chat.

For an SDK chat the backend takes the sender from its session token, never from what the agent says. A terminal agent's sender is the `TASKFLOW_SESSION_ID` the CLI passes, which is good enough on the owner's own machine (my call).

**For the owner:** the chat item and the queue entry carry the sender apart from the text, so the apps show the clean message with its sender and never the bracketed line. The name is saved with the message, so it stays after the sender closes.

```
                    from Astra: fix iPad layout  ↗
        ┌────────────────────────────────────────┐
        │ I need the iPad for about 10 min. Tell │
        │ me when you're done.                   │
        └────────────────────────────────────────┘
```

- If the owner edits an agent's message in the queue, it becomes the owner's own message and loses the sender (my call).
- Desktop and phone. A neutral bubble instead of the owner's accent colour (my call).
- Clicking the sender opens that chat if it is still open; otherwise the name is plain text.
- The sending chat shows its tool call as usual.
- A turn started by another agent counts as any other for unread marks, the Attention list and push (my call).
- The TUI doesn't show SDK chats, so nothing changes there.

Older phone apps ignore the new field and show the message as the owner's until they are updated.

Drivers build the `user_message` item from the text they send, in several places, and Codex echoes it back. The builder decides where the line is added and taken off again. It must not show up in the apps, in the chat's generated name, or after a restart or restore.

## The `agent-device` skill

The owner's own skill, in `~/.dotfiles/agents/skills/agent-device/SKILL.md`. Changes:

- In Taskflow, the session name is `$TASKFLOW_SESSION_ID`. Outside Taskflow, any name, as now. For a second device in the same chat, add a suffix: `$TASKFLOW_SESSION_ID-iphone`.
- When a device is in use, the error names the holder. Message that chat: what is needed and for how long. Then do other work or end the turn.
- Never close another chat's session to get the device, although `agent-device` suggests exactly that command in its error.
- One exception (my call): if Taskflow says the chat is closed, nobody is using the device any more, and that session may be closed.
- When asked for a device: finish the current step, close the session, and answer. If it takes longer, say how long.
- If the session name is not a chat ID, or the chat can't receive, tell the owner.

## Other instructions for agents

- The Taskflow prompt every agent gets has one or two lines: other agents run in parallel; when something shared is taken, message the chat that has it.
- `taskflow-cli-session-commands.md` documents the three commands, and sending the first message to a terminal agent is described as not possible.
- The MCP server's instruction text is cut by Codex after about 250 characters. It has to mention messaging and still keep the line about secrets.

## Left to the builder

Tool names and exact wording, the shape of the types and requests, page sizes, protection against sending twice after a lost reply, and tests. The CLI exists twice, the shell script and the TypeScript version, and both need the commands.

## Done when

On the owner's Mac, a Claude and a Codex chat settle who uses the iPad without the owner stepping in, and both chats show who wrote what. Also checked: a message to an Antigravity chat in the middle of a turn, to a closed chat, and from a terminal agent.
