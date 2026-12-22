# Section 5: The Claude SDK follows the CLI

## Task 5.1: SDK store

**Files:**
- Create: `packages/backend/src/services/sdk/claude-sdk-store.ts`, `packages/backend/src/services/sdk/__tests__/claude-sdk-store.test.ts`
- Modify: `packages/backend/src/config.ts` (`claudeSdkDir: join(BASE_DIR, "claude-sdk")`)

**Produces:**

```ts
interface ClaudeSdk { version: string; builtIn: boolean; query: ClaudeQueryFn }
interface ClaudeSdkStore {
    init(): Promise<void>; // loads this instance's recorded choice; built-in on any problem
    active(): ClaudeSdk; // synchronous, never waits for a download
    builtIn(): ClaudeSdk;
    /** Finds, downloads and activates the match. Concurrent calls join; never throws. */
    follow(cliVersion: string): Promise<void>;
    markBad(version: string): Promise<void>;
    setUseBuiltIn(value: boolean): void;
}
```

- Built-in version: from the bundled package's `package.json` import, so a bump needs no second edit.
- Match for CLI `2.1.N`, N above the built-in patch: read `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/0.3.N` and accept it when `claudeCodeVersion` is `2.1.N`. If it is missing, read the package's version list and take the highest `0.3.M` with built-in < M < N, then check that its `claudeCodeVersion` is not above the CLI. Any other CLI major or minor: built-in. Skip prereleases and versions marked bad.
- Download from the manifest's `dist.tarball` only when its host is `registry.npmjs.org`; at most 20 MB; 60-second timeout. Check `dist.integrity` (sha512) over the bytes before unpacking.
- Unpack with `Bun.Archive`. Keep exactly `package/sdk.mjs`, `package/package.json` and `package/LICENSE.md`; never write by an archive's own path. Write to `<dir>/.tmp-<uuid>/`, record sha512 of `sdk.mjs` in `taskflow.json` there, then rename to `<dir>/<version>/`. If the folder already exists, use it.
- Load: check the recorded sha512, `import(pathToFileURL(…))`, and require `typeof query === "function"` through a type guard. A failure here deletes that version's folder and keeps the active SDK.
- `<dir>/state-<instanceId>.json` holds `{ active, previous }`; `<dir>/bad.json` holds `{ versions }`. Both use `write-file-atomic`. Cleanup after activating removes version folders no instance's state names, and `.tmp-*` folders older than a day.
- `setUseBuiltIn(true)`: `active()` is the built-in SDK and `follow` does nothing. `false` restores the recorded choice.

- [ ] **Step 1: Failing tests** with a fake registry and small real tarballs: exact match; missing patch picks the nearest older one; older CLI, `2.2.0` and `0.4` use the built-in; wrong checksum, truncated tarball, foreign tarball host, missing `query` and a tampered `sdk.mjs` after restart are never active; bad versions are skipped after a restart and a newer match is used; cleanup keeps a version another instance's state names; `active()` answers during a hanging download.
- [ ] **Step 2:** Implement; tests pass; commit `feat(sdk): store that follows the Claude CLI version`.

## Task 5.2: Driver

**Files:**
- Modify: `packages/backend/src/services/sdk/claude-driver.ts`, its tests, `packages/backend/src/index.ts`

**Consumes:** `ClaudeSdkStore`; 2.3's `onVersionChanged`.

- `ClaudeSdkDriverDeps` gains `sdkStore?: Pick<ClaudeSdkStore, "active" | "builtIn" | "markBad">` and `onCliVersion?: (version: string) => void`. An explicit `queryFn` still wins, so existing tests stay as they are.
- Rename today's `start` body to a private method that takes the `query` to use. `start` calls it with `active()`. When that SDK is not built in and the start fails, it runs once more with `builtIn()`:
  - not after an abort, and not for `SdkStartupTeardownError`, whose process tree is still being stopped;
  - `markBad(version)` only when the second start succeeds;
  - when both fail, throw the second error and mark nothing.
- The first attempt must leave no trace: hold back its callbacks until it has started, and drop them if it fails. The existing failure path already stops the process tree and waits for the read loop.
- Call `onCliVersion` with `claude_code_version` from the `init` message.
- In `index.ts`: create the store, `await init()` before the driver is built, set `setUseBuiltIn` from settings, and call `follow` after the first agent detection, on `onVersionChanged("claude")`, on the 6-hour check, and from `onCliVersion`. Never await `follow` on a request path.
- Provider limits (TSK-32) will read Claude usage through the SDK. If it has landed, make it use the store's `active().query`.

- [ ] **Step 1: Failing tests:** a downloaded SDK that fails and a built-in that works gives one live session, no leaked events, and one `markBad`; both failing marks nothing and shows the second error; an abort never retries; a teardown error is thrown as is; a session started before a new `active()` keeps its own `query`.
- [ ] **Step 2:** Implement; the whole `sdk/__tests__` folder passes, run in parallel groups; commit `feat(sdk): run Claude sessions on the matching SDK`.

## Task 5.3: Setting

**Files:**
- Modify: `packages/shared/src/types/settings.ts` (`ClaudeSettings.useBuiltInSdk: boolean`), `packages/backend/src/services/settings-store.ts` (default `false`, normalised like its neighbours, with tests), `packages/shared/src/constants.ts` (`MSG.CLAUDE_SDK_INFO: "claude:sdk-info"` answering `{ version: string; builtIn: boolean }`), `packages/ui/src/components/settings/SettingsModal.tsx`

- A `SettingRow` with a `Switch` after `ClaudeOptions`, label `Use built-in SDK`, hint `SDK sessions use version 0.3.355, matched to your Claude CLI.` or, on the built-in one, `SDK sessions use the built-in version 0.3.355.` It applies to new sessions at once.
- Both messages stay off the mobile allowlist. The mobile app ignores the new setting.

- [ ] **Step 1: Failing tests:** old settings files load as `false`; a non-boolean becomes `false`; toggling calls `setUseBuiltIn`; the hint for both cases.
- [ ] **Step 2:** Implement; tests, typecheck and lint pass; commit `feat(settings): choose the built-in Claude SDK`.

## Task 5.4: Live check and review

- [ ] **Step 1:** Build the compiled backend with the pin set to 0.3.341 in a throwaway copy, run it sandboxed against the installed Claude CLI, and confirm it downloads the matching SDK. In one Haiku session: prompt, tool approval, image, interrupt, resume after a restart.
- [ ] **Step 2:** Replace `sdk.mjs` and its recorded hash with a module whose `query` throws: the session still starts and the version is in `bad.json`.
- [ ] **Step 3:** Codex reviews the Section 5 diff (`-m gpt-6.2-sol`, read-only). Verify findings, fix the real ones, commit.
- [ ] **Step 4:** Delete the throwaway copy and the t3code clone. Update the handoff, move TSK-28 to `in-review`, and tell the owner what is left to check by hand.
