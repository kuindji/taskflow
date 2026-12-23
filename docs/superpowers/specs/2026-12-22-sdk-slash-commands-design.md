# Agent commands through `/` in SDK chat (TSK-34)

## Why

In a CLI session, typing `/` lists what the agent can do. SDK chat has no such list. The owner
rarely uses these commands, occasionally `/compact`, but: "I wouldn't want to find myself in a
situation when I need something and it isn't there."

So this is a safety net. Completeness and findability matter more than a tidy, curated menu.

## Goals

- Typing `/` in an SDK chat, on desktop or mobile, opens a menu of what this agent, in this
  session, can run. Typing filters it.
- The list comes from the agent, so new skills and commands appear without a Taskflow change.
- `/compact` is first wherever the agent has it.
- `/compact`, `/review` and skills work in Codex SDK chat.

## Non-goals

- Commands an agent offers only in its terminal app. Those still need a CLI session.
- Lifting the OpenCode block. Its commands can switch to agents that bypass Taskflow's approvals,
  so only `/compact` stays available.
- Codex `/goal` and other Codex terminal commands beyond compact and review.
- The TUI, CLI sessions, Pi (no SDK mode), favourites, recents, and settings for the menu.

## Anti-goals

- Hiding a command that would have worked.
- Offering a command that Taskflow will then refuse.
- Escape closing the menu and also interrupting a running turn.

## Approaches

1. **Show everything the agent reports, with search. Chosen by the owner.** Most work, since it
   touches the backend, desktop and mobile, but nothing goes missing and no list needs upkeep.
2. Hand-picked commands per agent. Tidier and smaller, but the needed one is eventually absent,
   and the list goes stale.
3. No menu, only make typed commands work. Smallest, but it relies on remembering names of
   commands that are rarely used.

## What agents report (probed 2026-12-22 on the owner's Mac)

| Agent | Source | Result |
| --- | --- | --- |
| Claude | `initializationResult().commands` / `supportedCommands()`, then `commands_changed` | 167 entries with description, argument hint, aliases, `builtin`, `source`, sometimes `menuDescription` |
| Antigravity | ACP `available_commands_update` | 22, name and description |
| OpenCode | ACP `available_commands_update` | `init`, `review`, `compact` |
| Kimi | ACP `available_commands_update` | not probed, the CLI is logged out |
| Codex 0.179.0 | `skills/list`, invalidated by `skills/changed` | 22 skills, one disabled; no commands |

Today a typed `/command` reaches Claude, Antigravity and Kimi. OpenCode refuses all but
`/compact`. Codex receives it as plain text.

## Design

### Shared shape

A command has: `name` (without the slash), `description`, optional `argumentHint`, optional
`aliases`, and `kind`: `"command"` or `"skill"`. Descriptions are trimmed to one line of at most
200 characters on the backend, because skill descriptions can run to paragraphs.

### Backend

- Each driver keeps the current list in memory and exposes it on its handle.
- A new session request returns the list for a live session. Clients ask when the menu opens.
  The list is not a stream event, not in the snapshot, and never written to `.sdk.jsonl`: it is
  large, changes rarely, and means nothing once the session is closed.
- It uses the same session authorization as the other SDK session requests.

Per driver:

- **Claude:** seed from initialization, replace on `commands_changed` (which carries the full
  list). Prefer `menuDescription`. `builtin` entries are commands, the rest are skills. Leave out
  names starting with `__` and entries whose description starts with `(removed)`.
- **ACP agents:** keep descriptions and input hints, which `acp-protocol.ts` drops today. The
  existing name set stays the source for current routing. Kinds: Antigravity reports none, so all
  its entries are commands; Kimi's local built-ins are commands and the rest are skills.
- **OpenCode:** the list passes through the same allow-list that `validatePrompt` uses, so the menu
  and the refusal cannot disagree.
- **Codex:** `compact` and `review`, then enabled skills from `skills/list` for the session's cwd.
  Refresh on `skills/changed`. If `skills/list` fails, still return compact and review.

### Codex commands

- `/compact` calls `thread/compact/start`. Text after it is refused with a message, since Codex
  takes no instructions there.
- `/review` calls `review/start` on uncommitted changes. `/review <text>` uses the text as custom
  review instructions.
- `/<skill> <text>` starts a normal turn with a `skill` input (name and path) plus the text.
- `review/start` and `thread/compact/start` take no model, effort or permission fields, while the
  driver normally sends changed settings with the next `turn/start`. So the current settings are
  applied to the thread first (`thread/settings/update`). If that fails, the review is refused with
  a message, so it never runs with wider access than the chat shows. Compact runs regardless: it
  uses no tools.
- Skills load during session start, with a time limit so a slow lookup cannot hold up the session.
  If the list is missing when a `/name` is sent, the driver retries once. If that fails too, it says
  "Couldn't load Codex skills" and does not claim the command doesn't exist.
- With a loaded list, an unknown `/name` is refused before delivery: "Codex has no /name command in SDK chat."
  Messages that merely start with a path (`/Users/me/x`, or `/tmp is full`) stay ordinary text,
  using the root-path rule OpenCode already has, moved to one shared place.
- Each shows the typed text as the user's message, runs as a normal turn (working state, stop
  button, completion), and shows something when it finishes: "Conversation compacted" for compact,
  the review text for review. A finished compact also updates the context size.
- Images attached to `/compact` or `/review` are refused with a message.

### Menu behaviour (both platforms)

- **Opens** when the draft starts with `/` and the cursor is still in that first word, with no
  second `/` in it, so a pasted path does not open it.
- **Order with nothing typed:** `compact`, then other commands, then skills, each in the agent's
  own order. Small "Commands" and "Skills" headings separate them.
- **Order while typing:** name starts with the text; then a part after `:` or an alias starts with
  it; then name contains it; then description contains it. Case-insensitive, no headings.
- **Row:** `/name`, muted argument hint, one-line description.
- **Picking** a row replaces the first word with `/name ` and keeps focus. It never sends. A
  command such as `/clear` should not run from one stray key press.
- **No match:** the menu closes and typing carries on.
- **Loading:** the last list for this session shows at once and is replaced when the answer
  arrives. On the first open there is a "Loading commands…" row. If the request fails, or an older
  backend does not know it, no menu shows and typing works as today.
- The menu also works while a turn is running. Commands then queue, as they do now.
- Closed and read-only sessions have no menu.

Filtering, ordering and the open/close rule are one shared pure module used by both composers.

### Desktop

```
┌────────────────────────────────────────────────┐
│ Commands                                       │
│ /compact <instructions>  Summarize the convers…│
│ /context                 Show current context …│
│ Skills                                         │
│ /unslop                  Cut AI tells from any…│
└────────────────────────────────────────────────┘
 /▌                                          Send
```

- Sits above the input, as wide as the composer, about eight rows tall, then scrolls.
- Up and Down move, Enter or Tab picks, a click picks. Escape closes the menu only; it stays
  closed until the draft no longer starts with `/`.
- When the first word already equals a command's full name or alias, Enter sends as usual, so
  typing `/compact` and pressing Enter once works.
- Keys are ignored during IME composition, as in the current handler. Shift+Enter and the
  Cmd/Ctrl+Enter shortcuts keep their meaning.
- Focus stays in the textarea; the menu uses listbox roles with `aria-activedescendant`.

### Mobile

- The same list sits above the input capsule, up to about five rows, then scrolls. Tapping a row
  picks it without hiding the keyboard.
- No hardware-keyboard navigation in this version.

## Known limits

- `/effort` typed or picked in Claude changes the agent's effort without Taskflow's options popover
  noticing. That is already true of typed commands. `/model` is picked up on the next turn.
- A command not in the menu but typed by hand still goes to Claude, Antigravity and Kimi.

## Verification

- Unit tests per driver for listing and updating, using recorded shapes; Codex routing for compact,
  review, skill, unknown and path-like text; the shared filter; both composers' menu behaviour.
- Live checks on real agents: Claude `/compact` and one skill from the menu; Codex `/compact`,
  `/review` and one skill; OpenCode shows only compact; Antigravity lists its commands.
- One pass on desktop and one in the iOS simulator. Kimi needs the owner to log in first; until then
  it is covered by tests only.

## Left to the builder

- Request and type names, following the neighbouring SDK session requests.
- How a Codex compact or review turn maps onto the driver's existing turn bookkeeping. Confirm the
  notification order against the installed Codex before coding it.
- Exact spacing and colours, from the existing composer and popover styles.
