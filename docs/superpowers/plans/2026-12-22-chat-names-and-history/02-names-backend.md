# Section 2: Names

Know each chat's conversation and first message, then name it once.

## Task 2.1: Find late conversations

Today `discoverNativeSessionId` runs once, for 15 seconds after launch (`native-session-discovery.ts:303`). Codex, OpenCode, Kimi and Antigravity chats whose first message comes later never get an id.

**Files:**
- Modify: `packages/backend/src/services/native-session-discovery.ts`, `packages/backend/src/services/session-lifecycle.ts`
- Test: `packages/backend/tests/services/native-session-discovery.test.ts`, `packages/backend/tests/services/session-late-discovery.test.ts` (new)

**Produces:**

```ts
/** One look, no waiting. Null when there is none or more than one new conversation in this folder. */
findNativeSessionId(q: { type: AgentType; cwd: string; homeDir?: string; startedAt: number; exclude: ReadonlySet<string> }): Promise<string | null>
```

Add it to the injectable `nativeSessionDiscovery` deps as `find`. `exclude` is the launch baseline plus every `nativeSessionId` held by an open ref or a closed entry.

`cliLaunches` (1.4) also keeps `{ baseline, startedAt, homeDir, cwd, endedAt? }` for a launch without an id. A look is due once something was sent: Enter, or a launch prompt. It runs when the status next changes to `attention`, so the agent has written its own conversation by then, and once more in `retireQueued`. The 15-second search at launch stays only for launches with a prompt, and follows the same rules; without one, release the launch lock right away.

**A single new conversation isn't proof.** Another chat may have written it while this chat's isn't on disk yet. So a look claims nothing while there is a *rival*: another launch of the same agent, home folder and cwd that overlaps this one in time, has no id, and has sent something. A chat of another Taskflow instance counts too: an open ref in a task or project with another `instance`, the same agent, home folder and cwd, and no id, whether or not it sent anything (its `messaged` arrives late). Keep the record of an ended launch until no launch it overlapped is left. If both chats sent something before either was identified, both stay without an id: they can't be restored, which is better than a wrong conversation.

`claimNativeIdQueued(sessionId, token, id)` stores the id and expects the caller to hold the session's queue. The launch search and the `attention` look enter the queue to call it; `retireQueued` already holds it and calls it directly, because queueing there would wait for itself. It stores nothing before checking again that the launch token is current, that no rival appeared, and that no open ref, of any instance, or entry holds the id. Finding none keeps the look due.

A look also needs the launch lock, which works across instances: try to take it without waiting (`tryAcquireNativeSessionLaunchLock`), hold it until the id is stored, and if it is taken, claim nothing and stay due. A launch with a prompt holds it from before the agent starts until its own search ends, so its conversation can't be claimed before its ref is visible.

Not covered, and accepted: another instance's chat that is in its master workspace or was closed before it got an id, and the same agent started by hand in the same folder, outside Taskflow's chats, at the same moment.

- [ ] Check per agent whether it writes its conversation at launch or at the first message. For one that writes at launch, a rival counts even if it sent nothing. Note the result in the handoff.
- [ ] Write failing tests:
  - a conversation created 60 seconds after launch is found after Enter and `attention`.
  - no look before Enter; a launch prompt counts as Enter.
  - **two Codex chats in one folder, both sent, one file visible:** neither takes it, during the launch search, on `attention` and on close.
  - a chat without an id in another instance, same folder: no claim. The launch lock is taken: no claim, and the next look works.
  - the chat was closed and restored while a look was running: the late result is dropped.
  - **two Codex chats in one folder, only B used:** B gets the id, A never does, also when A's status changes.
  - two unclaimed candidates: null, and the chat stays without an id.
  - an id held by a closed entry is not taken.
  - closing right after the first message still finds the id before the entry is stored, with the real `KeyedQueue`, and the close finishes.
- [ ] Run both files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Commit: `fix(sessions): find a terminal chat's conversation after its first message`

## Task 2.2: Claude reports its conversation

**Files:**
- Modify: `packages/backend/src/services/internal-agent-skill.ts` (Claude branch of `buildAgentLaunchSpec`), `packages/backend/src/api/routes/session-routes.ts`, `packages/backend/src/services/taskflow-cli.sh`, `packages/backend/src/services/taskflow-cli-bin.ts`, `packages/backend/src/services/session-lifecycle.ts`
- Test: `packages/backend/tests/services/internal-agent-skill.test.ts`, `packages/backend/tests/services/taskflow-cli.test.ts`, `packages/backend/tests/services/taskflow-cli-bin-session.test.ts`, `packages/backend/tests/api` (session routes)

**Produces:**
- `POST /api/sessions/:sessionId/conversation`, body = the hook's stdin JSON. Reads `hook_event_name`, `session_id`, `source`, `prompt`. Answers 204.
- `taskflow-cli session report-conversation`: posts stdin to it for `$TASKFLOW_SESSION_ID`. Prints nothing and exits 0 always, with a 2-second limit: a hook's stdout goes into Claude's context, and a failure must not disturb the chat.
- `reportConversation(sessionId, { launchId, nativeSessionId, prompt? })` on the lifecycle.
- `TASKFLOW_LAUNCH_ID` in a CLI session's environment: a random id per launch, kept in `cliLaunches` and sent along by the command as the `X-Taskflow-Launch` header.

Launch Claude CLI sessions with `--settings` holding `hooks.UserPromptSubmit` and `hooks.SessionStart`, each one command hook running `taskflow-cli session report-conversation`. Neither is `async`: Claude then waits for each report, so they arrive in the order things happened. A backend that is down refuses at once and costs nothing. Both CLI implementations must have the command (the shell script is what runs on macOS and Linux). Don't add it to the agent-facing command docs.

Rules: take the id from every `UserPromptSubmit`. From `SessionStart` take it only when `source` is `resume`: after `/clear` the new conversation is empty and can't be resumed. Patch the ref only when the id changed. Pass `prompt` to the namer (2.4). Local credentials only: SDK agent tokens and mobile are refused.

Handle a report in the session's queue. Its launch id must be the chat's latest launch. If the chat was closed meanwhile and not restored, update its history entry instead; after a restore the old launch id no longer matches, and the report is dropped.

- [ ] First check by hand, with the installed `claude`, in a scratch folder: hooks from `--settings` run in addition to the user's own hooks in `~/.claude/settings.json`; `UserPromptSubmit` sends `prompt` and `session_id`; the id changes after `/clear`; `SessionStart` with `source: "resume"` names the resumed conversation. Write what you saw in the handoff. If `--settings` replaces the user's hooks, stop: that is a gate.
- [ ] Write failing tests: launch arguments; both CLIs post stdin unchanged, print nothing and exit 0 when the backend is down; the route stores a changed id; `SessionStart` with `clear` changes nothing; the route refuses an unknown session with 404 and an SDK agent token with 403; a report that arrives after the close updates the entry; one from the launch before a restore changes nothing.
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

Where to look (share the lookup with `nativeConversationExists` from 1.5, and reuse the home-folder defaults in `native-session-discovery.ts`; seen on this Mac on 2026-12-22 unless noted):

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
- `SessionRef.labelSource?: "default" | "generated" | "fixed"`. At launch: `fixed` when `opts.label` is given, else `default`. A resumed ref keeps its value. `renameSession` sets `fixed`. **A ref without the field counts as `fixed`:** a typed name can look like a default one, so chats from before this ships keep the name they have.
- Publishing or rolling back a resume takes `label` and `labelSource` from the ref as it is now, not from the reservation, for SDK and CLI. Otherwise a rename during start-up is lost.
- `createChatNamer(deps): { noteMessage(sessionId: string, text: string): void; nameFromHistory(sessionId: string): Promise<void> }`
- `applyGeneratedLabel(sessionId: string, label: string): Promise<boolean>` on the lifecycle: in the session's queue, set the label only if `labelSource` is still `default`, on the open ref or, if it was closed meanwhile, on its history entry (then broadcast `CLOSED_CHATS_CHANGED`).

Behaviour: one run per chat at a time; text is trimmed and cut to 2,000 characters; slash commands and empty text are ignored, so the next message gets its turn. The result is trimmed, unquoted, one line, at most 80 characters. On failure or an empty result, use the first line of the message cut to 60 characters. The project context matches `title-generator.ts`, so account overrides apply.

Triggers: SDK, a new optional `onUserMessage?(sessionId, text)` in `SdkSessionManagerDeps`, called where a `user_message` item is recorded; CLI launch prompt; `reportConversation` with a prompt; CLI status change to `attention` or `retireQueued` while the label is `default` and an id is known, through `nameFromHistory`. Closing never waits for the name.

- [ ] Write failing tests:
  - first message names the chat; a second message runs nothing.
  - **renamed while generating:** the typed name stays. **Closed while generating:** the entry gets the name.
  - an explicit label, a flow step: nothing runs.
  - `/model` first, then text: named from the text. Images only: nothing runs.
  - the agent fails: the first line of the message, 60 characters.
  - `"Fix login test."\n` in quotes with a line break comes out clean.
  - a ref labelled "Claude" without `labelSource` is never named.
  - **renamed during a resume:** the new name survives a successful start and a failed one, SDK and CLI.
  - the built-in list has five entries and `{{message}}` is required.
- [ ] Run both files. Expected: FAIL. Implement. Expected: PASS.
- [ ] Check that Settings lists the new built-in without UI changes (it renders the backend's list) and fix it if not.
- [ ] Run `bun test packages/backend packages/shared && bun run typecheck`. Expected: PASS.
- [ ] Commit: `feat(names): name chats from their first message`
