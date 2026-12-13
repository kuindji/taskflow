Targeted fake-peer checks reproduced search-result corruption on replay and an effort reset to the wrong model default. Backend typechecking and all 120 focused tests passed; the full backend suite had one failure in the FileWatcher test.

Full review comments:

- [P2] Preserve split search matches when the output becomes structured — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3315-3323
  When an ACP search starts with unstructured output and its first match arrives split across chunks, the transition from `tool_call` to `file_search` emits an upsert without recording that the match ends mid-line. The next chunk is treated as a new line. A fake ACP peer reproduced `partial preview` becoming `partial\n preview` in live detail; replaying the persisted checkpoint restored the match as just `partial`. Track the unfinished line on this transition too, so the [streaming checkpoint](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107) preserves the same match as normal completion.

- [P2] Capture the prior model before awaiting the config setter — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:4106-4108
  If the peer sends `config_option_update` before replying to a model change, the notification handler has already updated `currentModel` by the time `prevModel` is captured. The setter then misses the model switch and retains the old model's effort default. With a fake ACP peer, switching from a model that defaults to `low` to one that defaults to `medium`, setting `high`, and clearing the override reset effort to `low` instead of `medium`. Capture the previous model before sending the RPC.
