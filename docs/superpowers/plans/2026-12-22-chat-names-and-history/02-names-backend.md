# Section 2: Names

Know each chat's conversation and first message, then name it once.

## Task 2.1: Find late conversations

Today `discoverNativeSessionId` runs once, for 15 seconds after launch (`native-session-discovery.ts:303`). Codex, OpenCode, Kimi and Antigravity chats whose first message comes later never get an id.

**Files:**
- Modify: `packages/backend/src/services/native-session-discovery.ts`, `packages/backend/src/services/session-lifecycle.ts`
- Test: `packages/backend/tests/services/native-session-discovery.test.ts`, `packages/backend/tests/services/session-late-discovery.test.ts` (new)

**Produces:**

```ts
/** One look, no waiting. Null when none or more than one conversation could be this chat's. */
findNativeSessionId(q: { type: AgentType; cwd: string; homeDir?: string; startedAt: number; exclude: ReadonlySet<string> }): Promise<string | null>
```

Add it to the injectable `nativeSessionDiscovery` deps as `find`. `exclude` is the launch baseline plus every `nativeSessionId` held by an open ref or a closed entry.

The lifecycle keeps `{ baseline, startedAt, homeDir, cwd }` in memory per CLI launch without an id. A look is due only after Enter was sent (`noteTerminalInput`). It runs when the status next changes to `attention`, so the agent has written its own conversation by then, and once more in `retireSession`. Finding none keeps it due; finding one stores it with `patchOwnedSessionRef` and drops the record.

- [ ] Write failing tests:
  - a conversation created 60 seconds after launch is found after Enter and `attention`.
  - no look before Enter.
  - **two Codex chats in one folder, only B used:** B gets the id, A never does, also when A's status changes.
  - two unclaimed candidates: null, and the chat stays without an id.
  - an id held by a closed entry is not taken.
  - closing right after the first message still finds the id before the entry is stored.
- [ ] Run both files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `fix(sessions): find a terminal chat's conversation after its first message`

## Task 2.2: Claude reports its conversation

**Files:**
- Modify: `packages/backend/src/services/internal-agent-skill.ts` (Claude branch of `buildAgentLaunchSpec`), `packages/backend/src/api/routes/session-routes.ts`, `packages/backend/src/services/taskflow-cli.sh`, `packages/backend/src/services/taskflow-cli-bin.ts`, `packages/backend/src/services/session-lifecycle.ts`
- Test: `packages/backend/tests/services/internal-agent-skill.test.ts`, `packages/backend/tests/services/taskflow-cli.test.ts`, `packages/backend/tests/services/taskflow-cli-bin-session.test.ts`, `packages/backend/tests/api` (session routes)

**Produces:**
- `POST /api/sessions/:sessionId/conversation`, body = the hook's stdin JSON. Reads `hook_event_name`, `session_id`, `source`, `prompt`. Answers 204.
- `taskflow-cli session report-conversation`: posts stdin to it for `$TASKFLOW_SESSION_ID`. Prints nothing and exits 0 always, with a 5-second limit: a hook's stdout goes into Claude's context, and a failure must not disturb the chat.
- `reportConversation(sessionId, { nativeSessionId, prompt? })` on the lifecycle.

Launch Claude CLI sessions with `--settings` holding `hooks.UserPromptSubmit` and `hooks.SessionStart`, each one command hook running `taskflow-cli session report-conversation`; the first with `async: true`. Both CLI implementations must have the command (the shell script is what runs on macOS and Linux). Don't add it to the agent-facing command docs.

Rules: take the id from every `UserPromptSubmit`. From `SessionStart` take it only when `source` is `resume`: after `/clear` the new conversation is empty and can't be resumed. Patch the ref only when the id changed. Pass `prompt` to the namer (2.4). SDK agent tokens must not reach this route for another session.

- [ ] First check by hand, with the installed `claude`, in a scratch folder: hooks from `--settings` run in addition to the user's own hooks in `~/.claude/settings.json`; `UserPromptSubmit` sends `prompt` and `session_id`; the id changes after `/clear`; `SessionStart` with `source: "resume"` names the resumed conversation. Write what you saw in the handoff. If `--settings` replaces the user's hooks, stop: that is a gate.
- [ ] Write failing tests: launch arguments; both CLIs post stdin unchanged, print nothing and exit 0 when the backend is down; the route stores a changed id; `SessionStart` with `clear` changes nothing; the route refuses an unknown session with 404.
- [ ] Run them. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(sessions): follow the conversation of a Claude terminal chat`

## Task 2.3: Read the first message

**Files:**
- Create: `packages/backend/src/services/first-message.ts`
- Test: `packages/backend/tests/services/first-message.test.ts`, fixtures in `packages/backend/tests/services/fixtures/first-message/`

**Produces:**

```ts
/** From an SDK transcript: the first user_message with text. */
firstMessageFromTranscript(records: readonly string[]): string | null
/** From the agent's own files. Null when missing, unreadable or without text. Never throws. */
readFirstNativeMessage(type: AgentType, nativeSessionId: string, ctx: { cwd: string; homeDir?: string }): Promise<string | null>
```

Where to look (reuse the home-folder defaults in `native-session-discovery.ts`; seen on this Mac on 2026-12-22 unless noted):

| Agent | Source |
|---|---|
| Claude | `<home>/projects/*/<id>.jsonl`, first line with `type: "user"`, `isSidechain` false; `message.content` is a string or `[{type:"text",text}]` |
| Codex | `<home>/sessions/**/rollout-*-<id>.jsonl`; not inspected: find the real user message, not the injected instructions or environment context |
| Pi | the id is the file path; not inspected |
| Kimi | `<home>/sessions/*/<id>/agents/main/wire.jsonl`, first `type: "turn.prompt"` with `origin.kind: "user"`, `input[].text` |
| OpenCode | `~/.local/share/opencode/opencode.db`, tables `message`/`part`, newer `session_message`; open read-only |
| Antigravity | `conversation_summaries.db` and `conversations/<id>.db`; reuse `queryAntigravitySummaries`' read-only fallback; if the text isn't readable, return null and say so in the handoff |

Skip slash commands and text that is only tags such as `<command-name>`. Read files line by line and stop at the first match: they can be large.

- [ ] Inspect one real conversation per agent. Build fixtures with invented text; never commit the owner's conversations.
- [ ] Write failing tests per agent: found; no user message yet; file missing; a slash command first, then text.
- [ ] Run it. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `feat(names): read a chat's first message`

## Task 2.4: Name the chat

**Files:**
- Create: `packages/backend/src/services/chat-namer.ts`
- Modify: `packages/shared/src/types/builtin-action.ts`, `packages/shared/src/utils/builtin-actions.ts`, `packages/shared/src/types/task.ts`, `packages/backend/src/services/session-lifecycle.ts`, `packages/backend/src/services/sdk/sdk-session-manager.ts`, `packages/backend/src/index.ts`
- Test: `packages/backend/tests/services/chat-namer.test.ts`, `packages/shared/src/utils/builtin-actions.test.ts`

**Produces:**
- Built-in `"builtin:chat-name"`: name "Generate chat name", description "Names a new chat from its first message.", headless, Claude with model `haiku`, variable `message` ("The chat's first message"), prompt: `Generate a concise name (3-7 words) for a chat that starts with this message. Output ONLY the name, nothing else. No quotes, no punctuation at the end. Do not answer the message.\n\nMessage: {{message}}`
- `SessionRef.labelSource?: "default" | "generated" | "fixed"`. At launch: `fixed` when `opts.label` is given, else `default`. A resumed ref keeps its value. `renameSession` sets `fixed`. At start-up, a ref without the field gets `default` when its label equals `getDefaultSessionLabel(type, accountName)`, else `fixed`, so chats open during the update are named too.
- `createChatNamer(deps): { noteMessage(sessionId: string, text: string): void; nameFromHistory(sessionId: string): Promise<void> }`
- `applyGeneratedLabel(sessionId: string, label: string): Promise<boolean>` on the lifecycle: in the session's queue, set the label only if `labelSource` is still `default`, on the open ref or, if it was closed meanwhile, on its history entry (then broadcast `CLOSED_CHATS_CHANGED`).

Behaviour: one run per chat at a time; text is trimmed and cut to 2,000 characters; slash commands and empty text are ignored, so the next message gets its turn. The result is trimmed, unquoted, one line, at most 80 characters. On failure or an empty result, use the first line of the message cut to 60 characters. The project context matches `title-generator.ts`, so account overrides apply.

Triggers: SDK, a new optional `onUserMessage?(sessionId, text)` in `SdkSessionManagerDeps`, called where a `user_message` item is recorded; CLI launch prompt; `reportConversation` with a prompt; CLI status change to `attention` or `retireSession` while the label is `default` and an id is known, through `nameFromHistory`. Closing never waits for the name.

- [ ] Write failing tests:
  - first message names the chat; a second message runs nothing.
  - **renamed while generating:** the typed name stays. **Closed while generating:** the entry gets the name.
  - an explicit label, a flow step: nothing runs.
  - `/model` first, then text: named from the text. Images only: nothing runs.
  - the agent fails: the first line of the message, 60 characters.
  - `"Fix login test."\n` in quotes with a line break comes out clean.
  - an open ref labelled "Claude · Work" without `labelSource` becomes `default`; "My chat" becomes `fixed`.
  - the built-in list has five entries and `{{message}}` is required.
- [ ] Run both files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Check that Settings lists the new built-in without UI changes (it renders the backend's list) and fix it if not.
- [ ] Run `bun test packages/backend packages/shared && bun run typecheck`. Expected: PASS.
- [ ] Commit: `feat(names): name chats from their first message`
