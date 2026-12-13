ACP search results can be duplicated after resume or attributed to the wrong file. Backend typechecking and all 18 ACP protocol tests passed; the read-only sandbox blocked tests that require filesystem writes.

Full review comments:

- [P2] Replace preliminary search matches when raw output starts — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3358-3361
  When ACP reports search locations before its first text chunk, the existing card is already a `file_search`, so this branch skips publishing the empty streaming card. `SdkSessionManager` then prepends the preliminary matches to the raw output. An in-memory replay of one match in `src/app.ts` restored two matches after interruption. Publish the empty card before the first raw delta so the [streaming checkpoint](docs/superpowers/specs/2026-12-11-mobile-companion-design.md#L107) preserves the peer's actual results.

- [P2] Keep grouped grep matches under the correct file — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2467-2467
  When grouped grep output names an extensionless root file such as `Dockerfile:`, the header regex rejects it because it has neither a directory separator nor an extension. The next `Line N:` entry then inherits the previous file's path through `lastMatchPath`. A direct parser check assigned a Dockerfile hit to `src/a.ts`. Recognize extensionless headers and avoid carrying the previous path across unrecognized headers.
