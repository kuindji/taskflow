# Handoff: tasks from existing branches (TSK-113)

**Next step:** none of the plan is left to build. The chain stopped at its review limit: round 3 of section 6 ended in `Changes required`. Its findings are fixed in `849c6cfa`, which nobody has reviewed. The owner decides whether that needs another round. Then: push, a version, TestFlight, and the owner tries it.

| Section | Status | Commits | Review |
|---|---|---|---|
| 1. Branch list and states | done | `0a43535d`, `2f3e5aac`, `f974c644` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is fixed |
| 2. Task on a branch, worktree-only delete | done | `36ec0c71`, `9f11d03b`, `76c00272`, `3bf4b8bb`, `4abe2ac7`, `372ae30d` | Codex, rounds 1 to 3: `Changes required`; the last blocking finding fixed in `372ae30d`, the other accepted. The owner agreed on 2026-12-29 to go on without a fourth round |
| 3. Deleting branches | done | `a5f28d47`, `f5ac374b` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is left for section 5, see below |
| 4. Desktop: New Task and Delete task | done | `974f0dc5`, `058caae8`, `7f04a4f3`, `97d3e926`, `cfa74e83` | Codex, rounds 1 and 2: `Changes required`, two findings each, all fixed; round 3: `Clear` |
| 5. Desktop: Branches panel | done | `e0c9f662`, `8e43b285`, `9d14b2ba`, `9f3bc8a5` | Neon, round 1: `Clear with non-blocking follow-ups`; the one follow-up is fixed in `9f3bc8a5` |
| 6. CLI, phone and the real check | done | `37c60e72`, `de2c8408`, `0a81ef6c`, `8471c5f6`, `a9c8e183`, `994d2f3b`, `849c6cfa` | Codex, rounds 1 to 3: `Changes required`, all about how the CLI reads its options and one about older backends; nothing in the phone. The last fixes, `849c6cfa`, are unreviewed |

## Facts

- `git merge-tree --write-tree` was tried on git 2.54: it finds a squash merge, exits 1 on a conflict, and takes about 40 ms per branch in this repo.
- The owner's rule: only a branch without a worktree can get a task. No worktree is ever taken over.
- Read `~/.agents/ANNOUNCEMENTS.md` before choosing a reviewer. The model that wrote a section doesn't review it.

- Codex reviewed the plan on 2026-12-29: round 1 `Changes required`, eight findings; round 2 `Changes required`, gaps in five of the fixes and three new ones. Round 3 `Changes required`, five narrow points. All fixed in the plan but one of round 2, which is under "Accepted" in the index. **The fixes after round 3 were not reviewed again**: look at them in the reviews of sections 2, 3 and 6.
- Tried on git 2.54: a plain `fetch --prune` with `fetch.pruneTags` deletes local tags, the explicit refspec doesn't; without `--refmap=` a configured refspec can still move a local branch; `worktree add --track` fails for a branch outside the configured refspec, and works after `remote set-branches --add`; `update-ref --no-deref -d` refuses a wrong hash but not a branch in a rebase; a push with a stale lease is refused; with a tag of the same name, `worktree add <path> <branch>` checks out the branch.

## From section 1

- `services/git-branches.ts` exports `readBranches`, `readBranchStates`, `fetchOrigin` and `repoIdentity`; the types and small helpers there are not exported yet. `worktrees` in its result leaves out prunable ones, and has `branch` filled in during a rebase or bisect.
- `services/branch-service.ts` exports `createBranchService` and the type `BranchService`. `index.ts` creates it inline in the `registerGitHandlers` call: move it to a constant when a second user needs it. `createTaskFinder` finds a branch's task, an active one before an archived one, and its own branch before a worktree that was switched to it.
- A timeout while asking git throws; it never counts as "not a repository" or "no such branch".
- `packages/backend/tests/git-repo.ts` has `createRepoWithOrigin()` for tests: a repository, its bare `origin` and a second clone, with commits a minute apart.
- The phone has no table of timeouts: section 6 passes 120 s as the third argument of `sendRequest` for `GIT_BRANCHES`.
- `ubuntu-desktop` runs typecheck, lint and all backend tests in about a minute when split in parts. One test fails there and not on the Mac, also without these changes: `update-runner.test.ts`, "shows a spinner once". `ikpro` has no `bun` on its path.

## From section 2

- `branch-service.ts` also has `exclusive`, `withFreeBranch`, `isUsedByTask` (a branch) and `isFolderUsedByTask` (a worktree's folder), and exports `branchHoldMessage` and `requestedBranch` (checks `branch` of a create request, for WS and REST). `index.ts` has one instance, `branches`; there must only be one, as the queue lives in it.
- `exclusive` can't be nested: work in the queue that calls it again waits forever. A task's delete waits for the queue while it has the task's lock.
- A refusal is a `ConflictError`, 409 over REST.
- `git-worktree.ts` exports `listWorktrees`. `findBranchWorktree` is in `git-branches.ts`, because it also sees a branch that is in a rebase or bisect. `372ae30d` was reviewed with section 3: no findings.
- `cleanupTaskWorktree` never removes a folder that another task has, or the old path of a worktree that was moved. Section 3's worktree removal needs the same care.
- A create request with an empty or non-string `branch` is refused: `Field "branch" must be a non-empty string`.
- `tests/api/branch-tasks.test.ts` runs create and delete over WS and REST against real repositories.
- The fixes of the plan's third review round (`e60daed2`) were checked for this section: `--track` with `set-branches --add` works in ordinary and single-branch clones.
- On the Mac under load, git tests run into the 5 s limit. They pass on `ubuntu-desktop`.

Accepted in section 2:
- A task made in a dev instance is still running its init command when the main app starts on the same data: the main app runs it again. Ordinary tasks had this before, too. Accepted by the owner.
- A negative refspec that excludes the branch: the setup fails with git's message, nothing is left behind.
- An ordinary task "x", set up in the moment between the creation and the checkout of a task on `task/x/y` that is only on `origin`: the second one's setup fails.
- A task's folder was deleted by hand, its branch is checked out nowhere, and a worktree without a task was made at that path: deleting the task with its worktree removes it. As before this section.

## From section 3

- `GIT_BRANCH_DELETE_PREVIEW` answers a `GitBranchDeletePreview`, `GIT_BRANCH_DELETE` answers `{ success: true }`. The types are in `shared`; both have their 300 s in `connection.ts`. A phone may send neither.
- The preview refuses a branch that a task has, the base and one checked out elsewhere, with `branchHoldMessage`, and an unknown one with `Branch "<b>" was not found`. The dialog has to show such an error.
- `seen` must be complete: a missing number or hash counts as changed. `seen.lost` is the number for the chosen copies: `lost.both`, `lost.local`, `lost.origin`, or 0 for only the worktree.
- With `originReached: false` the dialog must not offer `origin`: the delete refuses it. `merged` then says only that the copies known here are in the local base; `origin` may have newer commits.
- `GIT_REPO_REFS_CHANGED` with `{ projectId }` comes after every delete, also a refused one.
- Errors can have several lines when git's own reason is in them.
- Ignored files of a worktree aren't counted in `changedFiles`; they go with it.
- `GitRunOptions` has `timeoutMs`. `createBranchService` takes `git` and `pushTimeoutMs`, both optional.
- `tests/services/branch-delete.test.ts` runs everything against real repositories; it takes 25 s on `ubuntu-desktop` and a minute on the loaded Mac. All backend tests, lint and typecheck passed on `ubuntu-desktop`, but for "shows a spinner once", which is known to fail there.

## From section 4

- `useBranches(project, reloadKey)` in `hooks/useBranches.ts`. `refresh()` asks origin; `refreshing` is true meanwhile. With `status: "ready"`, `error` can still be set: the last question failed and the list is from before it. `result.originReached` stays that of the last fetch when a reload didn't ask origin.
- A fetch and a reload that overlap are followed by one more reload, as either answer may be out of date. Keep this when the states are added.
- A list can change while someone is choosing from it. The picker keeps its highlight on the branch, not the place, and Enter does nothing when that branch is gone. Three of the four review findings were about late answers: expect the same questions for the panel and its delete dialog.
- `requestNewTaskOnBranch(projectId, branch)` in `task-creation-store` opens New Task with the branch picked. Nothing calls it yet: it is for the panel's Create task.
- `formatRelativeTimeInWords` now says months and years: "6 months ago". `selectTriggerVariants` is in `components/ui/select-trigger-variants.ts`, for a picker that should look like a select.
- `BranchPicker` rows read "local" when there is a local copy, else "origin".
- A new hook or store that calls `sendRequest` or `onEvent` must register a reset, or be listed in `store-reset.test.ts` with the reason.
- In component tests, answer `AGENTS_LIST` with `{ agents: [] }`, and send a marker request before closing the connection, or unanswered requests fail the run.
- Both dialogs were tried in the browser UI on a sandboxed backend and a temporary repository, with an origin-only branch, up to "Delete worktree only", which kept the branch. `bunx vite` fails there when `packages/ui/node_modules/.monaco` exists, on node 26; `bun --bun vite` works.
- `SdkSessionPane.drafts.test.tsx` has three failures, "when the chat went on for more than a page since", on the Mac and on `ubuntu-desktop`, also at `380b445d`. They aren't from this work. All other UI and shared tests, lint and typecheck passed on `ubuntu-desktop` at `97d3e926`; `SdkSessionPane.test.tsx` failed once under load there and passed three times when run again. One file per process, eight at a time, takes about a minute. After `cfa74e83` only the touched test files, typecheck and lint were run.

## From section 5

- `useBranchStates(project, view)` in `hooks/useBranches.ts` gives the list to show and its states. While a reload waits for its states, a row keeps the old one only if neither its commits nor the base's have changed.
- `openTask(backendId, taskId)` in `lib/open-session.ts` opens an active or an archived task, and switches the sidebar's archive view to match.
- `GIT_REPO_REFS_CHANGED` with `{}` also comes after a commit, push, pull and fetch through Taskflow, also a failed one.
- A commit made in a terminal shows when the change tracker's next poll sees it. On an idle repository that can take up to a minute; a file change in the folder brings it sooner.
- Section 3's follow-up is covered: the dialog shows a refused preview with Retry, and a refused delete with Check again. Ticks set by hand stay over a new check, the others follow the new preview.
- In tests, load tasks with `fetchTasks` from the test server: the panel reads the archive, and that replaces tasks put in with `setState`.
- A test that clicks something and imports `TaskHeader` fails with Monaco's `Canceled`, so the header button was only tried in the real UI.
- Tried in the browser UI on a sandboxed backend and a temporary repository: 150, 220 and 500 px, a dark and a light theme, a long name; deleting a worktree with its branch, a branch that moved while the dialog was open, a push, Create task (the dialog opened with the branch), Open task, Info and Branches in one slot. Not tried by hand: deleting on `origin`, `origin` out of reach, an archived task. Section 6 covers the first two.
- All tests but the TUI's ran on `ubuntu-desktop` at `9d14b2ba`. "shows a spinner once" and three in `SdkSessionPane.drafts.test.tsx` fail there as before. `terminal-queries`, `no-lucide`, and the phone's `push`, `HtmlRender` and `ChatFeed` tests failed there and pass on the Mac. oxlint crashed there (a panic in tsgolint); lint and typecheck pass on the Mac. After `9f3bc8a5` only the touched tests, typecheck and lint of the touched folders were run.

## From section 6

- `packages/shared/src/utils/existing-branch.ts` has what desktop and phone share: `freeBranches`, `branchPlaceAndAge`, `requireExistingBranches`. `relative-time.ts` moved from `ui` to `shared`.
- `GET /api/system/info` has `taskBranches: true`. The CLI asks for it before a create with `--branch`: a newer CLI can meet an older backend, as a dev backend replaces the script that both use. An unknown REST route answers 200 with a banner, not 404.
- In `task create` and `task delete` both CLIs refuse an unknown option, a bare `--`, and in `create` an option without a value. The shell script ignored all of these before, so a typo in `--branch` or `--keep-branch` went unnoticed. A value of one word that starts with `--` counts as missing, one with a space doesn't.
- The phone's `create-failed` footer now shows the reason, for every failed create.
- All tests but the TUI's ran on `ubuntu-desktop` at `a9c8e183`, and those of `backend`, `shared` and `mobile-core` at `994d2f3b`; after `849c6cfa` the touched files. Failures there: the known ones of section 5, and `runtime-detector`, `acp-driver` and "a restored queued edit" once each under load, which passed when run again. Lint and typecheck pass.

Checked by hand, in the browser UI and with the CLI, on a sandboxed backend and a scratch repository with a bare `origin`:
- New worktree task, commit, push, delete with the branch: the branch is listed as "origin". Create task on it: the commit is there, the status is clean, and `git push` works without setting an upstream.
- "Delete worktree only", "Keep worktree and branch" ("worktree, no task"), and deleting only that worktree from the panel.
- A squash-merged branch says "Merged"; deleting both copies removes it here and in the bare repository.
- With `origin` moved away the list stays, with the note, and the delete dialog doesn't offer `origin`.
- `task create --branch` on a local branch and on one that is only on `origin`, the refusals, `--init`, and `--keep-branch`.
- Phone, in a simulator: the Branch row, the picker with a long name, search with the keyboard open, a task on a branch with neither title nor description, a refusal with its reason, and "Try again" once the branch was free.

Not checked by hand: an archived task in the panel, a real older machine (only a stand-in for the CLI, and tests for the phone), a real remote such as GitHub, the iPad, a physical iPhone, starting an agent from the phone on such a task, and the Windows CLI on Windows.

The sandbox, the scratch repository, the simulator and the clone on `ubuntu-desktop` are gone. A simulator build with `CODE_SIGNING_ALLOWED=NO` can't pair: it has no keychain.

## Deviations

- Section 6: the checks of options and of the older backend in the CLI weren't in the plan; they come from the review. `--keep-branch` alone is refused before anything is sent, as planned. The tests of the row in `NewTaskSheet` are in the new `NewTaskSheet.test.tsx`.

- Section 5: tasks 2 and 3 share one commit. "Could not check origin, so commits may still be there." is shown only when the choice deletes the local copy and loses commits; that `origin` wasn't reached is always said beside its checkbox. The search hides worktrees without a branch. The dialog can't be closed while the machine is deleting. Titles of tasks are part of `reloadKey`, as they are often generated later.

- Section 4: with a branch picked, the Branch field stays even if the machine stops answering, so the branch is always sent. The title's tooltip says that the branch's name is used when it is empty. The picker shows the reason when no branch is listed. The delete payloads are tested through `TaskCard`, not separately in the store.

- Section 3: tasks 1 and 2 share one commit. The preview refuses a held branch, too. Without an `origin`, nothing counts as safe there, as when it is out of reach. After the push the remote-tracking ref is deleted when git left it, which it does in a clone made for a single branch. A push that fails for another reason than time says `Nothing was deleted here. The branch on origin could not be deleted: <reason>`. A locked worktree only stops a deletion that includes the worktree. The phone's refusal is tested in `mobile-policy.test.ts`.

- Section 2: tasks 3 and 4 share one commit. Their tests against real repositories are in the new `tests/api/branch-tasks.test.ts` and in `branch-service.test.ts`. An ordinary task no longer takes `task/<name>` when that is only on `origin` and another task has it, nor a folder that is on another task's record. A task is set up only once at a time, also when a restart's resume finds it. The test of two setups racing for one name now expects that both succeed.

- Section 1: tasks 1 and 2 share one commit. The test of what a phone may send is in `mobile-policy.test.ts`, where the other ones are, not in `auth.mobile.test.ts`. `GIT_BRANCH_STATES` has the 120 s limit on the desktop, too.
