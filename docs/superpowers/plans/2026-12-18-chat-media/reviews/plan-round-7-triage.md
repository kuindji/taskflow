# Plan review round 7 (gpt-6.2-sol), 2026-12-18

1 blocker, 4 majors, 1 minor. All accepted.

| # | Finding | Fix |
|---|---|---|
| 1 B | Windows UNC/device paths can trigger SMB during minting | local-only rule by string inspection before any fs call; mapped drives accepted as residual (00-design, s2 test) |
| 2 M | Duplicate upload POST can clean up the winner | reservation `reserved → receiving` transition; duplicates 409 before disk (s4) |
| 3 M | Removed drafts hold pending slots for 24 h | `ATTACHMENT_DISCARD`; drafts call it on remove/dispose (s1, s4, s4b) |
| 4 M | Link-only local image never reaches the viewer | `whenReady` takes a temporary retain; failed slots settle with null (s4b, s9) |
| 5 M | ACP delayed Kimi dispatch skips images; context injection | one content builder for both `session/prompt` calls (s4) |
| 6 m | Link slot would replace linked thumbnails | link slot left unclaimed; `onLinkPress` handles the destination (s8) |
