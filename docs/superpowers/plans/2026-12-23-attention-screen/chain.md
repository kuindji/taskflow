# Chain protocol: attention screen

The owner approved the plan on 2026-12-23: Claude implements, "Neon" reviews, one section per fresh Taskflow session.

- **Implementer:** Claude Opus. The session writes the code itself.
- **Reviewer:** "Neon". Which model or tool that is isn't known yet: nothing on this machine has that name. Don't use another reviewer in its place. Ask the owner, then write the command here.
- **Where:** this worktree, branch `task/implement-the-attention-screen`. Never `cd` to the main checkout. Never use bare `git stash`.

## Every session

1. Read `handoff.md`, the index (`../2026-12-23-attention-screen.md`), then your section and the parts of the spec it covers.
2. Do only the section under **Next step**, tests first.
3. Run the section's checks. Run independent test files, the typecheck and lint at the same time in one call.
4. Have the section's commits reviewed: the diff, the spec, the section file and the Global Constraints; P1 and P2 only, with file and line. Verify each finding against the code, fix the confirmed ones with a failing test first, and review again until no confirmed P1 or P2 is left.
5. Commit without trailers. Never push, bump the version or upload.
6. Update and commit `handoff.md`. Log commits in Taskflow and TSK-65.
7. Chain on, unless you stopped at a gate, then close this session:

   ```bash
   taskflow-cli agent run claude --model opus --label "Attention · S<N>" \
     --prompt "Continue TSK-65. Follow docs/superpowers/plans/2026-12-23-attention-screen/chain.md: read handoff.md and do only the section under Next step."
   ```

## Gates: stop and tell the owner

- The reviewer isn't known or can't run.
- Something needs a spec change, or a check fails for reasons outside the section.
- End of Section 4: the owner tries it.
