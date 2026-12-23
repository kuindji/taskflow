# Handoff

## Status

- Spec and plan approved by the owner on 2026-12-23. Claude implements, Neon reviews, chained sessions ([chain.md](chain.md)).
- Codex review round 1: 13 findings, 12 taken in. Round 2: 10 findings. Round 3: 5 findings, 4 taken in. Round 4: 6 small ones, all taken in and not reviewed again. See "Decided in review".
- Section 1 done on 2026-12-23: `c9a6f2be` (types and helpers), `942448ee` (private files), `cdf29438` (file views and search), `2b36940a` (review fixes). Neon: round 1 had 5 problems worth fixing, round 2 was clean.
- Section 2 done on 2026-12-23: `f3d7d89a` (requests in the chat), `f00ff54d` (trimmed transcripts keep open ones), `802a963a` (late answers), `095fb675` and `d75a8378` (review fixes). Neon: rounds 1 and 2 had 3 problems, all about a chat that closes while an answer is on its way; round 3 was clean.
- Section 3 done on 2026-12-23: `8ef0409e` (service), `069ffc0f` (long calls over MCP), `3526c882` (`request_secret`), `ccc30138` (all agents), `4e7e74c7` and `274136d7` (review fixes). Neon: round 1 had 2 problems (one already found and fixed here), round 2 had 1, round 3 was clean.
- Section 4 done on 2026-12-23: `45597f91` (store), `bd528643` (card), `b7593bc2` (rows). Neon: round 1 was clean.

- Section 5 done on 2026-12-23: `dac4fa70` (card, rows, typed text), `1dc91e9a` (focused field above the keyboard), `5f593052` (heading of an unconfirmed answer), `9b31128d`, `46b9a4c8` and `c0d7af6b` (typed keys of chats that aren't shown). Neon: round 1 had 1 problem, round 2 had 2, round 3 was clean.

- Section 6 done on 2026-12-23: `6ed4e2b8` (Codex learns about the tool). Neon read the whole branch: round 1 was clean. Last reviewed commit: `6ed4e2b8`.

**Next step:** none. Merged to `main` on 2026-12-23 at the owner's word.

Update this file at the end of each section: what is done, commit hashes, anything that differs from the plan.

## From Section 1

- `readSecretValues(details, values)` takes the `values` of a `save` reply, not the reply. Its errors name the field and never the value; an unknown key isn't named either.
- `SECRET_FILE_GUIDE` is the sentence about using a file that the tool's description shares with the late message. `secretRequestInputs` puts "(optional)" into the label and has the default placeholder.
- `budgetItemFields` passes both new item kinds through uncut; `parseSecretRequestDetails` bounds the details. `cloneItem` copies them shallowly.
- `exist([])` of `createSecretFiles` is true. The folder's `.gitignore` also keeps the keys out of Taskflow's git views; a test with real git shows it.
- Beyond the plan: a folder above the keys can't be renamed or deleted through file views, because the keys would become readable. Search checks and searches the same path when it contains `..`.
- rg cuts its working directory off a path before it matches a pattern, even in the middle of a name (`/a/b` in `/a/b-c`). That is why `toRgFolderExcludes` gives two patterns.
- Not taken in from the review: directories made through a symlink several missing levels deep, and a file named `SECRETS` created before the folder exists. No key is exposed.
- Not tested on Windows: the search patterns there (drive letters in any case).

## From Section 2

- `SdkSessionManagerDeps.secretRequests` (`isWaiting`, `stopRequested`, `messageSent`, `closing`, `filesExist`) is optional; `src/index.ts` passes the service's `hooks`.
- `openSecretRequest` and `changeSecretRequest` reject for a chat that is closing or not live. If that hits the write in `handedOver`, the file still says `sending`, and the next resume makes it `unconfirmed`.
- `messageSent` fires for every message that `sendPrompt` takes during a turn, queued or steered.
- A request opened in a chat without any turn has `turnId: ""`.
- `openSecretRequests` is also in the snapshots of closed chats that are only read.
- Different from the plan: a failed write of `queued → unconfirmed` applies in memory too and is tried once more, otherwise a turn could start after a Stop. A failed write of `sending` makes the card `unconfirmed` instead of trying again without end.
- Added for restarts: `registerLiveSession({ continues })` holds an answer back until the continue message is out; `stopWaitingToContinue` lets it go when the hand-over fails.
- Writing `sending`, the last check and the driver call are one step of the chat's queue, so a chat that closes can't get in between. Keep it that way.
- Tests: `sdk-secret-requests.test.ts` has helpers for cards, held writes and restarts; `QueueFakeHandle` moved to `__tests__/queue-fake-handle.ts`.
- `bun fmt` on a folder also rewrites JSON fixtures: name the files.

## From Section 3

- A client answers with `MSG.SDK_SESSION_ANSWER_SECRET` and gets `{ success: true }` once the answer is written. Refusals: `This request was already answered.` and `This request was closed.` (also for an unknown request and for a chat that isn't running). A failed save says `The answer couldn't be saved (<code>).` No error has a value in it.
- The tool returns `file` for a single value and `files` by name with `fields`, plus `status` and `message`.
- An answer from a phone ties the chat to that phone, like any other message from it (`changeSecretRequest` binds now).
- `SdkSessionManager.stopState` counts stops from the click. `stopRequested` comes later, because a stop first saves the queue's hold; an answer in that gap is refused. `agentTypeOf` is new, too.
- `registerMcpRoutes` takes `keepAliveMs` for tests. `handleMcpPost` became `createMcpHandler(tools)`, because it keeps the running calls for `notifications/cancelled`.
- `TASKFLOW_TOOL_NAMES` and `isOwnToolName` (`utils/taskflow-tools.ts`) are the one rule for Taskflow's own tools. `MCP_CALL_LIMIT_MS` is the limit all agents get.
- Different from the plan: when the bridge's stdin ends, it waits for plain replies, but lets go of a waiting card after 500 ms. The agent is gone then, and an answer would go to nobody. In 6.x, keep the bridge's stdin open.
- A call cancelled by a notification still gets a reply on its stream; the hand-over counts as `dropped`.
- Checked: one stream held for 330 s directly and one through the bridge, at the same time, both answered. That was with a test tool on the real server, not with a real agent. The real `index.ts` in a sandbox: starts, routes an answer to the service, deletes old files, exits cleanly.
- `createSdkSessionHarness` takes `secretRequests`; `secret-tool.test.ts` shows the whole path with a real server and socket.

## From Section 4

- For the phone, in `session-ui/src/requests/secret-requests.ts` (no DOM in it): `typedSecret`, `secretSaveReply` (null while Save must stay off), `secretRequestOutcome(item, readOnly)` (null: no row) and `secretAnswerRow(item)`. Export from `core.ts` what the phone uses; nothing is exported yet. A row is `<label> · <outcome>`.
- The card's fixed texts ("Agent access for 24h", its note, "This may not have reached the agent.") are in `SdkSecretRequestCard.tsx`. Move them next to the helpers when the phone needs them.
- `SdkSessionState.openSecretRequests` is required, so test fixtures that build a session need it. It is there for read-only chats, too; the view hides the cards.
- Cards are keyed by id and status. A pending card whose answer turns out unconfirmed starts fresh, so the typed key and an old error are gone.
- Different from the plan: in a read-only transcript `sending` reads like `unconfirmed` (`may not have reached the agent`), because nobody is on the way any more. In a live chat an unconfirmed answer has only its card, no row.
- An error is shown above the buttons. Below them it was out of view in a narrow pane.
- `secret_request` items are skipped when deciding which agent texts are intermediate; `secret_answer` counts as the owner's message.
- Typed text on desktop lives in the card and is lost when the chat's view goes away. The phone keeps it outside the row (5.1).
- Seen in a browser with a real Claude chat (Haiku) in a sandbox: single and three-field card, reveal with caret and selection kept, Enter saves, refusal, rows, dark and light, 380 px. Both answers reached the agent within the wait. The typed values were only in `secrets/`. Unconfirmed cards and the queued row were put into the store by hand.
- The sandbox: `bun src/index.ts` with `TASKFLOW_DEV=1`, `TASKFLOW_CONFIG_DIR`, `TASKFLOW_PORT_FILE`, `TASKFLOW_UI_ORIGINS`, and the session's own `TASKFLOW_*` variables unset. Chrome with `--headless=new`, its own profile and a debugging port doesn't come to the front.
- `grep` in this shell honours `.gitignore`, so it skips `secrets/`. Use `/usr/bin/grep` for leak checks.
- Known failing before this section, too: `SdkSessionPane.drafts.test.tsx > an image the message can't take is refused and not kept`.

## From Section 5

- What is typed on the phone lives in the session's UI state (`lib/session-ui-state.ts`, `secrets`, by `secretCardKey`: id and status). It goes when the request is settled (`ChatFeed` prunes), the chat closes or the machine is switched. An answer that fails after that brings nothing back.
- `session/secret-sweeper.ts` does the same for a request that ends while its chat isn't shown or the phone is offline. It looks 10 s after `SDK_PENDING_REQUESTS_CHANGED`, a finished load or a change of the lists. It waits because the machine also reports `count: 0` when a chat only stops (up to 5 s before the connection ends when the whole machine stops), and there the card comes back with Resume: text of an interrupted or resuming chat stays. A new `SDK_PENDING_REQUESTS_CHANGED` starts the wait anew, a list change doesn't. For a removed task or project the phone gets neither the count nor `SESSION_EXITED`, only the changed lists. Covered by tests, not tried in a running app.
- When this branch meets `main`: `findSessionContext` takes `{ projects, tasks, masterSessions }` there, so `secret-sweeper.ts` must pass `masterSessions`, or text typed in a master chat is dropped after 10 s; its subscription must then also watch `masterSessions`.
- A mobile test that loads a store must import `lib/test-react`, or component tests that run after it render nothing (all files share one process and one React).
- While an answer is on its way the fields show nothing, but the text stays in that state, so a failure gives it back even if the row was away.
- The texts both cards use are in `session-ui/src/requests/secret-requests.ts` and exported from `core.ts`. `secretCardKey` is the desktop's React key now, too.
- `Field` got `hideLabel`, `accessory` and `ref`. `requestToFocus` takes the ids of everything open.
- Focusing a field scrolls it to the top of the feed once the keyboard is there: a card with more than about four fields is taller than the room above the keyboard.
- Not on desktop: the kicker "Needs a key" ("Your answer" on an unconfirmed one), like the phone's other cards. "Agent access for 24h" opens the note on a tap.
- Seen on an iPhone 17 and an iPad Pro 13" simulator (iOS 27) with a real Claude chat (Haiku) in a sandbox: one, three and eight fields, two cards at once, keyboard, reveal, Return, failed save, late save, Decline, rows, transcript rows, dark and light, link, leaving the chat and coming back. Text typed before a hard stop of the backend was still there after Resume. The unconfirmed card came from editing the sandbox's transcript to `sending` before a start; Send again reached the agent. The values were only in `secrets/`, not in the app's data folder.
- Not checked: a physical device, and iOS's own offer to save a password.
- Known failing in `packages/mobile` before this section, too: `ChatFeed html-render sizing > keeps expanded full-screen modal open…` and `HtmlRenderRow and HtmlRenderScreen > shows title and expand button…`. The rest passes (811).
- After a decline the agent refuses to ask for the same thing again until the owner says so. That is what the tool tells it.
- Simulator without a build: copy `Taskflow.app` out of another simulator that has `com.bearingkind.taskflow.dev` (`simctl get_app_container`) into a new one. Start Metro without `CI=1`, or nothing reloads. A fixed `TASKFLOW_DEV_PORT` keeps the pairing across backend restarts. The pairing link didn't fill the form; type address and code.

## From Section 6

- Codex 0.179.0 asked for the password in the chat: it keeps MCP tools behind a search and lists a server only by its `instructions`, cut after about 250 characters. Ours had none. Now they name `request_secret`; 3 of 3 runs opened the card, before that 0 of 1.
- Claude (Haiku), Codex (Sol, low effort), OpenCode (DeepSeek free model) and Antigravity (Neon): asked without a permission prompt, answered at once and after the full wait, all said 20. The wait ended after 5 minutes, for Antigravity after 2:45. All ran with permission prompts on. Kimi isn't signed in and stays untested. OpenCode's stored Anthropic login doesn't work (`Authentication required`), so use another model there.
- With Claude: a held queue stays held when a late answer comes; an answer during a long turn comes right after it.
- Hard kill with a waiting card, a call still waiting and a queued answer: after Resume both cards were there and every answer arrived once. A planned restart doesn't wait for a waiting card, but does for a call that still waits; after it the chat came back by itself with its card.
- Leak check over the sandbox's folders, backend output and all four agents' transcripts: the value was only in `secrets/`. Files aged by 25 hours were gone after a restart. They go at the end of the start, some seconds after the port is open.
- The UI and phone feed of `main` (`b632f8be`) with the new backend: no error, no card, no value, no path in a message. The chat is marked as needing the owner, and the call shows as a running step. The new UI and phone feed with the backend of `main`: rows equal to `main`'s own.
- Merged with `main` (`b632f8be`): `secret-sweeper.ts` knows the master workspace, a waiting card reports since when it waits, and the desktop card has the thin border of the new question card. New: in a chat that runs in the background (a schedule) `request_secret` fails at once, because nobody would see the card.
- Tests: only known failures, plus tests that failed under load and passed alone (`stopProbeTree`, two of `WikiIndexService`, `discovery over the loopback multicast group`). `run-backend-tests.sh` isn't executable: start it with `bash`.

## Facts

- Measured on 2026-12-23 with a tool call held for 330 s: Claude 2.1.357 and Codex 0.179.0 wait with a raised limit, with plain JSON and with keep-alive. OpenCode 2.0.29 through our bridge: plain JSON dies at 303 s with `The operation timed out` (most likely Bun's own fetch limit), keep-alive works. Antigravity 1.6.3 ends every call at 180 s, keep-alive or not. Kimi 2.10.2 isn't signed in on this Mac and wasn't tested; its limit comes from `KIMI_MCP_TOOL_TIMEOUT_MS`.
- An entry in `pendingRequests` blocks sending, steering and the queue. That is why key requests stay out of it.
- Desktop (`SdkTimeline`) and phone (`feed-rows.ts`) skip item kinds they don't know.
- Default config folder and default data folder are the same (`~/.config/taskflow`). Moving the data folder copies only the fixed list in `data-dir-migrator.ts`, so `secrets/` stays. Media links refuse both folders.
- `markClosing` is only used when a chat is closed. A shutdown goes through `stopSession` without it.
- t3code's source at `38ca159` is in `/private/tmp/tsk67-t3code/repo` (sparse). If it is gone: `git clone --depth 1 --filter=blob:none --sparse https://github.com/pingdotgg/t3code.git`.
- oxlint ignores `.worktrees/`: lint with a copy of the config outside the ignore, or the run checks nothing. `sed '/\.worktrees/d' .oxlintrc.json > .oxlintrc.tsk67.json; bunx oxlint -c .oxlintrc.tsk67.json <files>; rm .oxlintrc.tsk67.json` works.
- Run tests from the repo root. React component tests: one file at a time, `mock.module` leaks between files.
- Failing before this work, both miss an `await` in the test: `startFlow > pauses and marks the action failed…` and `GitService > throws when the path is not a git repository`. With other sessions building, process, file-watcher and CLI tests time out; rerun those files alone before looking for a cause.
- Known failing on main: one test each in `HtmlRender.test.tsx` and `ChatFeed.test.tsx` of `packages/mobile`. `packages/ui/src/stores` as one run fails `atomic rekey preserves an active simulator tab…`; it passes alone.
- Sandboxed desktop UI: `VITE_BACKEND_TOKEN` (line 2 of the port file) and `TASKFLOW_UI_ORIGINS=http://localhost:<port>` on the backend. Phone: Debug build, `expo start --dev-client --port N`, `packages/mobile/scripts/dev-seed.ts` and `dev-pair.ts`, then `simctl openurl` with `com.bearingkind.taskflow.dev://expo-development-client/?url=…`.
- Bun 1.5.0: a dropped streaming request fires `req.signal` and the stream's `cancel`, and a later `enqueue` throws. A client that goes in the same tick as the reply isn't noticed.
- A Codex steer is kept to itself by Codex until the turn ends and is lost in a Stop. That is so for the owner's own messages today.

## Decided in review

- Answers don't use `queuedPrompts`. The queue is held after Stop and after every resume, old clients show its text, and its record is separate from the card's.
- An answer with an unclear fate is never resent by itself. The card comes back with "Send again".
- Late answers are never steered into a running turn, they start the next one. That removed most of the races round 2 found.
- Accepted: if an agent dies in the instant between our reply and reading it, the card says `Saved`. No agent reports that it has read a tool result. The agent will ask again when it needs the key.
- Not taken in: a fixed order of the continue message and a late answer when the owner starts a turn in the gap after an automatic resume. Both arrive, only their order may swap.
- Not taken in: an attempt id carried through every driver, because drivers repeat a message with the same id and text; hiding the folder's name in file trees.
- Not taken in: settling the cards of a chat that wasn't live when it was closed. Its history says `Not answered`, which is true, and a restore settles them.
