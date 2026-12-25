# Messages Between Agents Implementation Plan (TSK-88)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Any agent in Taskflow can list, read and message the running SDK chats, whatever the provider, and both sides and the owner see who wrote.

**Architecture:** A message from an agent is a normal prompt with a `sender`. `SdkSessionManager` puts a line naming the sender in front of the text at every hand-off to a driver, and takes it off again in `normalizeUpsertEvent`, the one place every driver's `user_message` passes. A backend service on top serves three MCP tools and three `taskflow-cli` commands. Desktop and phone draw the sender.

**Tech Stack:** Bun, TypeScript, React + Zustand (desktop), React Native (iOS), POSIX shell (CLI).

**Spec:** `docs/superpowers/specs/2026-12-25-agent-messages-design.md`

## Sections

Each file is the handoff for its section. Read this index, the spec and that one file.

1. [Sender and delivery](2026-12-25-agent-messages/01-delivery.md)
2. [Tools and CLI](2026-12-25-agent-messages/02-tools-and-cli.md)
3. [Desktop](2026-12-25-agent-messages/03-desktop.md)
4. [Phone](2026-12-25-agent-messages/04-phone.md)
5. [Skill and the real check](2026-12-25-agent-messages/05-skill-and-check.md)

Order: 1, 2, then 3 and 4 in either order, then 5.

## Global Constraints

- `bun` only. No `as any`. No export that nothing uses. No Co-Authored-By in commits. Don't disable lint rules.
- Commit on `main`, by section. Don't push.
- Reviews: Neon, through the `agent-review` skill. Read `~/.agents/ANNOUNCEMENTS.md` first.
- Only SDK chats receive. Only this backend's chats. No permission limits on who may message whom.
- An agent's message never goes ahead of the owner's queued ones, never ends the wait of an open secret card, and never starts a turn in a chat the owner stopped.
- Tool names: `chat_list`, `chat_read`, `chat_send`. CLI: `session list`, `session messages`, `session send`.
- One message is at most 16 KiB (`AGENT_MESSAGE_MAX_BYTES = 16 * 1024`).
- Ported from t3code: put its MIT source line on top of a file that takes wording from it, as `secret-tool.ts` does (commit 6d49115c).
- Format only your own files with `bun fmt <paths>`. Run tests from the repo root. Run UI and phone component tests one file at a time (`mock.module` leaks across files).
- Never bring an app to the front while testing.

## Accepted

- No protection against sending twice after a lost reply: the tools and the CLI call the local backend, and nothing retries by itself.
- An owner who pastes the exact sender line at the start of their own message sees it shown as an agent's message.
- A chat whose last turn was cut off by a Taskflow shutdown, and which wasn't continued, counts as stopped.
- When a steer can't be confirmed, the message stays in the queue as unconfirmed and holds the queue, as for the owner's own messages.

## Review Focus

Each line has its test in the section named.

1. The turn ends between "steer" and the hand-off: the message still arrives, once, instead of failing (section 1).
2. A chat is stopped, then Taskflow restarts, then an agent writes: the chat stays stopped (section 1).
3. A Codex echo or a restored chat repeats the message: the sender line never becomes visible (section 1).
4. A chat that is still starting or resuming is never reported as closed, because a closed chat's device session may be taken (section 2).
5. The sender's name contains quotes, brackets or a line break: the line is still recognised and taken off (section 1).
