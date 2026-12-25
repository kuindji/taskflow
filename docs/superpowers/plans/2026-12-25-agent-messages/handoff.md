# Handoff: messages between agents (TSK-88)

**Next step:** none, all five sections are done and the chain has ended. TSK-88 is In review. The owner's own test needs a new app build and a phone build. Nothing is pushed, neither here nor in `~/.dotfiles`.

| Section | Status | Commits | Neon |
|---|---|---|---|
| 1. Sender and delivery | done | 167eb351, fc46e217 | round 1: one blocking finding, fixed; round 2: Clear |
| 2. Tools and CLI | done | 9bda9500, ab34805b, ce16f291, 3f2ff9fe, 572705fb, 616a5bf6 | round 1: Clear with non-blocking follow-ups; two of three fixed in 616a5bf6 (not reviewed again) |
| 3. Desktop | done | 7a3dfa4e, 489fd3f3 | round 1: Clear with two non-blocking follow-ups, both fixed in 489fd3f3 (not reviewed again) |
| 4. Phone | done | 63a4d73d, 6e405c7e | round 1: one blocking finding (touch area over the row above); it didn't happen in the simulator, but the area was too small there, fixed in 6e405c7e; round 2: approved |
| 5. Skill and the real check | done | 8605337 in `~/.dotfiles`, 3b9a6a5d | final review of all commits: Clear with one non-blocking follow-up, fixed in 3b9a6a5d (not reviewed again) |

**Base of section 5:** 6e405c7e

## Facts

- The plan was reviewed by Neon in two rounds; the second was clear.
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
- Section 4: seen on iPhone 17 and iPad Pro 13" simulators (iOS 27) with real Claude chats in a sandbox: sent and queued, dark and light on the iPhone, light on the iPad, a sender in another task, a sender that closes while its name is on screen. Not seen: a physical device. The phone app on TestFlight doesn't have sections 1 to 4.
- Unlike the desktop, the phone's name follows the chat lists, so it changes by itself when the chat closes or opens.
- A chat of a subtask has a button on the phone, but the sidebar has no place for it: the tap says "Nothing to open".
- `ubuntu-desktop` runs the phone's typecheck, lint and tests too. `push.test.ts`, `ChatFeed.test.tsx` and `HtmlRender.test.tsx` fail there also without this work, and pass on the Mac.
- No simulator had the dev app any more. A Debug build takes about 10 minutes from the `ios/` folder with its own `-derivedDataPath`, `CODE_SIGN_IDENTITY=-` and `CODE_SIGNING_ALLOWED=YES` (without signing the keychain fails); then set `NSAllowsLocalNetworking` to true in its Info.plist, sign again with `codesign -f -s -`, and open `exp+taskflow-mobile://expo-development-client/?url=…`.

## The real check (section 5)

Sandbox backend and desktop UI at 78f37825, real chats, the "TF iPhone" simulator instead of the iPad.

- **Claude and Codex:** they settled it, but not without the user. The first prompt told Claude to keep the simulator open, so it refused, asked the user, and told Codex so; Codex waited. After the user took that back, Claude closed its session and wrote to Codex, which woke up and took the screenshot. Codex was held up once more by the test itself: the simulator's tab was open in the owner's Taskflow. Codex took its screenshot with `simctl`, not `agent-device`, and never saw the "in use" error: it found Claude in `session list`.
- **Claude and Antigravity, without the user:** Antigravity got "in use by session <chat ID>" and messaged that chat. Claude finished its screenshot, closed its session and answered; Antigravity took its screenshot and closed its session.
- **Outcomes seen:** queued for Antigravity in the middle of a turn, and it arrived afterwards; closed; stopped, and "Send now" sent it; a terminal agent can send but not receive; one's own chat is refused.
- **Restart** with a message waiting in a stopped chat: still there with its sender, still paused; "Send now" sent it.
- **No `[Taskflow:` line** in the chats of Claude, Codex, Antigravity and OpenCode, in the UI, the saved chats, or after the restart (OpenCode without a restart). Not checked: Kimi, which isn't signed in on this Mac.
- **Tests at 78f37825:** typecheck and lint are clean. On `ubuntu-desktop` 4465 backend tests pass and one fails, "shows a spinner once" in `update-runner.test.ts`: it also fails there without this work, and passes on the Mac. All `ui`, `session-ui` and `shared` files pass; so do the phone's, three of them only on the Mac.
- An agent takes the user's instruction over another agent's request. "Keep the device open" therefore means that nobody else gets it.
- **Not from this work:** the backend froze twice for about a minute while the Mac was overloaded, the owner's Taskflow at the same time as the sandbox the first time. In a stack sample of the sandbox's first freeze, the main thread waits in `sysctl`. Probably `readLaunch` in `darwin-process-table.ts` (the scan for running servers), which asks for the arguments of every process on the main thread; the kernel can make that call wait for a process that is stuck.

## Deviations

- Section 1: trimming a long transcript (`TaskStore.compactSdkLogBuffer`) rebuilds a message from known fields, so it now keeps `sender` too. The plan didn't list `task-store.ts`.
- Section 1: the check for a closing chat also covers `SdkSteerUnsupportedError`, not only `SdkDefinitivePreDeliveryError` (Neon's finding).
- Section 2: chats that a restart has yet to resume are listed too, as `starting`. Otherwise an agent could take a missing chat for a closed one.
- Section 2: the paragraph for agents is its own constant next to `PROMPT_BASE`, because `PROMPT_BASE` is how older Kimi conversations are recognized. It says "a running server": a test forbids "dev server" in the prompt.
- Section 2: `drainNextQueuedPrompt` still throws a plain `Error` for unconfirmed delivery (Neon's follow-up). No agent's message takes that path.
- Section 3: `chatOpener` goes through the session media context (`MediaHostCallbacks`), as the other host callbacks do, so `media-context.ts` and `MediaContext.tsx` changed too. The name may be as wide as a bubble can get (85%), not as the bubble under it: a short "ok" would otherwise hide the name.
- Section 3: `sessionOwner` counts a tab that is being closed as not open.
- Section 4: `navigationRef` moved from `App.tsx` to `navigation/navigation-ref.ts`, so a chat can call `openAlert`. The name's touch area is 44 pt inside the message's own row and covers the edge of its bubble; touches outside a row don't reach it.
- Section 5: one extra run with Claude and Antigravity, because the prompt of the Codex run got in the way and the plan allows only one Codex run.
