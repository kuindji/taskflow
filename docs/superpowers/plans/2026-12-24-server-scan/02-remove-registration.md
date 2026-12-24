# Section 2: Removing registration

After this section nothing can add a server, so the popover stays empty until Section 3. Don't release in between.

### Task 5: CLI, docs and prompt

**Files:**
- Modify: `backend/src/services/internal-agent-skill.ts` (import, `COMMAND_FILES` entry, last paragraph of `PROMPT_BASE`)
- Modify: `backend/src/services/taskflow-cli-skill.md` ("All dev server commands" and its path line)
- Modify: `backend/src/services/taskflow-cli.sh` (`devserver)` case; the comment near line 126 that names an invalid dev server)
- Modify: `backend/src/services/taskflow-cli-bin.ts` (`handleDevserver` and its case)
- Delete: `backend/src/services/taskflow-cli-devserver-commands.md`
- Test: `backend/tests/services/internal-agent-skill.test.ts`, `taskflow-cli.test.ts`, `taskflow-cli-bin-session.test.ts`

- [ ] **Step 1: Change the tests first.**
  - `internal-agent-skill.test.ts`: replace the three dev server tests with one that builds the prompt and the CLI help and expects neither to match `/devserver|dev server/i`.
  - Delete both `devserver` describe blocks.
  - Two authentication tests use `devserver list --all` only as a sample request (`"api_request calls carry the token too"`, `"api() sends Authorization: Bearer <TASKFLOW_API_TOKEN>"`). Keep both tests and use another command that goes through the same function: `api_request` in the shell script, `api()` in the binary.
  - `"PROMPT_BASE contains the exact browser nudge"` compares positions with `prompt.indexOf("When you start a dev server")`, which becomes -1 and always passes. Compare with `"Schedule is a recurring cli process"` instead.
  - `startDevServerApi` is a general fake API that many other tests use. Rename it `startFakeApi`, and `RecordedDevServerRequest` `RecordedRequest`.
- [ ] **Step 2:** Run the three files in parallel. Expected: the new test FAILS, the rest pass.
- [ ] **Step 3:** Remove the code. Delete helpers that nothing uses any more.
- [ ] **Step 4:** Run the three files again and `sh -n backend/src/services/taskflow-cli.sh`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(servers): agents no longer register dev servers`.

### Task 6: HTTP routes

**Files:**
- Delete: `backend/src/api/routes/dev-server-routes.ts`, `backend/tests/api/dev-server-routes.test.ts`
- Modify: `backend/src/api/routes.ts`, `backend/src/index.ts` (the `devServerService` passed to the routes)
- Test: `backend/tests/api/routes.test.ts`, `backend/src/ws/auth.mobile.test.ts`, `backend/src/services/sdk/__tests__/sdk-session-manager.test.ts`, `backend/src/handlers/__tests__/session-sdk.test.ts` (lines 897 and 1843), `backend/src/ws/server.test.ts` (line 448: use a route that still exists)

- [ ] **Step 1: Keep what the tests in `sdk-session-manager.test.ts` prove.**
  - The test near line 2132 shows that an agent token reaches another task's data, and that headers can't claim another session. Rewrite it on a route that stays and records the calling session (`POST /api/notifications` takes the same owner headers). Keep both assertions.
  - Part 7 near line 2652 shows that `assertAuthorized` runs inside a queued write. Rewrite it on a `TaskStore` write that takes `assertAuthorized`. Keep the order: first write queued, access withdrawn, second write rejected with `"revoked in queue"`, only the first one stored.
  - If a kept test already proves one of these, delete the part instead and name that test in the commit message.
- [ ] **Step 2:** Run that file. Expected: PASS before anything is removed.
- [ ] **Step 3:** Remove the routes and the `devServerService` dependency of `registerApiRoutes`, also from the fakes in these test files. In `routes.test.ts`, `GET /api/dev-servers` now has no route; delete its assertion.
- [ ] **Step 4:** From the root: `bun run typecheck`, `bun run lint`, and the five test files. Expected: PASS.
- [ ] **Step 5:** Commit `refactor(servers): remove the dev server routes`.
