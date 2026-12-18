# Section 4 review triage

Sol (`gpt-6.2-sol`, prompted review of 76a1ead2, 27d50e96 via a diff file, no web search). The first run, which named pairing/authorization checks as a focus, was cut off by OpenAI's content filter and wrote no report; the rerun framed as a feature correctness review completed. Two further findings came from the automated security review of 76a1ead2 (A, B). No blockers. Each accepted fix starts from a test that failed on the reviewed code (Opus subagent, checked by me).

| # | Finding | Verdict | Action |
|---|---|---|---|
| M1 | Mobile eligibility checked before the queue: a move to master while publication waits still publishes; claim promotes files after a mobile prompt lost access | Publication: confirmed. Claim: declined | Publication checks `mobileEligibleSync` inside the queue with pairing and generation. Claim unchanged: promoted files of a refused prompt stay in that session's store and expose nothing; dispatch is still refused by the manager's final check |
| M2 | Codex: an early echo matching some image paths, or no match plus `turn/completed` before the reply, left the user item with part or none of the attachments | Confirmed | The `turn/start` reply upserts the full list; turn cleanup keeps the user item until the reply |
| M3 | A claim batch could promote A then fail on B discarded while it waited | Confirmed | All batch locks taken (sorted) across validation and promotion; discard/sweep mutate a ready upload only under its lock |
| M4 | A torn `att/*.json` from an interrupted copy made a successful claim unreadable | Confirmed | Manifest written as `-tmp.json` then renamed; an invalid one is replaced before the body moves |
| m1 | A throwing eligibility lookup left an upload `publishing` forever | Confirmed | Normal cleanup, then rethrow |
| m2 | Discard of a receiving upload released its bytes while the writer still held the part | Confirmed | The attempt releases after closing and unlinking |
| m3 | Upload POSTs bypassed the 32-stream limit | Confirmed | Shared limiter, 503 when full |
| A | Discard released manifest bytes that were never reserved | Confirmed | Uploads published in-process release `sizeBytes`; recovered ones the actual file sizes |
| B | Upload expiry not enforced while the body streams | Confirmed | Deadline timer + per-chunk check; sweep aborts expired `receiving` uploads |
| t1 | ">10 attachments" test used one id 11 times | Confirmed (test only) | 11 distinct ids |

Leftovers (accepted): a `-tmp.json` left by a crash mid-rename stays until the session is deleted; if `turn/start` fails after its turn completed, that user item stays in the Codex driver cache until the next full clear.
