# Section 1: Measure before building

Throwaway scripts in a new `/tmp` folder, deleted at the end. Only the numbers and conclusions are kept, in `handoff.md`.

## Task 1.1: Many chats at once

- [ ] **Step 1:** Check free memory first (`memory_pressure -Q`). A Claude chat takes about 270 MB, and the owner's own agents are running: below 40% free, use 8 chats and say so.
- [ ] **Step 2:** Start a sandboxed backend with a scratch git project. Create 15 Claude chats (Haiku) through `POST /api/sessions`, each with one short turn. Shut down through `POST /api/system/shutdown`. Record the time to exit and any chat process left behind.
- [ ] **Step 3:** Start the backend again and resume the 15 with 3, then 5, then 15 at a time (shut down between runs). Record per run: total time, slowest chat, failures, peak memory.
- [ ] **Step 4:** Repeat the shutdown once with all 15 in the middle of a turn.
- [ ] **Step 5:** Decide `RESTART_RESUME_CONCURRENCY`: the largest of the three with no failures and no single resume over 10 s. If shutdown took more than 8 s, note it: Section 3 must then raise the 5 s budget in `prepareForShutdown` and the 10 s timeout in `stopBackendGracefully` for a committed restart.

## Task 1.2: Unused ACP chats

- [ ] **Step 1:** For each installed ACP agent (`opencode`, `kimi`, `antigravity`): create a chat with no prompt, restart the sandbox, resume it, send one prompt. Record whether it works.
- [ ] **Step 2:** For each that fails, record the error text. Task 2.3 fixes those.
- [ ] **Step 3:** Update `handoff.md`, delete the scratch folder and its `~/.claude/projects/` entries, commit `docs: measure restart and resume (TSK-23)`.
