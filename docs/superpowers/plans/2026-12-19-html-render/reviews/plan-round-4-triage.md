# Plan review round 4: triage

Report: `plan-round-4.md` (Neon). 0 blockers, 2 majors, 2 minors. All four confirmed by Opus against the code (`SessionMedia` has no viewer state, `media-context.ts:14-31`, `MediaContext.tsx:79-91`; t3code `isHtmlRenderImageSource` takes http(s) and untyped data:, `htmlRender.ts:361-369`; `index.ts` builds `mediaAccess` at ~:435, after `createSessionLifecycle` at ~:342; `WebSocketProvider.test.tsx:74-78` exact `toEqual`).

| # | Verdict | Fold |
|---|---|---|
| M1 `imageOpen` has no source | confirmed | s5: optional `SessionMedia.viewerOpen` set by `SdkMediaProvider` (false with an `openViewerOverride`); `HtmlRenderDocument` passes it as `imageOpen`. Phone leaves it unset. Test added to Task 5.2. |
| M2 image request scheme rule | confirmed | s1: `readHtmlRenderImageRequest` accepts only `data:image/<subtype>` (deviation from t3code, which also takes http(s) and generic data:), with tests. |
| m1 unused service in Section 2 | confirmed | s2 no longer touches `index.ts`; `baseline-theme.ts` module instead. s3 builds the service after `mediaStore` (~:145) with a shared forbidden-roots constant, before `createSessionLifecycle`. |
| m2 `WebSocketProvider.test.tsx` exact media equality | confirmed | s1 Task 1.1 updates it with `htmlRenderSupported`. |

No confirmed blocker or major remains after this fold except these two majors, which are fixed here; their fixes are local (one optional field, one stricter reader) and touch no other section's contract.
