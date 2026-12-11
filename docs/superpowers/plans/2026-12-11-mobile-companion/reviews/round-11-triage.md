# Plan Review Round 11 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-11.md`). Zero blockers found; 1 major and 1 minor checked against Taskflow `f2dcf667`.

## Major

1. **Driver exit during suspended owner write (with pairing still active) can publish then wipe restored ref/transcript** — **confirmed** (`session-lifecycle.ts:721`, reproduced with `KeyedQueue`). Fix: in `onExit`, synchronously set `launch.exitedBeforePublish = true` before enqueueing cleanup whenever `!launch.published`; check `!launch.exitedBeforePublish` alongside active mobile pairing BOTH before the owner write AND synchronously right after the owner write resolves (before publishing `publishedLiveGenerations`); if true, set `launch.aborted = true` and run the same rollback path (restoring original `interrupted` ref + preserving `.sdk.jsonl` on resume, or removing fresh ref on create); test driver exit during suspended owner write with pairing still active. (Spec §1, S01, S06)

## Minor

1. **Paused-list test combined stale generation and stale owner into one assertion** — **confirmed** (`session-lifecycle.ts:1088`). Split into two independent assertions on both `TASK_LIST` and `PROJECT_LIST`: (a) release paused attempt #1 read after retry #2 under the **same owner** (isolating `generation`), and (b) capture retry #2's published ref before a move, release after the move, and verify the session appears only under the destination owner (isolating `ownerKey`). (S06)
