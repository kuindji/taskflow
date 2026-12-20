### 1. Root Cause: Why `allow` Disappeared and `html_render` Became `command_execution`

From the captured Antigravity 1.6.1 inbound wire ([wire.jsonl:38-40](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/.superpowers/sdd/s3-mcp-drivers/live/wire.jsonl:38-40)), `tool_call`, `tool_call_update`, and `session/request_permission.params.toolCall` all carry:
- `name: "call_mcp_tool"`
- `title: "MCP Tool html_render"`
- `kind: "execute"`
- `rawInput` (and `args`): `{ ServerName: "taskflow", ToolName: "html_render", Arguments: { html, title, height } }`
- `options`: `[{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]`

Tracing current code shows a **four-step chain** (not just title mismatch):
1. **Protocol classification as shell command:** In [acp-protocol.ts:1500-1554](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1500-1554), `normalizeToolCallPayload` keeps `kind: "execute"`. Because `rawInput` has `{ ServerName, ToolName, Arguments }` instead of `command`/`CommandLine`/`cmd`/`script`, `extractExplicitCommandFromRawInput` returns `undefined`, `explicitCommand` is `undefined`, and `command` falls back to `title` (`"MCP Tool html_render"`).
2. **Permission normalization preserves `optionIds`, but marks `requestKind: "command"` with `hasExplicitCommand: false`:** In [acp-protocol.ts:2076-2092](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2076-2092) and [acp-protocol.ts:2324-2383](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2324-2383), `optionIds` **does** keep `"allow_once" -> "allow"` and `"deny" -> "deny"`, and `decisions` is `["allow_once", "deny"]`.
3. **Auto-approval misses:** In [acp-driver.ts:3763-3776](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3763-3776), checking `rawToolCall?.name` (`"call_mcp_tool"`) and `rawToolCall?.title` (`"MCP Tool html_render"`) against `isHtmlRenderToolName`/`isHtmlPreviewToolName` returns `false`.
4. **Driver strips `allow` via the shell safety gate:** Falling through to manual prompt emission at [acp-driver.ts:3966-3990](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3966-3990):
   - `awaitingExplicitCommand = latestNormalized.requestKind === "command" && !latestNormalized.hasExplicitCommand` evaluates to **`true`**.
   - `options: awaitingExplicitCommand || detailTruncated ? ["deny"] : presentedDecisions` **replaces `["allow_once", "deny"]` with `["deny"]`**.
5. **Transcript & Section 4 side effects:** Because `kind === "execute"`, `buildCanonicalToolItem` ([acp-driver.ts:1381-1394](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1381-1394)) emits `kind: "command_execution"`, skips `resolveToolHtmlRender` ([acp-driver.ts:2893](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2893)), and `isGenericToolKind("execute") === false` ([acp-driver.ts:740-751](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:740-751)) would also drop `html_preview` output images in Section 4.

---

### 2. Recommended Placement & Architecture

**Put the wrapper decoder and output extraction in [acp-protocol.ts](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts), gated by `agentType === "antigravity"`, and reuse the decoded identity in both transcript (`normalizeSessionUpdate`) and permission (`normalizePermissionRequest` / `handlePermissionServerRequest`) paths.**

Why protocol normalization (gated on `agentType === "antigravity"`) instead of a driver-only adapter:
- `normalizePermissionRequest` **already** takes `opts?: { agentType?: "opencode" | "kimi" | "antigravity"; ... }` ([acp-protocol.ts:2050](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2050)) and calls `normalizeToolCallPayload` ([acp-protocol.ts:2067](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2067)).
- Threading the same optional `agentType` through `normalizeSessionUpdate` and `normalizeToolCallPayload` gives **one single decoder** for `tool_call`, `tool_call_update`, and `session/request_permission`, keeps `acp-protocol.ts` pure and directly unit-testable, and prevents any drift between transcript identity and permission identity.
- No changes to `packages/shared` (`isHtmlRenderToolName` / `isHtmlPreviewToolName` already accept `"taskflow/html_render"` and `"taskflow/html_preview"`, matching Codex's `<server>/<tool>` format in [reference.ts:117-133](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/shared/src/utils/html-render/reference.ts:117-133)), and no changes to `resolveToolHtmlRender` ([tool-render.ts:36-62](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/tool-render.ts:36-62)) or `render-ledger.ts` ([render-ledger.ts:61-85](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/render-ledger.ts:61-85)).

---

### 3. Exact Contracts, Functions, and Edits

#### A. [acp-protocol.ts](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts)

1. **Shared types and identity decoder:**
   ```ts
   export type AcpProtocolAgentType = "opencode" | "kimi" | "antigravity";

   export interface AcpMcpToolIdentity {
       server: string;
       tool: string;
       arguments?: Record<string, unknown>;
   }

   const ANTIGRAVITY_PROXIED_MCP_TITLE_RE = /^MCP Tool (?<tool>[A-Za-z0-9_.-]+)\??$/;

   export function decodeAntigravityMcpToolCall(raw: {
       name?: string;
       title?: string;
       rawInput?: unknown;
       args?: unknown;
   }): AcpMcpToolIdentity | undefined
   ```
   **Exact safe identity rules inside `decodeAntigravityMcpToolCall`:**
   - Candidate wrapper input: non-empty record `raw.rawInput`, else record `raw.args`; if neither is a record → `undefined`.
   - **Never match shell commands:** if `extractExplicitCommandFromRawInput(input) !== undefined` (`command`, `CommandLine`, `cmd`, `script`) → `undefined`.
   - Require non-empty trimmed strings `server = asNonEmptyString(input.ServerName)` and `tool = asNonEmptyString(input.ToolName)`.
   - **Prevent unrelated tools spoofing via their own `ServerName`/`ToolName` arguments:**
     - If `name` is present (`asNonEmptyString(raw.name)`), it **must** equal `"call_mcp_tool"`.
     - If `name` is absent, `title` **must** match `ANTIGRAVITY_PROXIED_MCP_TITLE_RE` and `match.groups.tool === tool`.
     - Whenever `title` matches `ANTIGRAVITY_PROXIED_MCP_TITLE_RE` (even with `name === "call_mcp_tool"`), require `match.groups.tool === tool`.
   - Unwrap arguments: `arguments: isRecord(input.Arguments) ? input.Arguments : undefined`.
   - Return `{ server, tool, ...(args ? { arguments: args } : {}) }`.

2. **Carry `mcpTool` on normalized types:**
   - `AcpNormalizedToolCall` gains `mcpTool?: { server: string; tool: string }`.
   - `AcpNormalizedPermissionRequest` gains `toolName?: string` and `mcpTool?: { server: string; tool: string }`.

3. **Normalize inside `normalizeToolCallPayload` ([acp-protocol.ts:1500-1554](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1500-1554)):**
   - Signature: `normalizeToolCallPayload(raw, fallbackToolCallId?, workspaceRoot?, agentType?: AcpProtocolAgentType)`.
   - When `agentType === "antigravity"`, call `decodeAntigravityMcpToolCall({ name, title, rawInput: raw.rawInput, args: raw.args })`.
   - When decoded:
     - `mcpTool = { server: decoded.server, tool: decoded.tool }`
     - `name = `${decoded.server}/${decoded.tool}`` (e.g. `"taskflow/html_render"`, `"taskflow/html_preview"`, `"github/create_issue"`)
     - `kind = "other"` (overrides `"execute"` so it projects as `tool_call`, not `command_execution`, and enables `isGenericToolKind` for `html_preview` images in Section 4)
     - `explicitCommand = undefined`, `command = undefined`, `cwd = undefined`
     - `rawInput = decoded.arguments` (unwrapped arguments object, or `undefined` when omitted — never the `{ ServerName, ToolName }` wrapper)
     - `title` stays as sent (e.g. `"MCP Tool html_render"`, used as `inputSummary` on `SdkToolCallItem`).
   - Pass `opts?.agentType` from `normalizeSessionUpdate(params, opts?: { workspaceRoot?: string; agentType?: AcpProtocolAgentType })` into `normalizeToolCallPayload` for `tool_call` and `tool_call_update`.

4. **Normalize inside `normalizePermissionRequest` ([acp-protocol.ts:2046-2465](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:2046-2465)):**
   - Pass `opts?.workspaceRoot` and `opts?.agentType` into `normalizeToolCallPayload(rawToolCall, fallbackRequestId, opts?.workspaceRoot, opts?.agentType)`.
   - Handle ID-only / wrapper-without-rawInput permission requests by inheriting tracked MCP identity:
     ```ts
     const inheritedTrackedMcp =
         trackedToolCall?.mcpTool !== undefined &&
         parsedToolCall?.mcpTool === undefined &&
         subject?.type !== "command" &&
         parsedToolCall?.explicitCommand === undefined &&
         (parsedToolCall?.name === undefined || parsedToolCall?.name === "call_mcp_tool");
     const mcpTool =
         parsedToolCall?.mcpTool ?? (inheritedTrackedMcp ? trackedToolCall?.mcpTool : undefined);
     ```
   - When `mcpTool !== undefined`:
     - `toolKind = "other"` → `requestKind = "tool"` (never `"command"`, so `awaitingExplicitCommand` is `false` and real `options` are preserved for unrelated MCP tools too!).
     - `command = undefined`, `hasExplicitCommand = false`.
     - `toolName = `${mcpTool.server}/${mcpTool.tool}``.
     - If `baseDetail` is absent, set `baseDetail = `${mcpTool.server}/${mcpTool.tool}`` so manual prompts for unrelated MCP servers always display the server name.
   - When `mcpTool === undefined`: `toolName = parsedToolCall?.name ?? trackedToolCall?.name` (all shell/file/other behavior unchanged).

5. **Completed output shaping & MCP `isError` detection in [acp-protocol.ts:1384-1396](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-protocol.ts:1384-1396):**
   - Extend `extractRawOutputText(rawOutput, depth = 0)` (bounded `depth <= 3`) so that when `update.content` is empty/absent and `rawOutput` is an MCP `CallToolResult` or JSON-RPC envelope:
     1. Existing string check and flat string keys (`["output", "stdout", "content", "text", "stderr", "error"]`) stay first.
     2. If `Array.isArray(rawOutput)` or `Array.isArray(rawOutput.content)`: extract via `extractContentBlocksText(...)` if non-empty.
     3. If `isRecord(rawOutput.structuredContent)`: `JSON.stringify(rawOutput.structuredContent)` (so `reportedRender(item.output)` finds `htmlRender.renderId` directly).
     4. If `rawOutput.result !== undefined` or `rawOutput.Result !== undefined`: recurse on `rawOutput.result ?? rawOutput.Result`.
   - Export `isMcpRawOutputError(rawOutput: unknown): boolean`: returns `true` if `rawOutput.isError === true || rawOutput.is_error === true`, or `rawOutput.result` has `isError === true || is_error === true`, or `isRecord(rawOutput.error) && asNonEmptyString(rawOutput.error.message) !== undefined`.

#### B. [acp-driver.ts](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts)

1. **Pass `agentType` into `normalizeSessionUpdate` ([acp-driver.ts:2572](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2572)):**
   `normalizeSessionUpdate(params, { workspaceRoot: ctx.cwd, agentType: this.agentType })`.
2. **Preserve decoded MCP identity & unwrapped arguments in `mergeAcpToolCall` ([acp-driver.ts:1466-1499](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:1466-1499)):**
   - Compute:
     ```ts
     const preserveTrackedMcp =
         previous.mcpTool !== undefined &&
         next.mcpTool === undefined &&
         next.explicitCommand === undefined &&
         (next.name === undefined || next.name === "call_mcp_tool");
     const mergedMcpTool = next.mcpTool ?? (preserveTrackedMcp ? previous.mcpTool : undefined);
     const mergedKind = preserveTrackedMcp ? previous.kind : (next.kind ?? previous.kind);
     const mergedName = preserveTrackedMcp ? previous.name : (next.name ?? previous.name);
     const nextRawInputIsEmptyRecord =
         isRecord(next.rawInput) && Object.keys(next.rawInput).length === 0;
     const mergedRawInput =
         next.rawInput !== undefined && !(mergedMcpTool !== undefined && nextRawInputIsEmptyRecord)
             ? next.rawInput
             : previous.rawInput;
     const mergedCommand =
         mergedMcpTool !== undefined
             ? undefined
             : (mergedExplicitCommand ?? next.command ?? previous.command);
     ```
   - This guarantees:
     - A completed `tool_call_update` that repeats `name: "call_mcp_tool"`, `kind: "execute"`, and omits `rawInput` (or sends `rawInput: {}`) **never** reverts the call back to `command_execution` or wipes the unwrapped `{ html, title, height }` needed for input fallback.
     - A two-step start (`rawInput: {}` initially, then `{ ServerName, ToolName, Arguments }` on update) cleanly clears the stale fallback `command` and transitions to `tool_call`.
     - Existing `tool_call_content_chunk` and repeated-completion `htmlRender` retention (round 1 fix at `921ba5f3`) continue to work untouched because the canonical item stays `kind: "tool_call"`.
3. **Pass MCP error flag to `resolveToolHtmlRender` ([acp-driver.ts:2898-2905](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:2898-2905)):**
   `isError: item.status === "failed" || isMcpRawOutputError(merged.rawOutput)`.
   This prevents an MCP `isError: true` response reported with `status: "completed"` from ever falling back to input matching and consuming a sibling render.
4. **Replace global title-based auto-approval in `handlePermissionServerRequest` ([acp-driver.ts:3763-3776](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/acp-driver.ts:3763-3776)):**
   Add a small driver helper `isAutoApprovedHtmlToolPermission(agentType, normalized, rawToolCall, trackedTool)`:
   - Immediately return `false` if `normalized.requestKind !== "tool" || normalized.hasExplicitCommand || normalized.userInput !== undefined`.
   - If `agentType === "antigravity"`: return `true` **only** when `normalized.mcpTool?.server === HTML_RENDER_MCP_SERVER && (normalized.mcpTool.tool === HTML_RENDER_TOOL_NAME || normalized.mcpTool.tool === HTML_PREVIEW_TOOL_NAME)`. (Zero title-only auto-approvals on Antigravity.)
   - Else (non-Antigravity, preserving existing OpenCode fixture in [acp-driver.test.ts:14635](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/__tests__/acp-driver.test.ts:14635)): check `normalized.toolName` if defined, falling back to `rawToolCall?.title ?? trackedTool?.title` **only** when `normalized.toolName === undefined`, against `isHtmlRenderToolName(candidate) || isHtmlPreviewToolName(candidate)`.
   - On `true`, reply with `selectAutoApproveOptionId(normalized.optionIds)` (exact advertised opaque `optionId`, e.g. `"allow"`). Runs before `approvalPolicyMode` branches, so it auto-approves in `manual`, `workspace`, `bypass`, and `plan` modes.

---

### 4. Completed Output Shaping & Input Fallback Analysis

All plausible post-approval completion shapes from Antigravity 1.6.1 are covered without weakening `resolveToolHtmlRender`:
- **JSON in `content` text block:** `extractToolCallContentAndDiffs` → `item.output` → `reportedRender` → `take({ reportedRenderId })`.
- **Structured MCP result in `rawOutput` (`content[]`, `structuredContent`, or nested `result`):** enhanced `extractRawOutputText` → `item.output` → `reportedRender` → `take({ reportedRenderId })`.
- **Summary or empty output** (t3code notes Antigravity replaces MCP results with summaries on completion/replay): `reportedRender` returns `null` → `resolveToolHtmlRender` calls `take({ input: merged.rawInput })` with unwrapped `{ html, title, height }`. Note: [render-ledger.ts:64-83](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/html-render/render-ledger.ts:64-83) only destructures `{ path, html, title, height }` (so an extra Antigravity `toolSummary` field in `Arguments` is harmless) and **already** implements Antigravity's `"[Earlier output truncated]\n\n"` 8,000-char tail matching.
- **MCP tool error (`isError: true` with `status: "completed"`):** `isMcpRawOutputError` sets `isError: true` → `resolveToolHtmlRender` drains only by a valid reported `renderId` and never consumes a sibling by input.

---

### 5. Fixture Tests to Add

1. **[acp-protocol.test.ts](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/__tests__/acp-protocol.test.ts):**
   - Antigravity `tool_call` / `tool_call_update` matching live wire (`name: "call_mcp_tool"`, `title: "MCP Tool html_render"`, `kind: "execute"`, `rawInput: { ServerName: "taskflow", ToolName: "html_render", Arguments: { html, title, height } }`) normalizes to `kind: "other"`, `name: "taskflow/html_render"`, `mcpTool: { server: "taskflow", tool: "html_render" }`, `rawInput: { html, title, height }`, `command: undefined`, `explicitCommand: undefined`.
   - Same shape for `html_preview` and for an unrelated MCP server (`ServerName: "github"`, `ToolName: "create_issue"`).
   - **Negative / spoofing tests** (must NOT decode as MCP wrapper):
     - Non-Antigravity `agentType` (or omitted `agentType`) leaves payload untouched.
     - Shell command carrying `CommandLine` plus `ServerName`/`ToolName` stays `kind: "execute"`, `requestKind: "command"`.
     - Direct tool `name: "create_issue"` carrying `rawInput: { ServerName: "taskflow", ToolName: "html_render" }` does NOT decode as MCP wrapper.
     - Mismatched title (`name: "call_mcp_tool"`, `title: "MCP Tool create_issue"`, `rawInput: { ServerName: "taskflow", ToolName: "html_render" }`) does NOT decode.
     - Foreign server (`ServerName: "other"`, `ToolName: "html_render"`) decodes to `name: "other/html_render"` (`mcpTool.server === "other"`), never `taskflow`.
   - `normalizePermissionRequest` with live Antigravity `call_mcp_tool` shape produces `requestKind: "tool"`, `toolKind: "other"`, `mcpTool`, and preserves opaque `optionIds` (`allow_once -> "allow"`, `deny -> "deny"`).
   - `extractRawOutputText` + `isMcpRawOutputError` cover `rawOutput.content[]`, `rawOutput.structuredContent`, `rawOutput.result`, and `isError: true`.

2. **[acp-driver.test.ts](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/packages/backend/src/services/sdk/__tests__/acp-driver.test.ts)** (using `new AcpDriver("antigravity", ...)` + `FakeAcpRpcPeer`):
   - **Auto-approve in all modes (`manual`, `workspace`, `plan`, `bypass`):** live-shaped `session/request_permission` for both `taskflow`/`html_render` and `taskflow`/`html_preview` with opaque `optionId` (test both `"allow"` and non-standard `"agy_allow_once_42"`) replies `{ outcome: { outcome: "selected", optionId } }` with zero `request.opened` events; also test ID-only permission request inheriting from tracked `tool_call`.
   - **Unrelated MCP and shell policy preserved:**
     - `call_mcp_tool` for `ServerName: "other", ToolName: "html_render"` and `ServerName: "taskflow", ToolName: "other_tool"` **prompt** in `manual` and `workspace` modes with `requestKind: "tool"` and `options: ["allow_once", "deny"]` (not deny-only, and not auto-approved).
     - Shell `execute` with `title: "html_render"` (or `"MCP Tool html_render"`) and `rawInput: { CommandLine: "echo hi" }` **prompts** as `requestKind: "command"`; shell `execute` with no explicit command still emits `options: ["deny"]`.
   - **Transcript & render recovery:**
     - Live-shaped `call_mcp_tool` (`html_render`) emits `kind: "tool_call"`, `toolName: "taskflow/html_render"`, `inputJson` equal to unwrapped `Arguments` (not `ServerName`/`ToolName`).
     - Completed output with JSON in `content` attaches `htmlRender` by `reportedRenderId`.
     - Completed output with summary text (and with wrapper repeated without `rawInput` or with `rawInput: {}`) recovers `htmlRender` via `resolveToolHtmlRender` input fallback.
     - Completed output with `rawOutput: { isError: true, content: [...] }` attaches no `htmlRender` and does not consume a sibling render.
     - Reverse-order completions, content chunks after completion, and repeated completed upserts preserve each call's `htmlRender`.

---

### 6. Alternatives & Tradeoffs (Brief)

| Alternative | Why rejected |
|---|---|
| **Normalize only `taskflow` HTML tools (leave other `call_mcp_tool` as `execute`)** | Leaves unrelated Antigravity MCP calls broken as `command_execution` in transcript and stuck with `options: ["deny"]` (unapprovable) in manual/workspace prompts. Decoding all verified `call_mcp_tool` wrappers fixes unrelated MCP prompts cleanly while strictly gating auto-approval to `server === "taskflow"` + `html_render`/`html_preview`. |
| **Pass `_meta.antigravity.eagerMcpServers: ["taskflow"]` instead of decoding `call_mcp_tool`** | Untested wire shape on 1.6.1, still carries `kind: "execute"` on Antigravity permission prompts (per t3code `AntigravityAcpSupport.test.ts:144`), and `agy` can still fall back to `call_mcp_tool` under tool/context budgets. |
| **Add `"MCP Tool html_render"` to `isHtmlRenderToolName` / match title** | Unsafe (cannot distinguish `ServerName: "taskflow"` from a foreign server's `html_render` or a spoofed command title) and does not fix `kind: "execute"`, `command_execution`, or unwrapped `rawInput` needed for input fallback. |

---

### 7. Plan & Handoff Amendment Needed for Sol 6.1

1. **Scope update in [s3-mcp-drivers.md](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render/s3-mcp-drivers.md) and [handoff.md](/Users/kuindji/Projects/taskflow/.worktrees/mobile-companion-app-plan/docs/superpowers/plans/2026-12-19-html-render/handoff.md):**
   - Record owner decision: OpenCode and Kimi are excluded from current acceptance scope; Section 3 gate now covers **Claude, Codex, and Antigravity** only.
2. **Add exact Antigravity wrapper normalization contract to `s3-mcp-drivers.md`** (under Files/Interfaces and Task 3.3 / 3.5):
   - Specify `AcpProtocolAgentType`, `AcpMcpToolIdentity`, `decodeAntigravityMcpToolCall`, `isMcpRawOutputError`, the `normalizeToolCallPayload` / `normalizeSessionUpdate` / `normalizePermissionRequest` / `mergeAcpToolCall` rules, and the `isAutoApprovedHtmlToolPermission` replacement (all exact names/rules from Section 3 above) plus the fixture tests in Section 5.
3. **Update `Next step` in `handoff.md`:**
   - Unblock Sol 6.1 to implement the amended Antigravity wrapper normalization + fixture tests, run Sol 6.2 review, and then run **one live Antigravity 1.6.1 check** (Task 3.5) to complete Section 3.

---

### 8. Does Captured Data Leave Any Unknown Requiring Another Live Check?

**Yes — one targeted Antigravity 1.6.1 live check (Task 3.5) is still needed after the fix**, because the original run paused at `session/request_permission` before approval was granted:
- **Verified by capture:** HTTP transport registration, `initialize` + `tools/list` schema discovery, `call_mcp_tool` start/pending frames, and `session/request_permission` shape (`optionId: "allow"` / `"deny"`).
- **Not yet observed live:** `tools/call` execution against `POST /api/mcp`, the exact completed `tool_call_update` payload Antigravity 1.6.1 emits after approval (JSON vs summary vs structured `rawOutput`), `item.htmlRender` attachment on the WS stream, and the stored `.html` file under `sdk-media/<instance>/<session>/html/`.

Our proposed normalization handles all known Antigravity completion variants (JSON in `content`, structured `rawOutput`, summary/empty output via unwrapped `Arguments` fallback, repeated wrapper without `rawInput`, and `isError: true`), so Sol 6.1 can implement without any further product decisions and immediately verify end-to-end in the live check.
