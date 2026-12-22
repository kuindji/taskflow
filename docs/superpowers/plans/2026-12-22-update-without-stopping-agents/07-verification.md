# Section 7: Verification

- [ ] **7.1** Full test suite, typecheck, lint (with the config copy, see `handoff.md`), `bun fmt --check` on changed files. Run the packages in parallel.
- [ ] **7.2** Dev app on a sandbox with 15 real Claude chats (Haiku; check free memory first): running, idle, waiting for an answer, with a background command, with a registered dev server, with a queue, with a queue on hold, with its own timer, having just started another chat, never used. If `kimi` is logged in by then, add one never-used Kimi chat; Section 1 couldn't test it. **Restart Taskflow**, answer the waiting one, and compare every chat with the spec's "Resuming" list.
- [ ] **7.3** The same set with **Restart now**. Each cut-off chat has exactly one continue message.
- [ ] **7.4** **Cancel** during a wait: queues move, held schedules run, and new chats start.
- [ ] **7.5** Make one chat unresumable (remove its working folder): it is named in one notification and the others are live.
- [ ] **7.6** Whole-branch review through the `codex-review` skill with the model the owner's instructions name. Verify each finding before fixing it. Repeat until a round finds nothing.
- [ ] **7.7** Clean up: sandbox folders, scratch chats, builds. Update `handoff.md` and TSK-23, set it to `in-review`.
- [ ] **7.8 Owner:** one real packaged update on macOS with chats running. It needs two releases, because the first one is installed by the old version. Windows and Linux are untested unless the owner runs them; say so in the task.
