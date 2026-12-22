# Section 5: The Claude SDK follows the CLI

## Task 5.1: SDK store

**Files:**
- Create: `packages/backend/src/services/sdk/claude-sdk-store.ts`, `packages/backend/src/services/sdk/__tests__/claude-sdk-store.test.ts`
- Modify: `packages/backend/src/config.ts` (`claudeSdkDir: join(BASE_DIR, "claude-sdk")`)

**Produces:**

```ts
interface ClaudeSdk { version: string; builtIn: boolean; query: ClaudeQueryFn }
interface ClaudeSdkStore {
    /** Loads this instance's recorded choice; built-in on any problem or when the CLI version is unknown. */
    init(cliVersion: string | null): Promise<void>;
    active(): ClaudeSdk; // synchronous, never waits for a download
    builtIn(): ClaudeSdk;
    /** Finds, downloads and activates the match. Resolves when the newest wish is handled; never throws. */
    follow(cliVersion: string): Promise<void>;
    markBad(version: string): Promise<void>;
    setUseBuiltIn(value: boolean): void;
    onActiveChanged(listener: () => void): () => void;
}
```

- Built-in version: the exact pin `dependencies["@anthropic-ai/claude-agent-sdk"]`, imported from the backend's own `package.json`. The SDK's own `package.json` is not in its export map, so TypeScript rejects that import.
- Match for CLI `2.1.N`, N above the built-in patch: read `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/0.3.N` and accept it when `claudeCodeVersion` is `2.1.N`. If it is missing, read the package's version list and take the highest `0.3.M` with built-in < M < N, then check that its `claudeCodeVersion` is not above the CLI. Any other CLI major or minor: built-in. Skip prereleases and versions marked bad or that failed to load, and take the next lower match.
- Download from the manifest's `dist.tarball` only when its host is `registry.npmjs.org`; 60-second timeout, aborted while streaming once it passes 20 MB. After unpacking, refuse more than 100 MB in total or an `sdk.mjs` over 10 MB. Check `dist.integrity` (sha512) over the bytes before unpacking.
- Unpack with `Bun.Archive`. Keep exactly `package/sdk.mjs`, `package/package.json` and `package/LICENSE.md`; never write by an archive's own path. Write to `<dir>/.tmp-<uuid>/`, record sha512 of `sdk.mjs` in `taskflow.json` there, then rename to `<dir>/<version>/`. If the folder already exists, check it like any load and use it.
- Load: check the recorded sha512, `import(pathToFileURL(…))`, and require `typeof query === "function"` through a type guard. A failure here deletes that version's folder and keeps the active SDK.
- `follow` returns without a lookup when the active SDK is `0.3.N` for CLI `2.1.N`, so calling it after every check is cheap.
- **The newest wish wins.** The store has one wish, `{ cliVersion, useBuiltIn }`, and one worker. `init`, `follow` and `setUseBuiltIn` change the wish and start the worker or join it. A changed wish aborts the running lookup or download, and the worker goes round again until it has handled the newest one. Every activation, restores from disk included, checks in one turn, just before switching, that the wish is unchanged, the switch is off and the version is not bad.
- `markBad` removes the version from `active()` at once, before anything is written, going to the previous recorded version if it is good, else the built-in. A failed write is logged and never fails a session.
- `active()` is the built-in SDK until `init` finishes.
- Another backend may mark a version bad. `follow` reads `bad.json` first, drops an active version found there, and reads it again under the lock before activating. Between two calls the other backend may try the bad version once more; its own fallback covers that.
- `init` checks the recorded choice like any other load: built-in floor, `0.3` line, not above the installed CLI, not bad.
- `<dir>/state-<instanceId>.json` holds `{ active, previous }`; `<dir>/bad.json` holds `{ versions }`. Both use `write-file-atomic`. The final rename together with recording the choice, changes to `bad.json`, deleting a folder that failed to load, and cleanup each run inside `acquireFileMutationLock(<dir>/store)`, because backends share the folder. Lookups and downloads stay outside it. Cleanup after activating removes version folders no instance's state names, and `.tmp-*` folders older than a day.
- `setUseBuiltIn(true)`: `active()` is the built-in SDK, and `follow` only remembers the version. It takes effect at once, before the worker runs. `false` runs `init`'s check on the recorded choice with the remembered version, then the normal lookup. `init` with the switch on also only remembers.

- [ ] **Step 1: Failing tests** with a fake registry and small real tarballs: exact match; missing patch picks the nearest older one; older CLI, `2.2.0` and `0.4` use the built-in; wrong checksum, truncated tarball, foreign tarball host, missing `query` and a tampered `sdk.mjs` after restart are never active; bad versions are skipped after a restart and a newer match is used; cleanup keeps a version another instance's state names; `active()` answers during a hanging download; a slow lookup for an old CLI version finishing last changes nothing, and the newer version asked for meanwhile is activated; switching off and on again during a restore ends on the built-in SDK; `markBad` takes effect before its write finishes; two stores on one folder marking different versions keep both marks; a version marked by the other store is dropped by the next `follow`; a recorded choice above the installed CLI is not loaded; turning the switch off brings the stored match back with the network down; a failed download is tried again by the next `follow`; `onActiveChanged` fires for activating, `markBad` and the switch.
- [ ] **Step 2:** Implement; tests pass; commit `feat(sdk): store that follows the Claude CLI version`.

## Task 5.2: Driver

**Files:**
- Modify: `packages/backend/src/services/sdk/claude-driver.ts`, its tests, `packages/backend/src/index.ts`, `packages/shared/src/types/settings.ts` (`ClaudeSettings.useBuiltInSdk: boolean`), `packages/backend/src/services/settings-store.ts` (default `false`, normalised like its neighbours, with tests)

**Consumes:** `ClaudeSdkStore`; 2.3's `onChecked` and `reportVersion`; 1.2's `readVersion`.

- `ClaudeSdkDriverDeps` gains `sdkStore?: Pick<ClaudeSdkStore, "active" | "builtIn" | "markBad">`, `useBuiltInSdk?: () => Promise<boolean>` and `onCliVersion?: (version: string) => void`. `start` uses `builtIn()` when `useBuiltInSdk` gives true: it reads the settings file, which `main` and dev backends share, while the settings listener only hears this process. An explicit `queryFn` still wins, so existing tests stay as they are.
- Rename today's `start` body to a private method that takes the `query` to use. `start` calls it with the chosen SDK. When that SDK is not built in and the start fails, it runs once more with `builtIn()`:
  - not after an abort, and not for `SdkStartupTeardownError`, whose process tree is still being stopped;
  - `markBad(version)` only when the second start succeeds;
  - when both fail, throw the second error and mark nothing.
- **The first attempt must leave no trace.** Hold back all its callbacks: `onEvent`, `onNativeSessionId`, `onChildPid`, `onProcessExit`, `onExit` and `onCliVersion`. Pass them on, in order, when the attempt starts, or when its error is the one being thrown; otherwise drop them. A leaked `onProcessExit` revokes the session's only token, and the retry would run without it. When the active SDK is the built-in one there is no holding back: the path stays as it is today.
- The second attempt uses the original `ctx`, the same native or resume id included, after the first one's process tree is confirmed stopped, its read loop has ended, and `ctx.signal` is checked again.
- Today a synchronous throw from `query()` (`claude-driver.ts:2466`) only closes the prompt queue. A module can spawn Claude and then throw, so send that case through the same cleanup as the asynchronous one, `SdkStartupTeardownError` and its recovery hooks included.
- Call `onCliVersion` with `claude_code_version` from the session's first `init` message only. The CLI sends `init` at the start of every turn, and a session that outlived an update still reports the old version.
- In `index.ts`: create the store before the driver, which is built before agents are detected. After `detectAgents()`, call `setUseBuiltIn` from settings and `await init(<Claude's detected version>)`; no session can start before that. `settingsStore.onUpdated` calls `setUseBuiltIn`. In `onChecked`, read the setting again for `setUseBuiltIn`, then call `follow` with `versions.claude` when it is there: that covers the first check, the 6-hour one, updates and retries after a failed download. `onCliVersion` goes to `reportVersion("claude", …)`, never to `follow`: only a fresh probe of the installed CLI decides which SDK to use. Never await `follow` on a request path.
- Provider limits (TSK-32) will read Claude usage through the SDK. If it has landed, make it use the store's `active().query`.

- [ ] **Step 1: Failing tests:** a downloaded SDK that fails and a built-in that works gives one live session, no leaked events, and one `markBad`; both failing marks nothing and shows the second error; an abort never retries; a teardown error is thrown as is; a session started before a new `active()` keeps its own `query`; `onCliVersion` is called once in a session of two turns; an old session's report never moves the SDK down; the switch turned on by another backend sharing the settings file applies to the next session; a `query` that spawns and then throws leaves no process and retries. In the session-lifecycle tests: after a retry the session is published once, its token works, its process id is the second one, and the first prompt is sent once.
- [ ] **Step 2:** Implement; the whole `sdk/__tests__` folder passes, run in parallel groups; commit `feat(sdk): run Claude sessions on the matching SDK`.

## Task 5.3: Setting

**Files:**
- Modify: `packages/shared/src/constants.ts` and the settings types (`MSG.CLAUDE_SDK_INFO: "claude:sdk-info"`, request and broadcast, `{ version: string; builtIn: boolean }`), `packages/backend/src/handlers/provider-updates.ts` (register it), `packages/backend/src/index.ts` (broadcast on `onActiveChanged`), `packages/ui/src/components/settings/SettingsModal.tsx`

- A `SettingRow` with a `Switch` after `ClaudeOptions`, label `Use built-in SDK`, hint `SDK sessions use version 0.3.355, matched to your Claude CLI.` or, on the built-in one, `SDK sessions use the built-in version 0.3.355.` It applies to new sessions at once.
- Show the row only after the primary backend answers `CLAUDE_SDK_INFO`. An older one saves unknown Claude settings without using them, so a successful save proves nothing.
- Both messages stay off the mobile allowlist. The mobile app ignores the new setting.

- [ ] **Step 1: Failing tests:** toggling calls `setUseBuiltIn`; the hint for both cases and after a broadcast; no row when the backend does not know the message.
- [ ] **Step 2:** Implement; tests, typecheck and lint pass; commit `feat(settings): choose the built-in Claude SDK`.

## Task 5.4: Live check and review

- [ ] **Step 1:** Build the compiled backend with the pin set to 0.3.341 in a throwaway copy, run it from outside the checkout, sandboxed against the installed Claude CLI, and confirm it downloads the matching SDK. In one Haiku session: prompt, tool approval, image, interrupt, resume after a restart.
- [ ] **Step 2:** Four cases: a module whose `query` throws, and one that spawns Claude and then throws, each with a new and a resumed session. Before every case put the changed `sdk.mjs` with its recorded hash in place again, remove the version from `bad.json`, write it back as the recorded choice, and restart the backend (a loaded module stays cached). Have the module write a marker file, so it is certain it ran. Each time the marker is there, the session starts, the first Claude process is gone and the version is in `bad.json`. If Claude refuses the reused id of a new session, stop at the gate.
- [ ] **Step 3:** Codex reviews the Section 5 diff (`-m gpt-6.2-sol`, read-only). Verify findings, fix the real ones, commit.
- [ ] **Step 4:** Delete the throwaway copy and the t3code clone. Update the handoff, move TSK-28 to `in-review`, and tell the owner what is left to check by hand.
