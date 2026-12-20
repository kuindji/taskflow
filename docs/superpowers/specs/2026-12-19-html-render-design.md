# Live pages in chat (`html_render`): design

Date: 2026-12-19
Status: builder-checked, pending owner approval
Reference: t3code `main` at `6e8a3394` (feature map below cites its files)

## Intent

Agents often show the owner things: screenshots most of all, 3D renders, sometimes a 3D preview whose handles can be dragged to rotate the model, and quick HTML components. Screenshots and renders are images, and the chat media work (TSK-20) already shows them on desktop, iPhone and iPad. What's missing is **live content**: a page the agent made that runs and can be interacted with. The owner sees this in T3 Code today ("really cool, and it works on mobile too") and wants the same in Taskflow's chats.

The 3D previews the owner has seen are web pages with a WebGL viewer (three.js or similar), so one feature covers both: **the agent posts a page into the conversation, and every device shows it live, inline, with full screen on tap.**

## Goals

1. Chat ("SDK session") agents get t3code's two tools, with t3code's contracts and guidance text:
   - `html_preview`: render a page headlessly and return a PNG, the content height and console output, so the agent can check its work before showing it.
   - `html_render`: post a finished page (`html` or an absolute `path`, a `title`, a `height`) into the conversation.
2. All three driver families get the tools: Claude (Agent SDK), Codex (app-server) and the ACP agents (OpenCode, Kimi, Antigravity).
3. A posted page shows **inline in the transcript, outside the collapsed work group**, above the agent's reply for that turn, on:
   - desktop (session-ui, in Electron and in the browser build);
   - iPhone and iPad (the Expo app).
   It is interactive inline (drag to rotate a 3D preview), and opens full screen on tap or a button.
4. The page follows the machine's theme (dark/light and colours) through t3code's CSS variables, and switches live when the theme changes.
5. A posted page is a **snapshot**: the backend stores its own copy at post time, so it looks the same later even if the agent's files change or are deleted. Local images the page references by absolute path are inlined into that copy.
6. Pages work over every connection a client already uses for media: loopback, the SSH tunnel to a remote backend, and the phone's Tailnet connection.

## Non-goals

- Terminal (CLI/PTY) sessions. They have no chat view. A `taskflow-cli` command could come later.
- The TUI. It doesn't render SDK transcripts at all (`tui/src/opentui/app.ts:2670-2687`).
- t3code's MCP Apps (`McpAppWebView`), guest share pages, the HTML-preview image bridge to the native viewer beyond what the page bootstrap already offers, and the desktop "preview width" setting (`chat | wide | full`). Pages fit the chat column.
- Model files (`.glb`, `.usdz`, ...) as a media kind. 3D comes through pages.
- claude.ai artifacts. Those stay links that open in the browser.
- Android.

## Anti-goals (a failure even if it works)

- A page can reach Taskflow: read the backend API, the owner's tokens, other sessions or the local network through the client. Pages run in an opaque-origin sandbox, served with `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-downloads; default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action https:`, never `allow-same-origin`. The fetch directives keep a page off `http:`/`ws:` hosts (LAN, loopback, Tailnet IPs) while CDN `https:` assets load (owner, 2026-12-20); `https:` hosts on the LAN with valid certificates stay reachable.
- `html_preview`'s headless browser reaches the local network or local files. As in t3code, it loads the page from an intercepted URL and sends all traffic through an in-process SOCKS5 proxy that refuses private, loopback, link-local, CGNAT and own addresses.
- A page hijacks the chat: it scrolls the transcript, steals keyboard shortcuts, or navigates the app. The desktop bridge accepts messages only from the frame's own window, acts on keys only while the frame has focus (and forwards only Escape), and acts on links and images only with user activation. The phone allows no top-frame navigation away from the page.
- A tool row that permanently hides the page inside the collapsed "Worked through N steps" group.
- Approval prompts for these two tools. They only display things.

## Constraints

- **Branch state.** This builds on `task/mobile-companion-app-plan` (TSK-11 native app, TSK-20 chat media: signed `/api/media/<token>/<name>` URLs, per-session media store, `MEDIA_URL_CREATE`, the `media-token` principal). The owner said not to merge the branch yet.
- **No MCP anywhere today.** No driver passes MCP servers (`acp-driver.ts:4381,4401,4423,4457` send `mcpServers: []`), and no code handles `mcp__` tool names. `SdkDriverStartContext` (`sdk/types.ts:46-92`) has no field for them.
- **Tool names differ per driver:** Claude reports `mcp__<server>__<tool>`, Codex `<server>/<tool>` (`codex-driver.ts:1699-1735`), ACP agents a name or a title (`acp-driver.ts:1447-1470`). Recognising a render must not depend on one format.
- **ACP agents may drop or summarise MCP results** (t3code recovers them from a server-side record, `takeHtmlRender`). Field caps also truncate `tool_call.output` at 64 KiB (`sdk-session-manager.ts:48`).
- **Phone:** `react-native-webview` is not a dependency yet. Adding it is a native change and needs a new TestFlight build. Old app builds must keep working against a new backend (a render shows as an ordinary tool row), and a new app against an old backend.
- **Desktop renderer** runs in Electron (packaged `file://` origin) and in a browser build. Media routes already accept any `Origin` with the token as the credential.
- **Remote backends** have no Electron on that machine. Anything that needs a browser on the backend's machine (preview, height measurement) can't use the desktop app.
- Repo rules: Bun, no `as any`, reusable types kept apart from implementation, no unused exports, no lint-rule disabling. Avoid duplicating code. Port t3code code with an attribution comment, as TSK-20 did.

## Approaches considered

- **A. Port t3code's MCP tools (chosen by the owner, 2026-12-19).** The backend serves an MCP endpoint and every chat agent gets `html_preview` and `html_render`. The render arrives as its own transcript item, so every client knows exactly what to draw. Agents already use these tools well in T3 Code. Most work: each driver must be given the server.
- **B. A `taskflow-cli html render` command.** It works for any agent, terminal sessions included, but in a chat it shows as a shell command, and the backend has to inject a separate page item into the right session. It also needs its own screenshot command. Rejected for chats; it could cover terminal sessions later.
- **C. Render any linked `.html` file live.** Smallest change, but the page is a live file that changes or disappears as the agent works, nothing keeps a copy, and running arbitrary local HTML with scripts needs more lockdown. Rejected.

## Owner decisions (2026-12-19)

1. Approach A: port t3code.
2. It covers screenshots-adjacent "show me" content: 3D previews and quick HTML components, interactive on desktop and phone.
3. **Neon implements** every section's code; Sol (`gpt-6.2-sol`) reviews. **Device steps stay with Opus:** on-device iPhone/iPad checks (agent-device), device builds and the TestFlight upload run in short Opus sessions (a Claude session, or Opus through AGY), so phone sections end with an Opus step.
4. **The headless Chrome download is accepted:** about 100 MB, once per machine that runs a backend (remote ones included), the first time an agent previews a page.

## Design

### Backend: the MCP endpoint

- One streamable-HTTP MCP endpoint on the backend, e.g. `POST /mcp`, listing two tools. Only local agents use it, so it's reachable on loopback only: never on the Tailnet host, never with an `Origin` header (t3code answers 403 to any `Origin`).
- **Auth:** the per-session `sdk-agent` token the backend already mints for each chat agent (`session-lifecycle.ts:1496`), sent as `Authorization: Bearer`. It identifies the session, and the router's principal policy (`router.ts:68-146`) gets a rule allowing `sdk-agent` to reach `/mcp`. No new token kind.
- **Per driver:**
  - Claude: SDK option `mcpServers: { taskflow: { type: "http", url, headers } }`.
  - Codex: `thread/start` and `thread/resume` config overrides `mcp_servers.taskflow.url` and `mcp_servers.taskflow.http_headers`, next to the existing `shell_environment_policy` override (`codex-driver.ts:2689-2694`).
  - ACP: `mcpServers` in `session/new`, `session/load` and `session/resume`, as HTTP when the agent advertises `mcpCapabilities.http` (read it in `parseInitializeResult`) and is known to accept injected HTTP servers (t3code opts in per agent), otherwise through a small stdio bridge (as t3code does).
- `SdkDriverStartContext` gains the endpoint and its header, so drivers don't build them.
- **No approvals:** Claude's `canUseTool` allows both tools without asking. Codex and ACP agents are configured, where their config supports it, not to ask for these tools; the plan confirms each agent's behaviour.

### Backend: the tools

Port t3code's `HtmlRender` service, page assets and tool definitions, keeping its contracts, limits and guidance text verbatim apart from product names (T3 → Taskflow):
- Inline `html` up to 512,000 characters; a `path` file up to 25 MiB; images up to 10 MiB each; page total up to 25 MiB; `height` clamped to 80-2,000; `title` 1-200 characters; preview width 240-1,600, default 728.
- `HTML_RENDER_LAYOUT_GUIDE` and `HTML_RENDER_THEME_GUIDE` go in the tool descriptions, as in t3code. The `html_render` result tells the agent not to describe the page in its reply.
- Viewport-height units are rejected, the theme bootstrap is injected, local images are inlined (with t3code's matching, magic-byte checks and size bounds), and a missing image fails `html_render` (and is reported by `html_preview`).
- **Local file access** (`path`, and images named by path) follows chat media's rule: any absolute path except Taskflow's own data and config dirs (the `forbiddenRoots` media access already uses), canonical-path checks, `O_NOFOLLOW`, a single link; `path` must be an `.html`/`.htm` file and inlined images must be image files. It applies whatever the session's permission mode. This replaces t3code's "full-access threads only" rule. *(My call: the phone can already show any image file an agent links to under TSK-20's threat model, so this adds only `.html` files; handlers need no permission mode.)*
- **Storage:** a new `html` area in the per-session media store, `<dataDir>/sdk-media/<instanceId>/<sessionId>/html/<id>.html`. It counts against the existing 1 GiB per session and 5 GiB per instance budgets and is deleted with the session by the existing cleanup and orphan sweep. The store's file-name pattern gains `html`.
- **Serving:** `MEDIA_URL_CREATE` accepts a render resource; `/api/media/<token>/<name>` serves it as `text/html; charset=utf-8` with the sandbox CSP above, `nosniff` and private caching. A `fullscreen` query adds t3code's Escape bridge on desktop. A render URL is minted for longer and rounded to a bucket (t3code: 30-minute buckets) so it stays stable and the frame never reloads when re-signed. *(The exact lifetime is the builder's call.)*

### Headless Chrome for `html_preview` and measurement

- As in t3code: on first use, download a pinned **chrome-headless-shell** build from Chrome for Testing (size and SHA-256 pinned per platform) into Taskflow's base dir. While it installs, `html_preview` answers "installing, try again in a minute". Platforms without a build answer "unsupported".
- `html_render` never triggers the install. When Chrome is present, it measures the page's height at t3code's nine widths (320-1,144) and stores them with the render, so a client can size the frame before the page loads. Without Chrome, it publishes without heights and clients use the agent's `height`.
- One process per call, at most two at once, a temporary profile removed afterwards, the SOCKS5 proxy, and the intercepted page URL, all as in t3code.
- The owner accepted the cost (decision 4). The rejected alternatives were capturing through the desktop app's Electron (fails for remote backends and when the app is closed) and dropping preview and stored heights.

### The transcript item

- A completed `html_render` call becomes a render the clients can draw: `{ resource, title, height, heights? }`. Recognition works for every driver's name format, and the reference comes from the backend's own record of what it published for that session (t3code's `recordHtmlRender` / `takeHtmlRender`), not only from the tool output an agent reports, because ACP agents may drop it and output is capped at 64 KiB.
- Whether this is a new item kind or a field on `SdkToolCallItem` is the builder's call. Either way:
  - the timeline draws it outside the collapsed work group, like the viewed-images strip, in the turn's position before the reply;
  - an old client still shows a plain tool row;
  - the render's stored file lives in the session's media store until the session is deleted, and the transcript keeps the reference wherever it keeps the tool item: compaction's metadata checkpoints carry it, and a turn that compaction drops entirely loses its render with its text and images, as today.
- `html_preview` calls stay ordinary tool rows in the work group. Their PNG goes through the existing tool-output image path, so it shows as a tool thumbnail.

### Desktop (session-ui)

- Port t3code's `HtmlRenderFrame`, `HtmlRenderDocument` and `HtmlRenderDialog`: a URL iframe with `sandbox="allow-scripts allow-forms"` and the theme in the URL fragment; height from the page's live `size-changed` messages, falling back to the stored heights, then the agent's height; t3code's height-loop guard; and a full-screen dialog with zoom and Escape.
- The bridge (JSON-RPC over `postMessage`): size, `open-link` (http(s), opened through the host's existing external-URL callback), `open-image` (into the existing media lightbox), and Escape. Messages are accepted only from the frame's own window. Links and images need user activation.
- **Theme:** map Taskflow's resolved theme variables (`deriveTheme`) to t3code's names (`--background`, `--foreground`, `--card`, `--border`, `--primary`, `--accent`, `--chart-1..6`, ...), with t3code's contrast push for `--accent` and `--chart-1`. Live changes are posted to the frame.
- Works with the `file://` packaged renderer and the browser build, and with a remote backend through the tunnel origin.

### Phone and iPad (packages/mobile)

- Add `react-native-webview`, and port t3code's `HtmlRenderWebView` and `ThreadHtmlRender`:
  - inline in the feed at a fixed height from the stored heights (or the agent's height) for the measured row width;
  - an expand button opens it full screen;
  - nested-scroll handling, so a page that overflows scrolls itself while vertical drags otherwise scroll the feed, and horizontal and multi-touch drags stay with the page (a 3D preview rotates);
  - loading, error-with-retry and "page unavailable" states, a remount after the web content process dies, and the first minted URL kept so re-signing never reloads.
- **Theme:** `MobileTheme` mapped to the same variables with system font stacks, initial theme in the fragment, live changes injected.
- **Security:** no top-frame navigation away from the page. Links open in the browser through the existing web-link rule (http(s) only).
- The feed's row-size cache (LegendList) must know a render's height.
- This needs a new TestFlight build.

### Compatibility

- **New backend, old clients:** the render shows as a plain tool row in the work group.
- **New clients, old backend:** no renders exist, and nothing breaks.
- The backend advertises the feature as a capability (like TSK-20's media capability), so clients don't mint render URLs against a backend that can't serve them.

## Left to the builder

- Item shape (new kind vs a field), and how the render reference travels from the MCP handler to the driver's item (session-keyed record, matched by order or by input).
- MCP server library: the official TypeScript SDK in stateless mode, or a minimal JSON-RPC handler for `initialize`, `tools/list` and `tools/call`. Either way, the endpoint must work with Claude, Codex and each ACP agent; the plan includes a spike against all three driver families.
- URL lifetime and bucket size for render URLs.
- Exactly how the stdio bridge for ACP agents without HTTP MCP is packaged.
- How much of t3code's tests to port. At least: bootstrap injection, image inlining and its refusals, viewport-unit rejection, frame height, render recognition across driver name formats, and the proxy's address refusals.

## t3code feature map (for the plan)

- Server: `apps/server/src/htmlRender/{HtmlRender.ts,headlessChrome.ts,publicProxy.ts}`, `apps/server/src/preview/{PreviewBrowser.ts,PreviewBrowserHost.ts}`, `apps/server/src/mcp/toolkits/html/{tools.ts,handlers.ts}`, render record in `packages/provider-core/src/server/McpProviderSessions.ts`, provider wiring in `ClaudeAdapter.ts:3024-3065`, `CodexAdapter.ts:1827-1875`, `provider-acp/src/server/adapter.ts:1337-1372`.
- Shared: `packages/shared/src/htmlRender.ts`, `packages/shared/src/htmlRender/*` (bootstrap, base CSS, protocol, escape and scroll scripts; built by `scripts/generate-html-render.ts`), `toolOutput.ts:276-288` (`htmlRenderFromToolItem`).
- Web: `apps/web/src/components/chat/HtmlRenderFrame.tsx`, `HtmlRenderDialog.tsx`, `apps/web/src/components/files/BrowserDocumentFrame.tsx:349-548`, `apps/web/src/hooks/useHtmlRenderTheme.ts`.
- Mobile: `apps/mobile/src/features/threads/HtmlRenderWebView.tsx`, `apps/mobile/src/lib/htmlRenderTheme.ts`, `patches/react-native-webview@14.0.1.patch` (Android only, not needed).
- Tests: `HtmlRender.test.ts`, `publicProxy.test.ts`, `packages/shared/src/htmlRender.test.ts`.
