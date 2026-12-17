Mobile typechecking and all 260 mobile library tests passed. The Release acknowledgements omit notices for code verified in the Hermes binary, and a targeted reconnect test reproduced a banner for an already-resolved approval.

Full review comments:

- [P2] Include notices for the code bundled inside Hermes — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/scripts/gen-licenses.ts:122-122
  The iOS Release `hermesvm` binary contains `llvh::MemoryBuffer` and `g_dtoa`, but the generated acknowledgements include only Meta’s Hermes MIT notice. The vendored [LLVM code](https://raw.githubusercontent.com/facebook/hermes/main/external/llvh/lib/Support/MemoryBuffer.cpp) and [dtoa code](https://raw.githubusercontent.com/facebook/hermes/main/external/dtoa/dtoa.c) have separate redistribution notices. Add both to the [native library notices](THIRD_PARTY_LICENSES.md#L117-L119) and regenerate the in-app list before distributing the build.

- [P3] Discard deferred request alerts from the previous socket — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/mobile/src/lib/alert-detector.ts:348-351
  If an approval is held while its workspace loads, then the socket drops and the desktop resolves it, `resynced()` leaves the held alert intact. I reproduced a false “needs approval” banner with the real mobile store: `TASK_LIST` restored the workspace before `SDK_PENDING_REQUESTS_LIST` cleared the stale count. Drop deferred entries from the previous socket on reconnect so they cannot announce resolved requests as pending ([alert contract](docs/superpowers/specs/2026-12-16-native-mobile-app-design.md#L219-L221)).
