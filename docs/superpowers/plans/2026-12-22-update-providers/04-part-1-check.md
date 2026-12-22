# Section 4: Part 1 check

Uses the sandbox recipe in the handoff for everything that installs or updates.

- [ ] **Step 1: Real updates.** Start a sandboxed backend whose `PATH` holds throwaway older installs of Codex, OpenCode, Claude and Kimi (native). Update each through the UI, then **Update all** with two outdated at once. Each row ends `Updated to …` and `--version` agrees. Install the older versions in parallel.
- [ ] **Step 2: Interruptions.** Kill the backend during an update and start it again: the installer finishes, the row shows `Updating…` and then clears. Quit through the normal shutdown during another: same result.
- [ ] **Step 3: Blocked.** Pi 0.74.2 on Node 22.14.0 shows the Node reason and no icon by itself. Then the same Pi on a throwaway Node of at least 22.19 updates through the UI, is detected again, and starts a session.
- [ ] **Step 4: Antigravity.** No older build was at hand on 2026-12-22. If t3code's manifest history or the storage bucket offers one, test it like the others; otherwise record in the handoff that `agy update` was only seen answering "already on the latest version".
- [ ] **Step 5: Newer majors with Taskflow.** With the updated Pi 1.x and Kimi 2.x: list models, start a CLI session, and for Kimi start an SDK session and send one prompt. If a sign-in is needed, ask the owner; do not copy credentials. Fix small breakages here with a test each. Anything larger: describe it in the handoff and stop for the owner before release.
- [ ] **Step 6: Review.** Codex reviews the diff of Sections 1–3 (`-m gpt-6.2-sol`, read-only) with the spec and this plan. Verify each finding, fix the real ones, then commit.
- [ ] **Step 7:** Delete the throwaway installs. Update the handoff and TSK-28.
