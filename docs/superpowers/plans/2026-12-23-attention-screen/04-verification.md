# Section 4: Verification

- [x] **Step 1:** Whole suite: the backend parts script, `bun test` for `packages/shared`, `packages/mobile-core` and `packages/mobile/src/lib`, UI stores and sidebar tests one file at a time, `bun run typecheck`, `bun run build:ui`. Lint through a config copy (`handoff.md`). Compare every failure with `main`.
- [x] **Step 2:** One backend, desktop UI and phone at the same time. Each state must match on both, with the same order and the dots agreeing: a chat asks for approval; it is answered on the phone; a chat finishes unseen; it is viewed on desktop; a quiet CLI session, which must appear on neither.
- [x] **Step 3:** Restart the backend the way an app update does, with one finished unseen chat: it is still listed, with its old time.
- [x] **Step 4:** The new apps against a backend from `main`: rows without times, no errors, and a finished chat leaves the list when viewed.
- [x] **Step 5:** Neon reviews the whole branch diff (Neon replaced Sol, see `chain.md`). Verify each finding against the code, and fix the confirmed ones with a failing test first.
- [x] **Step 6:** Clean up simulators, builds and sandbox folders. Update `handoff.md`, TSK-65 (log, handoff, In review) and the memory index. Merging, pushing, the version bump and TestFlight wait for the owner.
