# Section 7 review triage

Base `733df759`. Reviews: `s7-review-<k>.md`.

## Round 1

| # | Sev | Finding | Verdict | Fix |
|---|---|---|---|---|
| 1 | P2 | The banner renders under native `pageSheet` modals (New Task, New Session): haptic but no tappable banner | **Confirmed** (both sheets are RN `Modal`s presented above the root view) | Banner renders in `FullWindowOverlay` (react-native-screens, its own window); every tap posts a `workspaceTarget`, and `HomeSplit` closes both sheets first (`reveal: false` when the iPhone opens the session screen itself) |
| 2 | P2 | Vendored native markdown code (md4c in `cpp/enrmrkd`, remend port in `cpp/repair`) lacks its notices | **Confirmed** (headers name Martin Mitáš; `LICENSE.remend` is Apache-2.0, Vercel) | `gen-licenses.ts` adds both entries from the installed package; `THIRD_PARTY_LICENSES.md` lists them |
| 3 | P2 | A CLI terminal redraw (`source: "activity"`, `working`) after the hook's `attention` cancels the waiting alert, and the settle check reads the store's activity status | **Confirmed** (onStatus cancelled on any non-attention status) | Activity statuses are ignored by the detector; the settle check uses the hook status for CLI sessions. Tests: redraw keeps the alert, hook `working` still cancels it |
| 4 | P3 | Exit alert for a project session whose workspace left the sidebar: the tap pops the stack and then does nothing | **Confirmed** | `findWorkspace` moved to `sidebar-model`; the tap checks the destination first and says "That workspace is no longer in the sidebar" |
| 5 | P3 | An interrupted swipe-out animation's completion clears the replacement banner | **Confirmed** (`start` callback ran on `finished: false`) | Dismiss only when `finished`, and only the alert id that was showing |
