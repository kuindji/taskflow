# Handoff: server scan

Keep this short: it is the only state carried between sessions.

## Next step

Section 1: `01-scan.md` (Tasks 1 to 4).

## Status

| # | Section | Status | Commits |
|---|---|---|---|
| 1 | Reading and judging processes | not started | |
| 2 | Removing registration | not started | |
| 3 | Service, wiring and popover | not started | |
| 4 | Check on real agents | not started | |

Base commit for the final review: `d3e77a0b19f96ffe9bf3dfce2fa4e459f02c5b4c`. Other work lands on `main` in between, so review the commits listed above, not the plain range.

## Facts

- The plan had two Opus review rounds. The edits after round 2 were not reviewed again, so look at the launcher rules and their fixtures with care.
- Between Sections 2 and 3 the popover is empty and a chat with a server says "Waiting". Don't release in between.
- Agents running under the installed app still get the old prompt and register servers. That goes on until the owner installs a new version, and is no bug.

## Deviations

None yet.
