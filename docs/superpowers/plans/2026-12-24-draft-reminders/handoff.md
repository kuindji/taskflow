# Handoff: unsent answers

**Next step:** Section 1. How to work: [chain.md](chain.md).

Read the plan index, then only your section, then the parts of the spec it covers. Go by names, not line numbers.

## Decisions

- The owner decided (2026-12-24): the text follows, not only a reminder; saved while typing; listed after a minute even if the chat was never left, on every device; question cards later.
- The owner chose Opus as reviewer for this work, not Codex.
- The spec was reviewed twice by Opus; the fixes after the second round were checked only with the plan. Plan, round one (Opus): 14 findings, 3 blockers, all taken. Round two: no blockers, 5 important ones, all taken; the reviewer saw no need for a third round.

## Facts

- `draftRevisionsBySession` tells an edit from an eviction: an edit raises it, an eviction removes it, a restore leaves it.
- Both apps send trimmed text, the draft isn't trimmed.
- The phone's `backendId` holds a connection number, so its session keys are new with each connection.
- SDK panes on desktop are mounted only while their tab is active.
- `sessionLifecycle.findChat` waits for the session queue, and closing a chat holds that queue: never await it from the draft queue.
- An uncertain steer is queued by the backend and answered with an error. A send cut off by a stop is queued only after its error.
- The phone's live-session filter hides interrupted chats from broadcasts.
- `edit` is already a Pen icon on desktop (Lucide's pencil); the phone's manifest lacks it.
- Known test failures and the sandbox recipe: `../2026-12-23-attention-screen/handoff.md`.

## Log

Add for each section: commits, what the next one needs to know, deviations from the plan.
