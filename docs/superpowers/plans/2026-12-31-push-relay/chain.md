# Chain protocol: push relay

One section per fresh session, so each keeps a small context.

1. Read `handoff.md`, the index (`../2026-12-31-push-relay.md`), your section, and the parts of the spec it names. Read `~/.agents/ANNOUNCEMENTS.md`.
2. Do only the section under **Next step**. Record `git rev-parse HEAD` and `git status --short` first. Work on `main`; other agents may too, so stage by file name and never touch changes you didn't make.
3. Work test first, task by task, and commit as the section says, without trailers. Before each commit read the staged diff for secrets.
4. When the section is done, get its commits reviewed with the `agent-review` skill, at level 2 for Sections 1 and 2 and level 1 for the rest. Alternate between Codex and Neon by their usage. Check each finding against the code. Review again only after fixing a confirmed blocking one; after three rounds of `Changes required`, stop and ask the owner.
5. Update `handoff.md` (done, commits, facts, deviations, **Next step**) and commit it. Log commits in TaskTray TSK-118.
6. Delete build output and temporary files. Never push, deploy, bump the version or upload to TestFlight without the owner's word.
7. Start the next session unless you are at a gate:

   ```bash
   taskflow-cli agent run claude --model opus --label "Relay · S<N>" \
     --prompt "Continue TSK-118. Follow docs/superpowers/plans/2026-12-31-push-relay/chain.md: read handoff.md and do only the section under Next step."
   ```

   Check that it returned a session, then close your own with `taskflow-cli session close`.

Stop and report when something needs a change to the spec, or at a **Gate** in Section 6.
