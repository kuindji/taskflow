# Chain protocol: menu, dialog and button polish

One section per fresh Taskflow session, so each keeps a small context. Claude implements, Sol reviews. No owner approval is needed between sections.

## Every session

1. Read `handoff.md`, then the index (`../2026-12-22-menu-dialog-button-polish.md`), your section, and the spec's Look, Motion and Constraints parts.
2. Do only the section under **Next step**. Record `git rev-parse HEAD` first: that is your review base. The tree should be clean.
3. Implement the section task by task, committing as it says. No `Co-Authored-By` or other trailers. Never push, merge or bump the version.
4. Review the section's commits with Sol (below). Check every finding against the code yourself. Fix the confirmed ones, with a failing test first where one is possible, and review again until no confirmed P1 or P2 is left. After five rounds, stop and report.
5. Update `handoff.md`: status, commits, deviations, facts the next section needs, **Next step**. Commit it. Log each commit with `taskflow-cli log commit "<text>" --hash <hash>` and edited files with `taskflow-cli log file "<path>"`.
6. Chain on, unless you stopped at a gate:

   ```bash
   taskflow-cli agent run claude --task 43549c14-fab8-4016-bc14-f50ec154f9da --model opus \
     --label "Polish · S<N>" \
     --prompt "Continue TSK-54. Follow docs/superpowers/plans/2026-12-22-menu-dialog-button-polish/chain.md: read handoff.md and do only the section under Next step."
   ```

   Effort and permissions come from the owner's Settings, so don't pass them. Check that it returned a session, then run `taskflow-cli session close`.

## Review with Sol

Put the diff (`git diff <base>..HEAD`), the prompt and the reports in a `mktemp -d` folder. The prompt names the diff file, the spec, the section file and the index's Global constraints and Review focus. It asks for P1 and P2 problems with file and line, says the approved look is not up for debate, and forbids edits, network calls and running agent CLIs.

```bash
codex exec -m gpt-6.2-sol -s read-only -C "$PWD" --add-dir "$ART" -o "$ART/report.md" - < "$ART/prompt.md" > "$ART/log" 2>&1
```

Run it in the background, with no effort flag. An empty report means the run failed, not that the code is clean.

## Gates: stop, write it in the handoff, tell the owner, don't chain

- The spec needs a change the owner would notice.
- A check fails for reasons outside the section.
- End of Section 4: the owner tries it. Merging, version bump and push are theirs to ask for.
