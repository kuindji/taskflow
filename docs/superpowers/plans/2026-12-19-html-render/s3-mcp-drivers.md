# Section 3: MCP endpoint, driver wiring, stdio bridge, live agent check

**Implementer:** per `chain.md` (currently Sol 6.1). **Review:** Sol 6.2. **Gate:** Task 3.5 (see `chain.md`).

**Owner scope update, 2026-12-20:** current delivery acceptance covers Claude, Codex and Antigravity. Kimi and OpenCode are deferred; their existing wiring and regression tests remain, but no further integration work or live acceptance is required for this delivery. Neon's Antigravity wrapper contract is implemented and passed live acceptance and Sol 6.2 review round 3; see the amendment below and `handoff.md`.

t3code sources: `apps/server/src/mcp/toolkits/html/{tools.ts,handlers.ts}` (tool schemas, descriptions, annotations, result message), `apps/server/src/mcp/McpHttpServer.ts` (result shaping :993-1066), `apps/server/src/mcp/AcpMcpStdioBridge.ts` + `apps/server/src/cli/acpMcpBridge.ts` (the stdio bridge), provider wiring `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3024-3065` (incl. the MCP tool timeout :3027, :3061 and `allowedTools`), `CodexAdapter.ts:1775, 1827-1875` (incl. `tool_timeout_sec`) and its elicitation handling `:7248-7290`, `packages/provider-acp/src/server/adapter.ts:1337-1372` (built-in stdio vs HTTP entry, HTTP opt-in per flavor) and `packages/provider-acp/src/server/AcpSessionRuntime.ts:2309-2327` (transport selection).

**MCP server library: none.** Write a minimal stateless streamable-HTTP JSON-RPC handler: every `POST` answers `application/json` (never SSE), `GET` and `DELETE` answer 405, notifications answer 202 with no body.

**Fallback order (decided here, not at the gate):** if Task 3.5 shows an agent rejecting the minimal handler, first switch to `@modelcontextprotocol/sdk`'s web-standard streamable HTTP transport in stateless mode (`sessionIdGenerator: undefined`) with `enableJsonResponse: true`, so it still answers plain JSON and the stdio bridge keeps working, keeping the same tool handlers; re-run Task 3.4's bridge integration test against it, then repeat that agent's check; record why in `handoff.md`. Only if the agent still can't use the tools does the gate stop the chain.

## Files

- Create `packages/backend/src/services/mcp/`:
  - `json-rpc.ts`: request/response types and `handleMcpPost`.
  - `html-tools.ts`: the `html_render` tool (definition + handler). Section 4 adds `html_preview` here.
  - `stdio-bridge.ts`: `runMcpStdioBridge` (stdin lines → `POST` → stdout lines).
  - `self-invocation.ts`: `mcpBridgeCommand()`.
  - `__tests__/`.
- Create `packages/backend/src/api/routes/mcp-routes.ts`: `registerMcpRoutes(router, deps)` for `POST|GET|DELETE /api/mcp`; called from `api/routes.ts` `registerApiRoutes`. The handler itself requires `ctx.principal === "sdk-agent"` (403 otherwise: the router lets the `local` principal reach every route, `api/router.ts:192-212`) and 403s any request carrying an `Origin` header, before parsing the body.
- Modify `packages/backend/src/api/router.ts`: `isSdkAgentRouteAllowed` allows `/api/mcp` (all three methods).
- Modify `packages/backend/src/ws/server.ts` (~:372-386, next to the other `server.timeout(req, …)` branches): `POST /api/mcp` from an authenticated `sdk-agent` context gets `server.timeout(req, 120)`. Unauthenticated requests keep the default.
- Modify `packages/backend/src/index.ts`: build the one `htmlRenderService` (Section 2's `createHtmlRenderService`, `baselineTheme: htmlRenderBaselineTheme`, the function itself) right after `mediaStore` (~:145), with the same forbidden roots `mediaAccess` uses (~:440: `config.baseDir`, `config.dataDir`, `mediaStore.root`, `/dev`, `/proc`; hoist that list into one constant both use), so `createSessionLifecycle` (~:342) and the MCP route can both take it. Section 2 doesn't touch `index.ts` (an unbuilt-upon service would be an unused variable).
- Also in `packages/backend/src/index.ts`: before the backend starts, `process.argv` containing `mcp-stdio-bridge` runs `runMcpStdioBridge()` and exits (the bridge never starts a server).
- Modify `packages/backend/src/services/sdk/types.ts`: `SdkDriverStartContext` gains `mcp` and `htmlRenders` (below).
- Modify `packages/backend/src/services/session-lifecycle.ts` (~:1481-1572, where `env` and the token are built): fill `mcp` from `backendHttpOrigin(getPort())` and the same `sdk-agent` token, and `htmlRenders.take` from the service's ledger bound to the session. Call `ledger.forget(sessionId)` where the session's other per-session state is released.
- Modify the drivers:
  - `claude-driver.ts`: `sdkOptions.mcpServers = { taskflow: { type: "http", url, headers: { Authorization }, timeout: 120_000 } }` (`McpHttpServerConfig.timeout`, SDK 0.3.341; Claude's default is 60 s). Add `mcp__taskflow__html_render` and `mcp__taskflow__html_preview` to `allowedTools` (t3code pre-approves the same way), and `canUseTool` (~:2101) also returns allow, without a pending request, when `isHtmlRenderToolName(toolName) || isHtmlPreviewToolName(toolName)`, in every permission mode.
  - `codex-driver.ts` (`threadConfigOverrides`, ~:2689-2694, used by `thread/start` and `thread/resume`): add `mcp_servers.taskflow.url`, `mcp_servers.taskflow.http_headers` = `{ Authorization }` and `mcp_servers.taskflow.tool_timeout_sec = 120`. Approvals: handle the `mcpServer/elicitation/request` server request (today unknown requests get `-32601`, `codex-driver.ts:2622-2624`) by accepting it, in every permission mode, when it names server `taskflow` and tool `html_render` or `html_preview`. Request and reply shapes as t3code (`CodexAdapter.ts:7248-7290`, `CodexMcpElicitation.ts:32-37, 180-252`): params `{ serverName, mode: "form" | "url", _meta: { codex_approval_kind: "mcp_tool_call", tool_name, persist? }, requestedSchema: { properties?, required? } }`; match on `serverName === "taskflow"`, `_meta.codex_approval_kind === "mcp_tool_call"` and `_meta.tool_name` through `isHtmlRenderToolName`/`isHtmlPreviewToolName`; reply `{ action: "accept", content }` with `content` filled from `requestedSchema` as t3code fills it (a `url` mode request, or required fields it can't fill → `{ action: "cancel" }`, as t3code); any other elicitation keeps today's `-32601`. If the installed Codex (`codex app-server generate-json-schema`) has a per-server or per-tool approval key, set it too and record it in `handoff.md`.
  - `acp-protocol.ts` `parseInitializeResult`: read `mcpCapabilities.http` (v1 `agentCapabilities.mcpCapabilities`, v2 `capabilities.mcp`, snake-case variants as the function already handles) into `AcpInitializeCapabilities.mcpHttp: boolean`.
  - `acp-driver.ts`: `session/new`, `session/load`, `session/resume` (~:4381 resume, 4401 load, 4423 resume, 4457 new) send the `taskflow` server as:
    - **HTTP** `{ type: "http", name: "taskflow", url, headers: [{ name: "Authorization", value }] }` only when the agent advertises `mcpHttp` **and** its `AcpAgentType` opts in (`ACP_MCP_OVER_HTTP: Record<AcpAgentType, boolean>`, `antigravity: true`, the others `false`, as t3code opts in per flavor because some agents drop injected HTTP servers);
    - else **stdio** `{ name: "taskflow", command, args, env: [{ name: "TASKFLOW_MCP_URL", value: url }, { name: "TASKFLOW_MCP_AUTHORIZATION", value }] }` from `mcpBridgeCommand()`. Stdio is the transport every ACP agent must accept.
    - `session/request_permission` (~:3755-3790): auto-allow, in every mode, by replying with the agent's own advertised option id from `selectAutoApproveOptionId(normalized.optionIds)` (`acp-protocol.ts:2475-2479`; agents name options their own way, e.g. Kimi's `approve_always`), never a literal `"allow_once"`, when the tool's name or title resolves to `html_render`/`html_preview` via `isHtmlRenderToolName`/`isHtmlPreviewToolName`; everything else keeps today's rules.
  - All three: when emitting a `tool_call` item, set `item.htmlRender = resolveToolHtmlRender(ctx.htmlRenders.take, { toolName, status, isError, input: <the raw arguments object the driver parsed>, output, previous: <the item this upsert replaces> })` (Section 2). A later upsert that replaces the item carries `htmlRender` forward. Where `previous` comes from, per driver:
    - Claude: the `existing` item it already merges `outputImages` from (`claude-driver.ts:2800, 2914-2921`).
    - Codex: `activeItemsById` drops an item once it completes, so `previous` comes from the bounded per-item map that already outlives completion for images (`toolImagesByItemId`, `codex-driver.ts:1315-1330`). Generalise it to one retained record per item `{ images?: SdkOutputImage[]; htmlRender?: SdkHtmlRender; status: SdkItemStatus }` under the same `MAX_TOOL_IMAGE_ITEMS` cap, used by `mcpToolCall` and `dynamicToolCall` (~:1699-1765), rather than adding a second map.
    - ACP: the stored tool call it already merges from (`acp-driver.ts:1466, 1499`); also add `htmlRender` (compare `renderId`) to the tool-call branch of the upsert equality check (`:808-817`), or an upsert whose only change is the render would be suppressed.
- Tests: `services/mcp/__tests__/json-rpc.test.ts`, `stdio-bridge.test.ts`, `self-invocation.test.ts`, `api/routes/__tests__/mcp-routes.test.ts` (or the repo's route-test location), a real-listener test next to `ws/server.test.ts`, and driver tests next to the existing ones using **the real drivers' fixtures**: `createFakeQueryFn` (`claude-driver.test.ts:48`, `makeStartCtx` :230), `createFakeRpcFactory` (`codex-driver.test.ts:216`, `makeStartCtx` :322), `FakeAcpRpcPeer` (`acp-driver.test.ts:42`, `makeStartCtx` :172). Each `makeStartCtx` gains `mcp` and `htmlRenders`. Existing exact expectations change with it: `acp-driver.test.ts` asserts `mcpServers: []` (~:441, 773, 2161 and the other `session/new|load|resume` payload checks) and `codex-driver.test.ts` asserts thread `config` objects; update each to the new `taskflow` entry rather than dropping the assertion. (`createSdkSessionHarness` only wires `FakeSdkDriver`; use it only for transcript behaviour.)

## Interfaces

**Consumes:** Section 2's `HtmlRenderService`, `HtmlRenderError`, `HtmlRenderTakeQuery`, `resolveToolHtmlRender`; Section 1's tool-name helpers, constants and guides.

**Produces:**

```ts
// services/sdk/types.ts
interface SdkDriverStartContext {
    // …existing
    mcp: { url: string; authorization: string };          // url = `${origin}/api/mcp`, authorization = `Bearer <token>`
    htmlRenders: { take(query: HtmlRenderTakeQuery): SdkHtmlRender | null };
}

// services/mcp/json-rpc.ts
export interface McpTool {
    name: string;
    description: string;
    inputSchema: object;                                   // JSON Schema, advertised as is
    annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
    call(sessionId: string, args: unknown): Promise<McpToolResult>;
}
export interface McpToolResult {
    content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}
export function handleMcpPost(
    body: unknown,
    ctx: { sessionId: string; tools: readonly McpTool[] },
): Promise<{ status: 200; json: unknown } | { status: 202 }>;
// Methods: initialize (echo the client's protocolVersion if it is "2025-06-18" or "2025-03-26",
// else "2025-06-18"; capabilities { tools: {} }; serverInfo { name: "taskflow", version }),
// ping, tools/list, tools/call (unknown tool → JSON-RPC error -32602), notifications/* → 202.
// Batches (arrays) handled. Malformed JSON → -32700; unknown method → -32601.

// services/mcp/html-tools.ts
export function htmlRenderTool(service: HtmlRenderService): McpTool;

// services/mcp/stdio-bridge.ts
export function runMcpStdioBridge(io?: {
    stdin: AsyncIterable<string>; write(line: string): void;
    env: Record<string, string | undefined>; fetch: typeof fetch;
}): Promise<void>;
// Reads newline-delimited JSON-RPC from stdin; POSTs each message to TASKFLOW_MCP_URL with
// Authorization: TASKFLOW_MCP_AUTHORIZATION, Content-Type application/json and
// Accept "application/json, text/event-stream" (as t3code; the SDK fallback answers 406 to a
// JSON-only Accept). A 200 is decoded by its content type, porting t3code's responsePayloads
// (packages/shared/src/mcpResponsePayloads.ts:75-97): application/json → the body as one line;
// text/event-stream → each event's data as one line. Writes nothing for 202; an HTTP or network failure on a request → a
// JSON-RPC error line (-32603) with that request's id. Exits when stdin closes. Port the parts of
// t3code's AcpMcpStdioBridge.ts this needs (forward, :289-326).

// services/mcp/self-invocation.ts
export function mcpBridgeCommand(runtime?: { execPath: string; main: string }): { command: string; args: string[] };
// Compiled backend (Bun.main under "/$bunfs/") → { command: execPath, args: ["mcp-stdio-bridge"] };
// dev (`bun run src/index.ts`) → { command: execPath, args: [main, "mcp-stdio-bridge"] }.
```

`html_render` tool (t3code `tools.ts:77-115`, `handlers.ts`):
- input schema `{ path?: string; html?: string (1–512,000); title: string (1–200); height: integer }`, with t3code's parameter descriptions;
- description: t3code's template with `HTML_RENDER_MAX_FIT_HEIGHT`, `HTML_RENDER_LAYOUT_GUIDE`, `HTML_RENDER_THEME_GUIDE`;
- annotations `{ title: "Render HTML", readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true }`;
- success: `structuredContent = { htmlRender: <SdkHtmlRender>, message }` and one text block `JSON.stringify(structuredContent)`, with `message` = "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say." (as `McpHttpServer.ts:993-1066` shapes results);
- `HtmlRenderError` → `isError: true` with its message (and the missing image list).

## Tasks

### Task 3.1: JSON-RPC handler and the `html_render` tool

- [ ] **Step 1: Write failing tests** (`json-rpc.test.ts`): `initialize` with `protocolVersion:"2025-03-26"` echoes it; `tools/list` returns `html_render` whose `inputSchema`, `annotations` and `description` equal literal values in the test (copied from t3code `tools.ts:77-115` with T3 → Taskflow; the description contains the exact guide strings); `tools/call html_render` with a fake service returns `structuredContent.htmlRender.renderId`, `structuredContent.message` equal to the exact message string below, and one text block equal to `JSON.stringify(structuredContent)`; a service throwing `HtmlRenderError("images_missing", …, ["/a.png"])` → `isError: true` and the text names `/a.png`; `notifications/initialized` → 202; a batch of two requests → two responses; `foo/bar` → -32601; invalid JSON → -32700.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `json-rpc.ts` and `html-tools.ts`.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): minimal MCP JSON-RPC handler with the html_render tool`.

### Task 3.2: The route, its guards and its deadline

- [ ] **Step 1: Write failing tests** through the **real listener** (`createServer(router, 0, apiRouter, undefined, auth, IDENTITY)` as `ws/server.test.ts:386` does, with a test auth that adds `verifyAgentToken`):
  - POST `/api/mcp` with a valid `sdk-agent` bearer on loopback → 200, and the call is scoped to that token's session (a render lands in that session's store).
  - The same bearer with `Origin: null`, with `Origin: file://`, and with a configured `TASKFLOW_UI_ORIGINS` origin → 403 each (all three pass the general auth layer, `ws/auth.ts:61-72, 284-290`, so only the new guard can refuse them).
  - A local desktop (master) credential → 403; a mobile credential → 403; no credential → 401 (as other routes).
  - GET → 405; DELETE → 405.
  - The same token on the Tailnet host → rejected (existing behaviour, asserted).
  - **Deadline:** a tool whose call resolves after 12 s returns its result over the real listener (`{ timeout: 30_000 }` on the test). Without the `server.timeout` branch the connection drops at 10 s.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `mcp-routes.ts`, the router allowance, the principal and Origin guards, and the `ws/server.ts` deadline branch.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): loopback-only /api/mcp for chat agents`.

### Task 3.3: Driver wiring and render attachment

**Order:** do Task 3.4 before this task; the ACP stdio entry below uses its `mcpBridgeCommand()`.

- [ ] **Step 1: Write failing tests** with each real driver's fixture (see Files):
  - Start context reaches the driver: Claude's `query()` options include `mcpServers.taskflow` with the bearer header and `timeout: 120000`, and `allowedTools` includes both tool names; Codex `thread/start` and `thread/resume` params include the `mcp_servers.taskflow.*` overrides incl. `tool_timeout_sec`; ACP `session/new`, `session/load` and `session/resume` send the HTTP entry for `antigravity` advertising `mcpCapabilities.http`, the stdio entry for `opencode` and `kimi` (even though their fixtures advertise HTTP), and the stdio entry for an agent that doesn't advertise HTTP. Add a v1 initialize fixture without `mcpCapabilities`; the synthetic `acpV2.initializeResult` already covers v2 without `mcp`.
  - **No prompts, in the modes that normally prompt:** Claude `canUseTool("mcp__taskflow__html_render" | "mcp__taskflow__html_preview", …)` in `default` and `plan` modes allows without emitting an approval request, while `canUseTool("mcp__other__x")` still asks. Codex: `mcpServer/elicitation/request`s for `taskflow`/`html_render` and `taskflow`/`html_preview`, shaped as t3code's fixtures (`mode: "form"`, `_meta.codex_approval_kind: "mcp_tool_call"`, `_meta.tool_name`, a `requestedSchema`), are each answered `{ action: "accept", content }` in the default (prompting) mode; one for another server still gets `-32601`. ACP: `session/request_permission`s for `html_render` and for `html_preview`, whose options carry opaque ids (`{ optionId: "approve_once_x", kind: "allow_once" }`), are each answered with that `optionId` in manual and workspace modes with no pending request; one for an unrelated tool in the same modes still creates a pending request.
  - Render attachment, per driver name format (`mcp__taskflow__html_render`, `taskflow/html_render`, an ACP name): a completed call whose output names a recorded render gets it; a completed call whose output is a summary (not JSON) gets the render matching its raw input; a non-render tool never calls `take`.
  - **Review Focus 2:** two render calls with different html completing in reverse order with summary outputs each get their own render; a repeated completion upsert of the first while the second is still pending keeps the first's render and leaves the second's entry untaken; a failed render call gets no `htmlRender` and drains its own entry.
  - **Review Focus 3:** a later upsert of the same item id without `htmlRender` keeps the earlier `htmlRender`, in each driver: Claude (a second result for the same tool use), Codex (a second `item/completed` for the same id after `activeItemsById` dropped it), ACP (a repeated completed `tool_call_update`). ACP: an update whose only change is that the item gains `htmlRender` is emitted, not suppressed by the equality check.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** the context fields, `session-lifecycle` wiring and the driver changes.
- [ ] **Step 4: Run** → passes; `bun run typecheck` → passes.
- [ ] **Step 5: Commit** `feat(backend): give chat agents the taskflow MCP server and attach html renders to tool items`.

### Task 3.4: The stdio bridge for ACP agents

- [ ] **Step 1: Write failing tests:**
  - `stdio-bridge.test.ts` (injected `io`): an `initialize` line → one POST with the bearer header and `Accept: application/json, text/event-stream`, and the JSON response written as one line; a 200 with `content-type: text/event-stream` carrying two `data:` events → two lines; a notification (202) → nothing written; two lines → two POSTs in order; a 403 or a network error on a request → a `-32603` error line with that request's id; closing stdin resolves.
  - `self-invocation.test.ts`: `{ execPath: "/opt/tf/taskflow-backend", main: "/$bunfs/root/index.js" }` → `{ command: "/opt/tf/taskflow-backend", args: ["mcp-stdio-bridge"] }`; `{ execPath: "/usr/local/bin/bun", main: "/repo/packages/backend/src/index.ts" }` → `{ command: "/usr/local/bin/bun", args: ["/repo/packages/backend/src/index.ts", "mcp-stdio-bridge"] }`.
  - An integration test: spawn `bun packages/backend/src/index.ts mcp-stdio-bridge` with `TASKFLOW_MCP_URL` pointing at a test listener serving `handleMcpPost`, send `initialize` and `tools/list` on stdin, read both responses from stdout, close stdin → the process exits 0 and started no backend (no port bound, no data dir created).
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `stdio-bridge.ts`, `self-invocation.ts` and the `index.ts` subcommand. Check `bun run --cwd packages/backend build:bin` produces a binary whose `mcp-stdio-bridge` subcommand answers the same integration exchange; delete the build output afterwards.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): stdio bridge to the taskflow MCP endpoint for ACP agents`.

### Task 3.5: Live agent check (gate)

Use the dev backend sandbox recipe in `handoff.md` (real `HOME` so agent CLIs stay logged in, `TASKFLOW_CONFIG_DIR=<scratch>`, `TASKFLOW_DEV=1 TASKFLOW_DEV_PORT=<port>`, seeded over the WS API). For **each installed in-scope chat agent** (Claude, Codex, Antigravity; skip any not installed and say so; Kimi and OpenCode are deferred by the owner):

- [ ] **Step 1:** Start an SDK session in the agent's default (prompting) permission mode and prompt: "Call the html_render tool with html `<!doctype html><h1>ok</h1>`, title `check`, height 120. Then say done."
- [ ] **Step 2:** Record in `handoff.md` → "Live agent check": the transport used (HTTP or stdio), whether the agent saw the tool, the exact `toolName` the driver emitted, whether `item.output` contained the `htmlRender` JSON, whether `item.htmlRender` was set, whether any approval prompt appeared, and the render file's presence under `sdk-media/<instance>/<session>/html/`.
- [ ] **Step 3:** Fix what the results demand, test-first: a new tool-name form → add it to `isHtmlRenderToolName` with a test; an approval prompt → the per-agent rule; a rejected handshake → the fallback order at the top of this section.
- [ ] **Step 4 (gate):** If an agent still can't use the tools after the fallback (HTTP and stdio both tried for ACP agents), **stop the chain** and report to the owner with the evidence. Otherwise continue.
- [ ] **Step 5:** Commit the fixes and the handoff notes.

## Done when

Unit tests pass, typecheck and lint (config copy) pass, the live check passed for every installed in-scope agent (or the gate stopped the chain), and `handoff.md` has the "Live agent check" table.


## Antigravity amendment (Neon consultation, 2026-12-20)

The owner delegated the missing adapter decision to Neon. Apply the concrete contract in `reviews/s3-antigravity-neon.md`, sections 2–5: one Antigravity-gated decoder in `acp-protocol.ts` shared by transcript/permission normalization; verify wrapper identity and reject explicit shell commands; unwrap server/tool/Arguments, mark verified MCP calls `other`, preserve identity/arguments on sparse updates, recover structured results and MCP error flags, and auto-approve only decoded `taskflow` HTML tools using advertised option IDs. Retain existing unrelated-tool policy and reference retention. Add protocol negative cases and real-driver permission/render regressions first. Then run the targeted live Antigravity check, required checks and Sol 6.2 review. Kimi/OpenCode remain deferred. The consultation supplies the adapter decision; no further owner choice is needed for this amendment.
