# Section 3: MCP endpoint, driver wiring, live agent check

**Implementer:** Neon. **Review:** Sol (Mode A). **Gate:** Task 3.4 (see `chain.md`).

t3code sources: `apps/server/src/mcp/toolkits/html/{tools.ts,handlers.ts}` (tool schemas, descriptions, result message), `apps/server/src/mcp/McpHttpServer.ts` (result shaping :993-1066), provider wiring `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3024-3065`, `CodexAdapter.ts:1827-1875`, `packages/provider-acp/src/server/adapter.ts:1279-1330` (HTTP vs stdio), ACP recovery `adapter.ts:7233-7277`.

**MCP server library: none.** Write a minimal stateless streamable-HTTP JSON-RPC handler: every `POST` answers `application/json` (never SSE), `GET` and `DELETE` answer 405, notifications answer 202 with no body. Task 3.4 proves Claude, Codex and the ACP agents accept it; if one does not, switch to `@modelcontextprotocol/sdk`'s web-standard streamable HTTP transport in stateless mode, keeping the same tool handlers, and record why in `handoff.md`.

## Files

- Create `packages/backend/src/services/mcp/`:
  - `json-rpc.ts`: request/response types and `handleMcpPost`.
  - `html-tools.ts`: the `html_render` tool (definition + handler). Section 4 adds `html_preview` here.
  - `__tests__/`.
- Create `packages/backend/src/api/routes/mcp-routes.ts`: `registerMcpRoutes(router, deps)` for `POST|GET|DELETE /api/mcp`; called from `api/routes.ts` `registerApiRoutes`.
- Modify `packages/backend/src/api/router.ts`: `isSdkAgentRouteAllowed` allows `/api/mcp` (all three methods). Every other principal gets 403 there.
- Modify the route guard path so a request to `/api/mcp` carrying any `Origin` header gets 403 before the handler runs (`ws/auth.ts` already rejects `sdk-agent` on the Tailnet host).
- Modify `packages/backend/src/services/sdk/types.ts`: `SdkDriverStartContext` gains `mcp` and `htmlRenders` (below).
- Modify `packages/backend/src/services/session-lifecycle.ts` (~:1481-1572, where `env` and the token are built): fill `mcp` from `backendHttpOrigin(getPort())` and the same `sdk-agent` token, and `htmlRenders` from the service's ledger bound to the session. Call `ledger.forget(sessionId)` where the session's other per-session state is released.
- Modify the drivers:
  - `claude-driver.ts`: `sdkOptions.mcpServers = { taskflow: { type: "http", url, headers: { Authorization } } }`. `canUseTool` (~:2101) returns allow, without a pending request, when `isHtmlRenderToolName(toolName) || isHtmlPreviewToolName(toolName)`.
  - `codex-driver.ts` (`threadConfigOverrides`, ~:2689-2694, used by `thread/start` and `thread/resume`): add `mcp_servers.taskflow.url` and `mcp_servers.taskflow.http_headers` = `{ Authorization }`, plus whatever key the installed Codex uses to skip approval for this server's tools (check `codex-schemas.json` or `codex --help`; record it in `handoff.md`).
  - `acp-protocol.ts` `parseInitializeResult`: read `mcpCapabilities.http` (v1 `agentCapabilities.mcpCapabilities`, v2 `capabilities.mcp`, snake-case variants as the function already handles) into `AcpInitializeCapabilities.mcpHttp: boolean`.
  - `acp-driver.ts`: `session/new`, `session/load`, `session/resume` (~:4381, 4401, 4423, 4457) send `[{ type: "http", name: "taskflow", url, headers: [{ name: "Authorization", value }] }]` when `mcpHttp`, else `[]` (Task 3.4 decides whether a stdio bridge is needed).
  - All three: when a `tool_call` item completes and `isHtmlRenderToolName(item.toolName)`, set `item.htmlRender = ctx.htmlRenders.take(item.output) ?? undefined` before emitting. A later upsert that replaces the item carries `htmlRender` forward (the same way `outputImages` is carried).
- Tests: `services/mcp/__tests__/json-rpc.test.ts`, `api/routes/__tests__/mcp-routes.test.ts` (or the repo's route-test location), driver tests next to the existing ones (`services/sdk/__tests__/`, the `createSdkSessionHarness` fake).

## Interfaces

**Consumes:** Section 2's `HtmlRenderService`, `HtmlRenderError`; Section 1's tool-name helpers, constants and guides.

**Produces:**

```ts
// services/sdk/types.ts
interface SdkDriverStartContext {
    // …existing
    mcp: { url: string; authorization: string };          // url = `${origin}/api/mcp`, authorization = `Bearer <token>`
    htmlRenders: { take(toolOutput: string | undefined): SdkHtmlRender | null };
}

// services/mcp/json-rpc.ts
export interface McpTool {
    name: string;
    description: string;
    inputSchema: object;                                   // JSON Schema
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
    call(sessionId: string, args: unknown): Promise<McpToolResult>;
}
export interface McpToolResult {
    content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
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
```

`html_render` tool (t3code `tools.ts:77-112`, `handlers.ts`):
- input schema `{ path?: string; html?: string (1–512,000); title: string (1–200); height: integer }`;
- description: t3code's template with `HTML_RENDER_MAX_FIT_HEIGHT`, `HTML_RENDER_LAYOUT_GUIDE`, `HTML_RENDER_THEME_GUIDE`;
- annotations readOnly, not destructive, not idempotent, openWorld;
- success: one text block `JSON.stringify({ htmlRender: <SdkHtmlRender>, message: "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say." })`;
- `HtmlRenderError` → `isError: true` with its message (and the missing image list).

## Tasks

### Task 3.1: JSON-RPC handler and the `html_render` tool

- [ ] **Step 1: Write failing tests** (`json-rpc.test.ts`): `initialize` with `protocolVersion:"2025-03-26"` echoes it; `tools/list` lists `html_render` with the guide texts inside its description; `tools/call html_render` with a fake service returns one text block whose JSON has `htmlRender.renderId`; a service throwing `HtmlRenderError("images_missing", …, ["/a.png"])` → `isError: true` and the text names `/a.png`; `notifications/initialized` → 202; a batch of two requests → two responses; `foo/bar` → -32601; invalid JSON → -32700.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `json-rpc.ts` and `html-tools.ts`.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): minimal MCP JSON-RPC handler with the html_render tool`.

### Task 3.2: The route and its guards

- [ ] **Step 1: Write failing tests:** POST `/api/mcp` with a valid `sdk-agent` bearer on loopback → 200 and the call is scoped to that token's session (a render lands in that session's store); same with an `Origin: http://evil.test` header → 403; with a local desktop (master) credential → 403; with no credential → 401 (as other routes); GET → 405; the same token on the Tailnet host → rejected (existing behaviour, asserted).
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** `mcp-routes.ts`, the router allowance and the Origin guard.
- [ ] **Step 4: Run** → passes.
- [ ] **Step 5: Commit** `feat(backend): loopback-only /api/mcp for chat agents`.

### Task 3.3: Driver wiring and render attachment

- [ ] **Step 1: Write failing tests** with the fake SDK harness, one per driver family:
  - start context reaches the driver: Claude's `query()` options include `mcpServers.taskflow` with the bearer header; Codex `thread/start` and `thread/resume` params include the `mcp_servers.taskflow.*` overrides; ACP `session/new` sends the HTTP server entry when the initialize result advertises `mcpCapabilities.http`, and `[]` when it does not.
  - Claude `canUseTool("mcp__taskflow__html_render", …)` allows without emitting an approval request; `canUseTool("mcp__other__x")` still asks.
  - a completed `tool_call` named per that driver's format (`mcp__taskflow__html_render`, `taskflow/html_render`, an ACP name) whose ledger holds a render gets `htmlRender`; an output that is not JSON still gets the oldest untaken render; a non-render tool never takes one.
  - **Review Focus 2:** two render calls completing in reverse order, each output naming its own `renderId`, each get their own render.
  - **Review Focus 3:** a later upsert of the same item id without `htmlRender` keeps the earlier `htmlRender`.
- [ ] **Step 2: Run** → fails.
- [ ] **Step 3: Implement** the context fields, `session-lifecycle` wiring and the driver changes.
- [ ] **Step 4: Run** → passes; `bun run typecheck` → passes.
- [ ] **Step 5: Commit** `feat(backend): give chat agents the taskflow MCP server and attach html renders to tool items`.

### Task 3.4: Live agent check (gate)

Use the dev backend sandbox (`docs/superpowers/plans/2026-12-16-native-mobile-app/handoff.md`, Section 3–7 facts; memory: fake `HOME` + `TASKFLOW_DEV_PORT`, seeded over the WS API). For **each installed chat agent** (Claude, Codex, OpenCode, Kimi, Antigravity; skip any not installed and say so):

- [ ] **Step 1:** Start an SDK session and prompt: "Call the html_render tool with html `<!doctype html><h1>ok</h1>`, title `check`, height 120. Then say done."
- [ ] **Step 2:** Record in `handoff.md` → "Live agent check": whether the agent saw the tool, the exact `toolName` the driver emitted, whether `item.output` contained the `htmlRender` JSON, whether any approval prompt appeared, and the render file's presence under `sdk-media/<instance>/<session>/html/`.
- [ ] **Step 3:** Fix what the results demand, test-first: a new tool-name form → add it to `isHtmlRenderToolName` with a test; an approval prompt → the per-agent setting.
- [ ] **Step 4 (gate):** If an ACP agent has no HTTP MCP support, **stop the chain** and report to the owner: that agent needs a stdio bridge (t3code `adapter.ts:1279-1330`), which is extra scope. If any agent cannot reach the endpoint for another reason, stop the same way. Otherwise continue.
- [ ] **Step 5:** Commit the fixes and the handoff notes.

## Done when

Unit tests pass, typecheck and lint pass, the live check passed for every installed agent (or the gate stopped the chain), and `handoff.md` has the "Live agent check" table.
