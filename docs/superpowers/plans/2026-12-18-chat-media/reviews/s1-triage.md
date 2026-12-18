# Section 1 review triage

Sol (`gpt-6.2-sol`, prompted review of b652f270, bbce90dc, 2eea0a4d) plus the automated security review of 2eea0a4d.

| # | Finding | Verdict | Action |
|---|---|---|---|
| 1 | Major: a literal `%` stops the escapes beside it decoding (`/tmp/100% done/shot%231%3F.png` kept `%23`, `%3F`); same in `mediaMimeType` | Confirmed | Fixed: shared `decodeUriPath` (quotes stray `%`, then decodes) in `media-kind.ts`, used by both; test added |
| 2 | Minor: `img%3Av2.png` blocked as a scheme | Confirmed | Fixed: the scheme check reads the undecoded path; test added |
| 3 | Minor: `data:text/plain,notes.png` classified as image | Confirmed | Fixed: a `data:` URL without a media header is null; test added |
| 4 | Minor: `.webm-audio` dropped from t3's audio table | Confirmed | Fixed: restored with the `-` in the extension pattern |
| 5 | Minor: JPEG SOF / WebP VP8L readers can read past a declared segment length (inside the buffer) | Real, harmless | Declined: same as upstream t3, reads stay inside the buffer, sizes are layout hints only |
| 6 | Security (automated): `//host/x` stays "direct"; in the packaged desktop renderer (`file://`) it resolves to a UNC path (NTLM leak) | Confirmed in principle | Fixed: the classifier rewrites `//…` to `https://…` (the plan's "clients prefix https:", done once at the source); test updated |

Sol judged the deliberate deviations sound: `isMediaLinkTarget` uses `mediaKindFromUrl` for direct URLs, UNC and `file://host` blocked, `MediaKind` unexported, `imageInput` on `SdkSessionSnapshot`.
