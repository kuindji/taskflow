Changes required: the approval preview can hide an affected file, and the transcript can overwrite a real diff. Backend typechecking passed; 84 focused tests passed, but the read-only sandbox prevented full test verification.

Full review comments:

- [P1] Keep distinct paths visible in ACP approval previews — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2107-2111
  When a manual approval covers two POSIX filenames that differ only by leading whitespace, `deduplicateApprovalTargets` strips that whitespace and displays only one target. I reproduced a preview with two distinct paths in `changedPaths`, one visible target, and `allow_once` still enabled for the entire operation. Deduplicate only paths known to identify the same target, and apply the same rule to Windows drive-rooted paths rather than treating them as workspace-relative.

- [P2] Preserve real file diffs when an ACP edit expands — /Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:941-947
  When a tool reports a real diff for one file and a later update reports two different files, `canReusePlaceholderId` treats the first file's card as a placeholder and assigns its ID to another file. I reproduced this with an in-memory ACP peer: the transcript ended with two file cards instead of three, and the first file's diff was gone. Reuse the ID only for a genuine placeholder; keep and settle previously reported file cards that the update omits.
