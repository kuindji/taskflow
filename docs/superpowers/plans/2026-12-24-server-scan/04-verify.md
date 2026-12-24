# Section 4: Check on real agents

Use a sandboxed dev backend (fake `HOME`, own `TASKFLOW_DEV_PORT`), so the owner's sessions aren't touched. Drive the UI through its debug port, and never bring an app to the front. Real chats cost usage: one short prompt per check.

- [ ] **Step 1: Full test run.** From the root, `bun run typecheck`, `bun run lint`, and the test suites of backend, shared and ui in parallel (UI component tests one file at a time). Expected: PASS.
- [ ] **Step 2: Claude chat.** Ask it to run `python3 -m http.server 18080` in the background and end its turn. Within 30 seconds: one row, the chat no longer says "Waiting", and the restart dialog doesn't wait for it.
- [ ] **Step 3: Work is still work.** Ask for `sh -c 'python3 -m http.server 18081 & sleep 90; kill $!'` in the background. The chat says "Waiting" until it ends.
  Then a real test runner: a two-minute `bun test` in a scratch folder whose test starts `node server.js` as a child. The chat says "Waiting" throughout, and Stop on that server leaves the test running.
- [ ] **Step 4: Left over.** Ask for a server started with `nohup … &`, close the chat. The row stays, and Stop ends the process (`lsof -i :<port>` is empty).
- [ ] **Step 5: Codex, OpenCode, Kimi and Antigravity.** One server each, in an SDK chat; skip one that isn't signed in, and report it. Expected: a row for the server, none for the agent. This checks two facts the design couldn't: that the marker reaches Codex's shell commands, and that these agents give a command its own process group.
  - Marker missing in Codex: add `shell_environment_policy.set.TASKFLOW_SESSION_ID` (and the task and project IDs) next to the existing `TASKFLOW_API_TOKEN` override in `codex-driver.ts`, with a test.
  - Commands share the agent's group: stop and report to the owner. The rule in the spec needs a decision.
- [ ] **Step 6: CLI (terminal) session.** The same with Claude in a terminal session. Expected: a row for the server, none for the agent.
- [ ] **Step 7: Cost.** Time 20 scans on this machine. Expected: median under 300 ms, and the backend's event loop is never blocked for more than 50 ms.
- [ ] **Step 8: Clean up.** Stop everything these checks started. Remove `~/.config/taskflow/dev-servers-*.json` and `taskflow-cli-devserver-commands.md` from the skill folder only after the owner runs the new version: the old one still writes them.
- [ ] **Step 9:** Report to the owner what was checked and what wasn't. Don't push.
