# Third-Party Licenses

This document lists third-party open-source code adapted into Taskflow and distributed with the application.

The mobile app shows the t3code, JetBrains Mono, and Rubik entries below, plus the license of every package in its production dependency closure, under Settings → Open source licenses. Regenerate that list (`packages/mobile/src/generated/licenses.json`) with `bun packages/mobile/scripts/gen-licenses.ts` after changing the app's dependencies or this file.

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
  - `packages/backend/src/services/sdk/acp-protocol.ts` (adapted from `packages/effect-acp/src/compat.ts`, `packages/effect-acp/src/client.ts`, `packages/provider-acp/src/server/sessionConfig.ts` and `runtimeModel.ts`)
  - `packages/backend/src/services/sdk/acp-elicitation.ts` (adapted from `packages/provider-acp/src/server/elicitationForm.ts`)
  - `packages/backend/src/services/sdk/workspace-guard.ts` (adapted from `packages/provider-acp/src/server/clientPolicy.ts`)
- **Commit:** `32ecd71726fee16f335484c1f95cbce126d461f6` (desktop, git and remote helpers)
- **Adapted files:**
  - `electron/src/update-machine.ts` (`reduceDesktopUpdateState`, adapted from `apps/desktop/src/updates/updateMachine.ts`)
  - `packages/backend/src/services/editor-resolver.ts` (the editor bundle names, from `packages/shared/src/editor.ts`)
  - `packages/backend/src/services/git-pr.ts` (adapted from `packages/source-control-gitlab/src/server/gitLabMergeRequests.ts` and `GitLabCli.ts`)
  - `packages/backend/src/services/git-worktree.ts` (`removeWorktree`, adapted from `apps/server/src/vcs/worktreeRemoval.ts`)
  - `packages/backend/src/services/worktree-removal.ts` (adapted from `apps/server/src/vcs/worktreeRemoval.ts`)
  - `packages/shared/src/remote/tunnel-args.ts` (the SSH tunnel options, from `packages/ssh/src/tunnel.ts`)
  - `packages/shared/src/utils/pi-thinking.ts` (adapted from `packages/provider-pi/src/server/thinkingCapabilities.ts`)
- **Commit:** `8f52da1d59d9f786251ff0bb2812e632a41fcfde` (the native app)
- **Ported files:**
  - `packages/mobile/modules/taskflow-websocket/ios/TaskflowWebSocketModule.swift` and `TaskflowWebSocket.podspec` (from `apps/mobile/modules/t3-web-socket/ios/`)
  - `packages/mobile/modules/taskflow-background-grace/ios/TaskflowBackgroundGraceSubscriber.swift` (from `apps/mobile/modules/t3-native-controls/ios/T3BackgroundGraceSubscriber.swift`) and `TaskflowBackgroundGrace.podspec` (from `T3NativeControls.podspec`)
  - `packages/mobile/src/lib/websocket-events.ts` (adapted from `apps/mobile/src/native/nativeWebSocket.ios.ts`)
  - `packages/mobile/src/lib/app-state-wakeups.ts` (adapted from `apps/mobile/src/connection/app-state-wakeups.ts`)
- **Commit:** `9fee7d719e` (chat media)
- **Ported files:**
  - `packages/shared/src/utils/media-kind.ts` (from `packages/shared/src/mediaPreview.ts`, `video.ts`, `image.ts` and `imageDimensions.ts`)
  - `packages/shared/src/utils/markdown-media.ts` (from `packages/shared/src/markdownLinks.ts`, `fileLinks.ts` and `path.ts`)
  - `packages/backend/src/services/media/media-access.ts` (adapted from `apps/server/src/assets/AssetAccess.ts`)
  - `packages/backend/src/api/routes/media-routes.ts` (adapted from `apps/server/src/http.ts`, `httpConditional.ts` and `assets/MediaFile.ts`)
  - `packages/backend/src/services/media/payload-signer.ts` (adapted from `apps/server/src/auth/PayloadSigner.ts`)
  - `packages/backend/src/services/media/open-media-file.ts` (adapted from `apps/server/src/assets/MediaFile.ts`)
  - `packages/backend/src/services/media/tool-images.ts` (tool-result image blocks, from `packages/shared/src/toolOutput.ts`)
  - `packages/backend/src/services/media/attachments.ts` (adapted from `apps/server/src/assets/AttachmentUpload.ts` and `attachmentStore.ts`)
  - `packages/session-ui/src/media/media-url-cache.ts` (adapted from `packages/client-runtime/src/state/assets.ts` and `assetUrlMinter.ts`)
  - `packages/session-ui/src/media/attachment-drafts.ts` (adapted from `packages/client-runtime/src/state/attachments.ts`)
  - `packages/session-ui/src/media/media-items.ts` (adapted from `apps/mobile/src/lib/filePreviewGallery.ts`, `markdownImageSources.ts` and `features/threads/messageImageGallery.ts`)
  - `packages/session-ui/src/media/lone-image-frame.ts` (`loneImageFrameSize`, from `apps/web/src/components/chat/TimelineUserMessageRow.logic.ts`; `collageCellFrame`, the collage grid of `apps/web/src/components/chat/TimelineUserMessageRow.tsx`)
  - `packages/session-ui/src/media/ChatImage.tsx` (adapted from `apps/web/src/components/chat/ChatMarkdownMedia.tsx`)
  - `packages/session-ui/src/media/ChatThumbnail.tsx` (adapted from `apps/web/src/components/chat/ChatMarkdownMedia.tsx`)
  - `packages/session-ui/src/media/ChatVideo.tsx` (adapted from `apps/web/src/components/media/MediaVideoPlayer.tsx`)
  - `packages/session-ui/src/media/work-group-media.ts` (adapted from `apps/web/src/components/chat/MessagesTimeline.logic.ts`)
  - `packages/session-ui/src/media/ZoomableImage.tsx` and `zoom-math.ts` (adapted from `apps/web/src/components/chat/ZoomableImage.tsx`)
  - `packages/session-ui/src/media/MediaLightbox.tsx` (adapted from `apps/web/src/components/chat/ExpandedImageDialog.tsx`)
  - `packages/session-ui/src/media/MediaActions.tsx` (adapted from `apps/web/src/components/media/MediaActions.tsx`)
  - `packages/session-ui/src/media/media-download.ts` (adapted from `apps/web/src/components/media/mediaContent.ts`)
  - `packages/session-ui/src/media/ComposerAttachmentStrip.tsx` (adapted from `apps/web/src/components/chat/ComposerAttachmentStrip.tsx`)
  - `packages/session-ui/src/media/image-downscale.ts` (adapted from `apps/web/src/lib/imageCompression.ts`)
  - `packages/session-ui/src/media/downscale-size.ts` (the size cap and JPEG quality, from `apps/web/src/lib/imageCompression.ts`)
  - `packages/session-ui/src/media/composer-attachments.ts` (blurred-composer paste routing, adapted from `apps/web/src/components/chat/usePasteToFocusComposer.ts`)
  - `packages/session-ui/src/components/SdkTimeline.tsx` (the user-message image collage, from `apps/web/src/components/chat/TimelineUserMessageRow.tsx`)
  - `packages/backend/src/services/sdk/codex-driver.ts` (the image data-URL pattern, from `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`)
  - `packages/mobile/src/session/media/ChatImage.tsx` (adapted from `apps/mobile/src/features/threads/ThreadMarkdownImage.tsx`)
  - `packages/mobile/src/session/media/ChatVideo.tsx` (adapted from `apps/mobile/src/components/MediaVideoPlayer.tsx`)
  - `packages/mobile/src/session/UserTurn.tsx` (the attachment collage, from `apps/mobile/src/features/threads/ThreadFeed.tsx` `UserMessageMedia`)
  - `packages/mobile/modules/taskflow-media-viewer/ios/TaskflowImageViewer.swift` (adapted from `apps/mobile/modules/t3-native-controls/ios/T3NativeImageViewer.swift`)
  - `packages/mobile/modules/taskflow-media-viewer/ios/TaskflowFilePresentation.swift` (adapted from `apps/mobile/modules/t3-native-controls/ios/T3NativeFilePresentation.swift`)
  - `packages/mobile/modules/taskflow-media-viewer/ios/TaskflowPresentation.swift` (from `apps/mobile/modules/t3-native-controls/ios/T3NativePresentation.swift`)
  - `packages/mobile/modules/taskflow-media-viewer/ios/TaskflowVideoPresentation.swift` (from `apps/mobile/modules/t3-native-controls/ios/T3NativeVideoPresentation.swift`)
  - `packages/mobile/modules/taskflow-media-viewer/ios/TaskflowMediaViewerModule.swift` (the viewer functions, from `apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift`)
  - `packages/mobile/src/native/media-viewer.ts` (the viewer half of the native module's JavaScript interface, from `apps/mobile/modules/t3-native-controls`)
  - `packages/mobile/src/lib/viewer-items.ts` (adapted from `apps/mobile/src/lib/filePreviewGallery.ts`)
  - `packages/mobile/src/session/media/MediaViewerSession.ts` (adapted from `apps/mobile/src/components/ui/FilePreviewSession.tsx` and `FilePreviewModal.tsx`)
  - `packages/mobile/src/session/media/media-actions.ts` (adapted from `apps/mobile/src/state/mediaActions.ts` and `lib/saveToMediaLibrary.ts`)
  - `packages/mobile/src/native/attachment-upload.ts` (adapted from `apps/mobile/src/lib/attachmentUpload.ts` `uploadFileBytes`)
  - `packages/mobile/src/lib/composer-images.ts` (adapted from `apps/mobile/src/lib/composerImages.ts` and `composerImageFit.ts`)
  - `packages/mobile/src/native/composer-image-deps.ts` (adapted from `apps/mobile/src/lib/composerImageFit.ts`)
  - `packages/mobile/src/session/media/ComposerAttachments.tsx` (adapted from `apps/mobile/src/components/ComposerAttachmentStrip.tsx`)
- **Commit:** `fadb18476218cbc5b8c9d9b9cf0d0000accdb1ae` (usage limits and the tab bar)
- **Adapted files:**
  - `packages/backend/src/services/usage-limits/claude-reader.ts` (adapted from `apps/server/src/provider/ClaudeProvider.ts` and `claudeUsageLimits.ts`)
  - `packages/backend/src/services/usage-limits/codex-reader.ts` (adapted from `apps/server/src/provider/codexUsageLimits.ts`)
  - `packages/backend/src/services/usage-limits/antigravity-reader.ts` (adapted from `apps/server/src/provider/antigravityUsageLimits.ts`)
  - `packages/mobile/modules/taskflow-tab-bar/ios/TaskflowTabBarView.swift` (adapted from `apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift`)
  - `packages/mobile/modules/taskflow-tab-bar/ios/TaskflowTabBarModule.swift` (the tab bar's view definition, from `apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift`)
- **Commit:** `9b5a8d8c6ef00f06512358235f32dc091738a057` (the terminal view)
- **Ported files:**
  - `packages/mobile/modules/taskflow-terminal/ios/TaskflowTerminalView.swift`, `TaskflowTerminalModule.swift`, `VTTerminalViewport.swift` and `TerminalTextSelectionViewController.swift` (from `apps/mobile/modules/t3-terminal/ios/`)
  - `packages/mobile/modules/taskflow-terminal/ios/TaskflowTerminal.podspec` (from `apps/mobile/modules/t3-terminal/T3TerminalNative.podspec`)
  - `packages/mobile/scripts/fetch-ghostty.ts` (from `apps/mobile/modules/t3-terminal/scripts/vendor-libghostty-vt-ios.sh`)
  - `packages/mobile/src/native/terminal-view.tsx` (adapted from `apps/mobile/src/features/terminal/NativeTerminalSurface.tsx` and `nativeTerminalModule.ts`)
  - `packages/mobile/src/lib/terminal-input.ts` (from `packages/client-runtime/src/mobileTerminalInput.ts`)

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

## t3code HTML render (6e8a3394)

- **Source:** https://github.com/pingdotgg/t3code
- **Commit:** `6e8a33948e2caf4963a86deb9288781371fac866`
- **Adapted files:**
  - `packages/backend/src/services/html-render/headless-chrome.ts` (from `apps/server/src/htmlRender/headlessChrome.ts`)
  - `packages/shared/src/utils/html-render/constants.ts` (from `packages/shared/src/htmlRender.ts`)
  - `packages/shared/src/utils/html-render/reference.ts` (from `packages/shared/src/htmlRender.ts`)
  - `packages/shared/src/utils/html-render/theme.ts` (from `packages/shared/src/htmlRender.ts`)
  - `packages/shared/src/utils/html-render/bootstrap.ts` (from `packages/shared/src/htmlRender.ts`)
  - `packages/shared/src/utils/html-render/protocol.ts` (from `packages/shared/src/htmlRender.ts and htmlRender/protocol.ts`)
  - `packages/shared/src/utils/html-render/assets.generated.ts` (from `packages/shared/src/htmlRender/assets.generated.ts`)
  - `scripts/generate-html-render.ts` (from `scripts/generate-html-render.ts`)
  - `packages/shared/src/utils/html-render/assets/bootstrap.js` (from `packages/shared/src/htmlRender/bootstrap.js`)
  - `packages/shared/src/utils/html-render/assets/base.css` (from `packages/shared/src/htmlRender/base.css`)
  - `packages/shared/src/utils/html-render/assets/escape.js` (from `packages/shared/src/htmlRender/escape.js`)
  - `packages/shared/src/utils/html-render/assets/scroll-into-view.js` (from `packages/shared/src/htmlRender/scrollIntoView.js`)
  - `packages/shared/src/utils/html-render/assets/open-image.js` (from `packages/shared/src/htmlRender/openImage.js`)
  - `packages/shared/src/utils/html-render/assets/native-open-image.js` (from `packages/shared/src/htmlRender/nativeOpenImage.js`)

  - `packages/backend/src/services/html-render/preview-browser.ts` (from `apps/server/src/preview/PreviewBrowser.ts`)
  - `packages/backend/src/services/html-render/public-proxy.ts` (from `apps/server/src/htmlRender/publicProxy.ts`)
  - `packages/backend/src/services/html-render/zip-archive.ts` (from `apps/server/src/zipArchive.ts`)
  - `packages/backend/src/services/html-render/__tests__/public-proxy.test.ts` (from `apps/server/src/htmlRender/publicProxy.test.ts`)

  - `packages/backend/src/services/html-render/page-source.ts` (from `apps/server/src/htmlRender/HtmlRender.ts`)
  - `packages/backend/src/services/html-render/viewport-units.ts` (from `apps/server/src/htmlRender/HtmlRender.ts`)
  - `packages/backend/src/services/html-render/inline-images.ts` (from `apps/server/src/htmlRender/HtmlRender.ts`)
  - `packages/backend/src/services/html-render/html-attribute.ts` (from `apps/server/src/project/ProjectFaviconResolver.ts`)

  - `packages/backend/src/services/html-render/render-ledger.ts` (from `packages/provider-core/src/server/McpProviderSessions.ts`)
  - `packages/backend/src/services/mcp/json-rpc.ts` (from `apps/server/src/mcp/McpHttpServer.ts`)
  - `packages/backend/src/services/mcp/html-tools.ts` (from `apps/server/src/mcp/toolkits/html/{tools.ts,handlers.ts}`)
  - `packages/backend/src/services/mcp/stdio-bridge.ts` (from `apps/server/src/mcp/AcpMcpStdioBridge.ts` and `packages/shared/src/mcpResponsePayloads.ts`)
  - `packages/backend/src/services/mcp/self-invocation.ts` (from `apps/server/src/cli/acpMcpBridge.ts`)
  - `packages/backend/src/services/sdk/codex-mcp-elicitation.ts` (from `apps/server/src/provider/CodexMcpElicitation.ts`)
  - `packages/backend/src/services/sdk/claude-driver.ts` (MCP wiring from `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts`)
  - `packages/backend/src/services/sdk/codex-driver.ts` (MCP wiring from `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`)
  - `packages/backend/src/services/sdk/acp-driver.ts` (MCP wiring from `packages/provider-acp/src/server/adapter.ts`)
  - `packages/backend/src/services/html-render/tool-render.ts` (from `packages/provider-acp/src/server/adapter.ts`)
  - `packages/backend/src/services/html-render/html-render-service.ts` (from `apps/server/src/htmlRender/HtmlRender.ts`)

  - `packages/backend/src/api/routes/media-routes.ts` (from `apps/server/src/http.ts`, HTML headers and fullscreen escape)
  - `packages/session-ui/src/html-render/html-render-bridge.ts` (from `apps/web/src/components/files/BrowserDocumentFrame.tsx`)
  - `packages/session-ui/src/html-render/use-html-render-theme.ts` (from `apps/web/src/hooks/useHtmlRenderTheme.ts`)
  - `packages/session-ui/src/html-render/HtmlRenderDocument.tsx` (from `apps/web/src/components/files/BrowserDocumentFrame.tsx`)
  - `packages/session-ui/src/html-render/HtmlRenderFrame.tsx` (from `apps/web/src/components/chat/HtmlRenderFrame.tsx`)
  - `packages/session-ui/src/html-render/HtmlRenderDialog.tsx` (from `apps/web/src/components/chat/HtmlRenderDialog.tsx`)
  - `packages/session-ui/src/html-render/html-render-escape.browser.test.ts` (from `apps/web/src/components/files/BrowserDocumentFrame.browser.test.tsx`)
  - `packages/mobile/src/lib/html-render-theme.ts` (from `apps/mobile/src/lib/htmlRenderTheme.ts`)
  - `packages/mobile/src/session/html-render/web-view-scroll.ts` (from `apps/mobile/src/features/threads/HtmlRenderWebView.tsx`)
  - `packages/mobile/src/session/html-render/HtmlRenderView.tsx` (from `apps/mobile/src/features/threads/HtmlRenderWebView.tsx` and `apps/mobile/src/lib/webViewDecelerationRate.ts`)
  - `packages/mobile/src/session/html-render/HtmlRenderRow.tsx` (from `apps/mobile/src/features/threads/HtmlRenderWebView.tsx`)
  - `packages/mobile/src/session/html-render/HtmlRenderScreen.tsx` (from `apps/mobile/src/features/files/AttachmentDocumentBody.tsx`)
  - `packages/mobile/src/session/ChatFeed.tsx` (`getFixedItemSize` and `getItemType` from `apps/mobile/src/features/threads/ThreadFeed.tsx`)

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

## Rubik

- **Source:** https://github.com/googlefonts/rubik (version 2.300, via `@expo-google-fonts/rubik`)
- **License:** SIL Open Font License 1.1, full text in `packages/mobile/assets/fonts/Rubik-OFL.txt`
- **Bundled files:**
  - `packages/mobile/assets/fonts/Rubik-Regular.ttf`
  - `packages/mobile/assets/fonts/Rubik-Medium.ttf`
  - `packages/mobile/assets/fonts/Rubik-SemiBold.ttf`
  - `packages/mobile/assets/fonts/Rubik-Bold.ttf`

Copyright 2015 The Rubik Project Authors (https://github.com/googlefonts/rubik)

---

## Desktop app fonts

The desktop app carries these in `packages/ui/public/fonts/`, next to the full license texts. The `.woff2` files are the original fonts, only compressed.

- **CaskaydiaCove Nerd Font** and **CaskaydiaCove Nerd Font Mono:** Cascadia Code by Microsoft, patched by Nerd Fonts 3.4.0 (https://github.com/ryanoasis/nerd-fonts). SIL Open Font License 1.1, `CascadiaCode-OFL.txt`
- **JetBrainsMono Nerd Font:** JetBrains Mono 2.304, patched by Nerd Fonts 3.4.0. SIL Open Font License 1.1, `JetBrainsMono-OFL.txt`
- **Rubik:** version 2.300, variable. SIL Open Font License 1.1, `Rubik-OFL.txt`

---

## react-native-enriched-markdown (t3code fork)

- **Source:** https://github.com/pingdotgg/enriched-markdown (fork of https://github.com/software-mansion/enriched-markdown), commit `cc403e259d7b68e8135d408f177ddb2be1510387`, packed by t3code at `pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde`
- **Bundled file:** `packages/mobile/deps/react-native-enriched-markdown-1.2.0-t3.21-cc403e25.tgz` (fork record in `react-native-enriched-markdown.t3-fork.json`)
- **License:** MIT, full text in `packages/mobile/deps/react-native-enriched-markdown.LICENSE`
- **Vendored code inside the package, compiled into the app:**
  - `cpp/enrmrkd/` is MD4C (https://github.com/mity/md4c), MIT, Copyright (c) 2016-2026 Martin Mitáš; the notice is in each file's header.
  - `cpp/repair/` ports Vercel's remend, Apache-2.0, Copyright 2023 Vercel, Inc.; its notice and the license text are under "remend" below.
  - The app's licenses screen shows both.

Copyright (c) 2025 Software Mansion

---

## Native libraries in the iOS app

The iOS app links native libraries no npm manifest lists. React Native's build links its prebuilt `ReactNativeDependencies` framework (glog, double-conversion, SocketRocket, folly, fmt, boost, fast_float) and the Hermes engine, expo-camera links ZXingObjC, and the terminal module links libghostty-vt. So `gen-licenses.ts` reads the notices below. The texts come from the headers in `ios/Pods/ReactNativeDependencies/Headers`, Hermes's pod LICENSE, SocketRocket's upstream LICENSE, and the upstream licences of Ghostty, simdutf, Highway and Wuffs. fast_float (8.0.0, MIT, Apache-2.0 or BSL-1.0 at the user's choice) ships no license header in the framework; its MIT notice is below.

### glog

Copyright (c) 1999, Google Inc. BSD-3-Clause. Version 0.3.5.

```text
Copyright (c) 1999, Google Inc.
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
    * Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### double-conversion

Copyright 2012 the V8 project authors. BSD-3-Clause.

```text
Copyright 2012 the V8 project authors. All rights reserved.
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided
      with the distribution.
    * Neither the name of Google Inc. nor the names of its
      contributors may be used to endorse or promote products derived
      from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### SocketRocket

Copyright (c) 2016-present, Facebook, Inc.; portions Copyright 2012 Square Inc. BSD-3-Clause.

```text
BSD License

For SocketRocket software

Copyright (c) 2016-present, Facebook, Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

 * Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

 * Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

 * Neither the name Facebook nor the names of its contributors may be used to
   endorse or promote products derived from this software without specific
   prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### folly

Copyright (c) Meta Platforms, Inc. and affiliates. Apache-2.0.

```text
Copyright (c) Meta Platforms, Inc. and affiliates.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "{}"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright {yyyy} {name of copyright owner}

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

### fmt

Copyright (c) 2012 - present, Victor Zverovich. MIT with an exception for compiled object code.

```text
Formatting library for C++

Copyright (c) 2012 - present, Victor Zverovich

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

--- Optional exception to the license ---

As an exception, if, as a result of your compiling your source code, portions
of this Software are embedded into a machine-executable object form of such
source code, you may redistribute such embedded portions in such object form
without including the above copyright and permission notices.
```

### boost

Boost Software License 1.0; it asks for no notice in binary distributions.

```text
Boost Software License - Version 1.0. See http://www.boost.org/LICENSE_1_0.txt
```

### Hermes

Copyright (c) Meta Platforms, Inc. and affiliates. MIT. The JavaScript engine (`hermes-engine` pod).

```text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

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

### LLVM (llvh, in Hermes)

Hermes vendors parts of LLVM's support library (`external/llvh`), compiled into the `hermes-engine` binary. Apache-2.0 with LLVM Exceptions; older files are under the legacy University of Illinois/NCSA license, included below.

```text
==============================================================================
The LLVM Project is under the Apache License v2.0 with LLVM Exceptions:
==============================================================================

                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

    TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

    1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

    2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

    3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

    4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

    5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

    6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

    7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

    8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

    9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

    END OF TERMS AND CONDITIONS

    APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

    Copyright [yyyy] [name of copyright owner]

    Licensed under the Apache License, Version 2.0 (the "License");
    you may not use this file except in compliance with the License.
    You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

    Unless required by applicable law or agreed to in writing, software
    distributed under the License is distributed on an "AS IS" BASIS,
    WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
    See the License for the specific language governing permissions and
    limitations under the License.


---- LLVM Exceptions to the Apache 2.0 License ----

As an exception, if, as a result of your compiling your source code, portions
of this Software are embedded into an Object form of such source code, you
may redistribute such embedded portions in such Object form without complying
with the conditions of Sections 4(a), 4(b) and 4(d) of the License.

In addition, if you combine or link compiled forms of this Software with
software that is licensed under the GPLv2 ("Combined Software") and if a
court of competent jurisdiction determines that the patent provision (Section
3), the indemnity provision (Section 9) or other Section of the License
conflicts with the conditions of the GPLv2, you may retroactively and
prospectively choose to deem waived or otherwise exclude such Section(s) of
the License, but only in their entirety and only with respect to the Combined
Software.

==============================================================================
Software from third parties included in the LLVM Project:
==============================================================================
The LLVM Project contains third party software which is under different license
terms. All such code will be identified clearly using at least one of two
mechanisms:
1) It will be in a separate directory tree with its own `LICENSE.txt` or
   `LICENSE` file at the top containing the specific license and restrictions
   which apply to that software, or
2) It will contain specific license and restriction terms at the top of every
   file.

==============================================================================
Legacy LLVM License (https://llvm.org/docs/DeveloperPolicy.html#legacy):
==============================================================================
University of Illinois/NCSA
Open Source License

Copyright (c) 2003-2019 University of Illinois at Urbana-Champaign.
All rights reserved.

Developed by:

    LLVM Team

    University of Illinois at Urbana-Champaign

    http://llvm.org

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal with
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:

    * Redistributions of source code must retain the above copyright notice,
      this list of conditions and the following disclaimers.

    * Redistributions in binary form must reproduce the above copyright notice,
      this list of conditions and the following disclaimers in the
      documentation and/or other materials provided with the distribution.

    * Neither the names of the LLVM Team, University of Illinois at
      Urbana-Champaign, nor the names of its contributors may be used to
      endorse or promote products derived from this Software without specific
      prior written permission.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.  IN NO EVENT SHALL THE
CONTRIBUTORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS WITH THE
SOFTWARE.
```

### dtoa (in Hermes)

David M. Gay's `dtoa.c` (`external/dtoa`), compiled into the `hermes-engine` binary.

```text
The author of this software is David M. Gay.

Copyright (c) 1991, 2000, 2001 by Lucent Technologies.

Permission to use, copy, modify, and distribute this software for any
purpose without fee is hereby granted, provided that this entire notice
is included in all copies of any software which is or includes a copy
or modification of this software and in all copies of the supporting
documentation for such software.

THIS SOFTWARE IS BEING PROVIDED "AS IS", WITHOUT ANY EXPRESS OR IMPLIED
WARRANTY.  IN PARTICULAR, NEITHER THE AUTHOR NOR LUCENT MAKES ANY
REPRESENTATION OR WARRANTY OF ANY KIND CONCERNING THE MERCHANTABILITY
OF THIS SOFTWARE OR ITS FITNESS FOR ANY PARTICULAR PURPOSE.
```

### fast_float

Copyright (c) 2021 The fast_float authors. Version 8.0.0, used under MIT.

```text
MIT License

Copyright (c) 2021 The fast_float authors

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

### ZXingObjC

Copyright 2012 ZXing authors. Apache-2.0. Linked by `expo-camera` (`ExpoCameraBarcodeScanning` pod, `ZXingObjC.xcframework`) for barcode scanning; the notice is from its headers.

```text
Copyright 2012 ZXing authors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

     http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "{}"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright {yyyy} {name of copyright owner}

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

### Ghostty (libghostty-vt)

Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors. MIT. Version 1.0.2, commit `573c4a21e02311ae87844af26b6a7a179f82858e`. The terminal engine of the `taskflow-terminal` module, linked from the official `ghostty-vt.xcframework`, which `packages/mobile/scripts/fetch-ghostty.ts` downloads.

```text
MIT License

Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors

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

### simdutf (in libghostty-vt)

Copyright 2021 The simdutf authors. MIT, or Apache-2.0 at the user's choice. Linked into `libghostty-vt`.

```text
Copyright 2021 The simdutf authors

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Highway (in libghostty-vt)

Copyright (c) The Highway Project Authors. BSD-3-Clause, or Apache-2.0 at the user's choice. Linked into `libghostty-vt`.

```text
Copyright (c) The Highway Project Authors. All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1.  Redistributions of source code must retain the above copyright notice, this
    list of conditions and the following disclaimer.

2.  Redistributions in binary form must reproduce the above copyright notice,
    this list of conditions and the following disclaimer in the documentation
    and/or other materials provided with the distribution.

3.  Neither the name of the copyright holder nor the names of its
    contributors may be used to endorse or promote products derived from
    this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Wuffs (in libghostty-vt)

Copyright 2023 The Wuffs Authors. MIT, or Apache-2.0 at the user's choice. Linked into `libghostty-vt`.

```text
Copyright 2023 The Wuffs Authors

Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

### remend

Copyright 2023 Vercel, Inc. Apache-2.0. Ported into `react-native-enriched-markdown` as `cpp/repair/`; the notice is its `LICENSE.remend`, followed by the license.

```text
Copyright 2023 Vercel, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "{}"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright {yyyy} {name of copyright owner}

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

## Color.js

- **Package:** `colorjs.io@0.7.1`
- **Source:** https://github.com/color-js/color.js
- **Use:** CSS Color 4 parsing in HTML-render theme normalisation.

```text
MIT License

Copyright (c) 2021 Lea Verou, Chris Lilley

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

## character-entities and character-entities-legacy

- **Source:** https://github.com/wooorm/character-entities and https://github.com/wooorm/character-entities-legacy
- **Versions:** 2.0.2 and 3.0.0
- **License:** MIT, Copyright (c) Titus Wormer. Used by backend HTML attribute decoding.

```text
(The MIT License)

Copyright (c) 2015 Titus Wormer <tituswormer@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## yauzl

- **Source:** https://github.com/thejoshwolfe/yauzl
- **License:** MIT
- **Usage:** Verified Chrome archive extraction in the backend.

```text
The MIT License (MIT)

Copyright (c) 2014 Josh Wolfe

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
