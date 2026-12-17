# Third-Party Licenses

This document lists third-party open-source code adapted into Taskflow and distributed with the application.

The mobile app shows the t3code and JetBrains Mono entries below, plus the license of every package in its production dependency closure, under Machines → Open source licenses. Regenerate that list (`packages/mobile/src/generated/licenses.json`) with `bun packages/mobile/scripts/gen-licenses.ts` after changing the app's dependencies or this file.

---

## t3code

- **Source:** https://github.com/pingdotgg/t3code
- **Commit:** `33ee8713bd5d177395588e7016f64c027e4b4c8c`
- **Adapted files:**
  - `packages/backend/src/services/sdk/claude-executable.ts` (adapted from `apps/server/src/provider/Layers/ClaudeExecutable.ts`)
  - `packages/backend/src/services/tailscale-serve.ts` (adapted from `packages/tailscale/src/tailscale.ts`)
  - `packages/ui/src/lib/qr-svg.ts` (adapted from `packages/shared/src/qrCode.ts` and `apps/web/src/components/ui/qr-code.tsx`, which vendor Project Nayuki's MIT QR Code generator)
  - `packages/session-ui/src/markdown/markdownFragments.ts` (adapted from `apps/web/src/components/chat/markdownFragments.ts` and `markdownHast.logic.ts`)
  - `packages/session-ui/src/markdown/headingSlug.ts` (adapted from `apps/web/src/components/chat/markdownFragments.ts`)
  - `packages/session-ui/src/markdown/markdownStreamBlocks.ts` (adapted from `apps/web/src/components/chat/markdownStreamBlocks.ts`)
  - `packages/session-ui/src/components/WorkLog.tsx` (adapted from `apps/web/src/components/chat/WorkLog.tsx`)
  - `packages/session-ui/src/components/DiffStatLabel.tsx` (adapted from `apps/web/src/components/chat/DiffStatLabel.tsx`)
  - `packages/session-ui/src/components/CommandOutputPanel.tsx` (adapted from `apps/web/src/components/chat/CommandOutputPanel.tsx`)
  - `packages/session-ui/src/components/FileReadResult.tsx` (adapted from `apps/web/src/components/chat/FileReadResult.tsx`)
  - `packages/session-ui/src/components/FileSearchResults.tsx` (adapted from `apps/web/src/components/chat/FileSearchResults.tsx`)
  - `packages/session-ui/src/components/SdkPendingApprovalCard.tsx` (adapted from `apps/web/src/components/chat/ComposerPendingApprovalActions.tsx`)
  - `packages/session-ui/src/components/SdkPendingUserInputCard.tsx` (adapted from `apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx`)
  - `packages/session-ui/src/components/SdkProposedPlanCard.tsx` (adapted from `apps/web/src/components/chat/ProposedPlanCard.tsx`)
- **Commit:** `8f52da1d59d9f786251ff0bb2812e632a41fcfde` (the native app)
- **Ported files:**
  - `packages/mobile/modules/taskflow-websocket/ios/TaskflowWebSocketModule.swift` and `TaskflowWebSocket.podspec` (from `apps/mobile/modules/t3-web-socket/ios/`)
  - `packages/mobile/modules/taskflow-background-grace/ios/TaskflowBackgroundGraceSubscriber.swift` (from `apps/mobile/modules/t3-native-controls/ios/T3BackgroundGraceSubscriber.swift`) and `TaskflowBackgroundGrace.podspec` (from `T3NativeControls.podspec`)
  - `packages/mobile/src/lib/websocket-events.ts` (adapted from `apps/mobile/src/native/nativeWebSocket.ios.ts`)
  - `packages/mobile/src/lib/app-state-wakeups.ts` (adapted from `apps/mobile/src/connection/app-state-wakeups.ts`)

```text
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Project Nayuki QR Code generator library

- **Source:** https://www.nayuki.io/page/qr-code-generator-library
- **Adapted files:**
  - `packages/ui/src/lib/qr-svg.ts` (via t3code `packages/shared/src/qrCode.ts`)

```text
MIT License

Copyright (c) Project Nayuki.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:
- The above copyright notice and this permission notice shall be included in
  all copies or substantial portions of the Software.
- The Software is provided "as is", without warranty of any kind, express or
  implied, including but not limited to the warranties of merchantability,
  fitness for a particular purpose and noninfringement. In no event shall the
  authors or copyright holders be liable for any claim, damages or other
  liability, whether in an action of contract, tort or otherwise, arising from,
  out of or in connection with the Software or the use or other dealings in the
  Software.
```

---

## JetBrains Mono

- **Source:** https://github.com/JetBrains/JetBrainsMono (release v2.304)
- **License:** SIL Open Font License 1.1, full text in `packages/mobile/assets/fonts/OFL.txt`
- **Bundled files:**
  - `packages/mobile/assets/fonts/JetBrainsMono-Regular.ttf`
  - `packages/mobile/assets/fonts/JetBrainsMono-Bold.ttf`

Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

---

## react-native-enriched-markdown (t3code fork)

- **Source:** https://github.com/pingdotgg/enriched-markdown (fork of https://github.com/software-mansion/enriched-markdown), commit `cc403e259d7b68e8135d408f177ddb2be1510387`, packed by t3code at `pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde`
- **Bundled file:** `packages/mobile/deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz` (fork record in `react-native-enriched-markdown.t3-fork.json`)
- **License:** MIT, full text in `packages/mobile/deps/react-native-enriched-markdown.LICENSE`
- **Vendored code inside the package, compiled into the app:**
  - `cpp/enrmrkd/` is MD4C (https://github.com/mity/md4c), MIT, Copyright (c) 2016-2026 Martin Mitáš; the notice is in each file's header.
  - `cpp/repair/` ports Vercel's remend, Apache-2.0, Copyright 2023 Vercel, Inc.; the notice is in `cpp/repair/LICENSE.remend`.
  - The app's licenses screen shows both.

Copyright (c) 2025 Software Mansion
