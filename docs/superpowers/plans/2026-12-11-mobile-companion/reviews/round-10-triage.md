# Plan Review Round 10 Triage (TSK-11)

Reviewer: `gpt-6.2-sol` (`reviews/round-10.md`). Every finding below was checked against Taskflow `f2dcf667`.

## Blocker

1. **Driver exit enqueued during pending owner write can delete restored ref/transcript after rollback** — **confirmed** (`session-lifecycle.ts:721`, reproduced with `KeyedQueue`). Fix: check `launch.aborted` (and `!isPublishedGeneration(sessionId, launch.generation)`) **inside the queued `onExit` cleanup closure** before touching any `SessionRef` or `.sdk.jsonl` file, not only at `onExit` entry; test a driver exit firing while the owner write is suspended and pairing is revoked. (Spec §1, S01, S06)

## Major

1. **Publication check keyed only by `session.id` allows a stale attempt's ref to resurface after a successful retry/move** — **confirmed** (`session-lifecycle.ts:409`, `task-store.ts:446,550`). Fix: add optional `generation?: string` on `SessionRef` (set on every SDK live ref), key `publishedLiveGenerations = new Map<string, { generation: string; ownerKey: string }>()` (updated on publish and `moveSession`, cleared on close/abort), and gate `filterTaskSessions` / `filterProjectSessions` on matching BOTH `session.generation` AND the filtered `ownerKey`; extend the paused-list regression test to release the paused read after rollback, a successful retry, and a move. (Spec §1, S01, S06)
