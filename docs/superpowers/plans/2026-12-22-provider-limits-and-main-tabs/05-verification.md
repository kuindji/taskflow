# Section 5: Verification

- [ ] **5.1 Licenses.** Add the ported files to the t3code entry in `THIRD_PARTY_LICENSES.md`, change its "Machines → Open source licenses" to "Settings → Open source licenses", and run `bun packages/mobile/scripts/gen-licenses.ts`.
- [ ] **5.2 Full checks.** `bun run typecheck`, `bun run lint`, `bun run format:check`, `bun test`. On main at 871110db one test failed in each of `HtmlRender.test.tsx` and `ChatFeed.test.tsx`; compare with main before calling a failure new. Run independent suites at the same time.
- [ ] **5.3 Live comparison.** Open the desktop dialog and UsageTray: percentages match within 1, reset times match to the minute. A later "as of" on Claude is expected (see the spec's known limit). Do not press refresh repeatedly to test; the unit tests cover throttling.
- [ ] **5.4 iPad and iPhone simulators**, one at a time:

| Check | iPhone | iPad |
|---|---|---|
| Three tabs, labels not cut off | ✓ | ✓ at the narrowest sidebar |
| Portrait, landscape, Split View | portrait | all three |
| Dark and light theme | ✓ | ✓ |
| Chat draft survives tab changes | n/a | ✓ |
| Unreachable machine: Limits and Settings usable | ✓ | ✓ |
| Remove the last machine: pair screen, no tabs | ✓ | – |
| An older backend: "Update Taskflow…" | ✓ | – |
| Reduce Transparency, largest text size | ✓ | – |

  For the older backend, run one from commit `42876e0a` in a temporary worktree and remove it afterwards.
- [ ] **5.5 iOS 18–25 bar.** If such a simulator runtime is already installed, check the bar once. Don't download one; record it as unchecked instead.
- [ ] **5.6 Review.** Sol on the diff of this plan's commits, with the spec and this plan (command in `chain.md`). Verify each finding, fix the confirmed ones with a test, and repeat until a round finds nothing.
- [ ] **5.7 Clean up.** Shut down simulators, stop dev servers, delete captures, build folders made for this work, and `/tmp/t3code-dbaq`.
- [ ] **5.8 TaskTray.** Log the commits, write the handoffs, set TSK-32 and TSK-33 to `in-review`. A version bump, push and TestFlight upload happen only when the owner asks.
