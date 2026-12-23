# Section 5: Verification

Use a sandboxed backend (handoff facts), never the owner's data folder. Keep prompts to one short line: these are real agent calls.

- [x] (Kimi and Pi without answers, see the handoff) **5.1 Real agents.** For each installed agent (`claude`, `codex`, `opencode`, `pi`, `kimi`, `agy`), as a terminal chat and, except Pi, as an SDK chat: send "Remember the word pelican.", check the name, close, restore, ask for the word. Record the results as a table in the handoff.
- [x] **5.2 Hard terminal cases.** A Codex chat whose first message comes a minute after launch. Two Codex chats in one folder, one unused. Claude after `/clear` and a new message. Claude after `/clear` with nothing sent. A chat closed while the agent works.
- [x] **5.3 Can't be continued.** Delete an SDK chat's native conversation file in the sandbox home, then restore: read-only, with the reason. The same with a terminal chat of every installed agent: it stays in history, marked, and never opens as an empty chat. An agent that does open an empty chat needs a real check in `nativeConversationExists`.
- [x] **5.4 Going back a version.** Build the backend from `main` before this work, start it on the sandbox data folder with the same instance, stop it, start the new one: closed SDK chats still restore with their transcripts. Media may be gone after 24 hours; that is accepted.
- [x] **5.5 Crash.** `kill -9` the backend during a close and during a restore of an SDK chat with a long transcript, five times each: every chat is in one place, with its transcript.
- [x] **5.6 Older clients.** The desktop UI and mobile app from `main` against the new backend: no closed chats as tabs, no errors.
- [x] **5.7 Full checks.** `bun run typecheck`, `bun test`, lint. UI component tests one file at a time.
- [x] **5.8 Final review** of the whole branch diff against the spec, as in `chain.md`.
- [x] **5.9 Clean up.** Sandbox folders, captures, builds, scratch conversations; simulators off.
- [x] (Kimi and Pi without answers, see the handoff) **5.10 Hand over.** TSK-29 to `in-review`, handoff written, owner told what to try. Merge, push, version and TestFlight are the owner's.
