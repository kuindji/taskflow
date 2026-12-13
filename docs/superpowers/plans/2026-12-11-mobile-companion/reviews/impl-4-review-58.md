Two reproduced defects affect ACP patch handling: literal directory names can lose their per-file diffs, and large updates can stall the backend. All 159 focused tests passed, along with backend typechecking and lint.

Full review comments:

- [P2] Index ACP patch paths once per update — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:768-770
  `matchPatchCandidatesToChangeIndex` resolves and scans the entire changed-file list for every patch section. In a local reproduction, normalizing one 2,500-file ACP update blocked the backend thread for about 1.4 seconds, delaying unrelated API and WebSocket traffic. Build the resolved-path index once per patch and reuse it for each section.

- [P2] Preserve literal a/ and b/ directories in ACP change paths — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:735-739
  `normalizePatchPathCandidate` strips `a/` and `b/` from structured change paths as well as Git patch headers. A valid update modifying both `notes.txt` and `a/notes.txt` therefore treats the two files as the same path and leaves both file cards without their hunks, as confirmed locally. Strip the prefixes only from Git header paths, not from the peer’s declared filenames.
