# Section 3: The tool

## Task 3.1: The service

**Files:** Create `packages/backend/src/services/secrets/secret-request-service.ts` and `__tests__/secret-request-service.test.ts`.

**Produces:**

```ts
type SecretRequestOutcome =
    | { status: "saved"; files: Record<string, string> }
    | { status: "declined" | "waiting" | "cancelled" };
/** "dropped": the client was gone before the reply was written and the stream had ended. */
type HandOver = "sent" | "dropped";

interface SecretRequestService {
    /** The tool call. The transport reports with `handedOver` what became of the result. */
    request(sessionId: string, details: SecretRequestDetails, signal: AbortSignal): Promise<{ outcome: SecretRequestOutcome; handedOver: (result: HandOver) => Promise<void> }>;
    answer(sessionId: string, requestId: string, reply: unknown, callerCtx?: ClientContext): Promise<void>;
    hooks: NonNullable<SdkSessionManagerDeps["secretRequests"]>;
}
function createSecretRequestService(deps: {
    files: SecretFiles;
    chats: Pick<SdkSessionManager, "openSecretRequest" | "getSecretRequest" | "changeSecretRequest">;
    gate: Pick<DataDirGate, "run" | "track">;
    waitMs: (sessionId: string) => number;
}): SecretRequestService;
```

`request` makes the request id and registers its call before `openSecretRequest`, so an answer or a Stop always finds it.

**How a call ends.** By exactly one of: an answer, the time limit (`waiting`), `signal` aborted (`waiting`), `messageSent` (`waiting`), `stopRequested` or `closing` (`cancelled`, and a pending request becomes `cancelled`). When a stop and an abort come together, the stop wins.

**How an answer is saved.** Validate, save the files, then one `changeSecretRequest`. Its `change` decides, in one tick:

| At that moment | The item becomes |
|---|---|
| not pending any more | unchanged; the answer is refused |
| its call was cancelled | unchanged; the answer is refused |
| its call still waits | `saved` or `declined`, `delivery: "sending"`; the call now belongs to this answer; anything else that would end it is only noted until the write is done |
| its call has ended, or there was none | `saved` or `declined`, `delivery: "queued"`; 2.3 sends it. `unconfirmed` instead if `stopRequested` came since `answer` was called |

- After the write, a call that belongs to the answer returns it. `handedOver`: `sent` → `sent`; `dropped` → `queued`, or `unconfirmed` if the owner pressed Stop since. In the worst case the agent gets the same path twice, which does no harm.
- A refused answer or a failed write removes the files. After a failed write the call waits on, or ends by what was noted meanwhile.
- `answer` resolves once the answer is written. The owner's part is done then; delivery is the chat's job.
- Refusals: `This request was already answered.` or `This request was closed.`
- `resend` on an unconfirmed answer → `queued`; if its files are gone → `pending`. `dismiss` → `delivery` removed; the files stay for their 24 hours, because the agent may have the path after all.
- Opening a request goes through `gate.run`, so none opens while a restart is being committed; the agent gets a tool error. From the claim until the write in `handedOver` is done, the work is counted with `gate.track`, so a restart waits for it. That ends at `queued`; it never waits for the delivery in 2.3, which the restart itself holds back.
- No error or log line contains a value.

- [ ] **Step 1: Failing tests** with fake timers and fake chats. Every way a call can end; an answer after `waiting` → `queued` with the files; an answer at the very tick of the time limit, of an abort, of a stop → one consistent result, never a returned answer plus a queued one; a close, a revoked phone, or a stop of a call that still waits, while the files are being written → refused, files gone; a stop then with a card whose call had ended → `unconfirmed`; two devices at once → one succeeds, the other gets the text above; the write fails → files gone, still pending, a second try works; a time limit and a stop during a write that then fails → the call ends that way; an answer in the tick the card is shown; both `HandOver` values, `dropped` with and without a stop; Stop with a request that was already `waiting` → it stays open; `messageSent` with two calls open → both return `waiting`; gate closed → no card, a tool error; `resend` and `dismiss`, also with files gone; a value placed in every failing path never shows in the error or in captured `console` output.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(backend): wait for the owner's answer to a key request`.

## Task 3.2: Long tool calls over MCP

**Files:** Modify `packages/backend/src/services/mcp/json-rpc.ts`, `services/mcp/stdio-bridge.ts`, `api/routes/mcp-routes.ts`, `ws/server.ts`. Extend their existing tests.

**Produces:** `McpTool.call(sessionId, args, ctx: { signal: AbortSignal })`; `McpTool.longRunning?: true`; `McpToolResult.handedOver?: (result: HandOver) => Promise<void>` (never sent to the client; `HandOver` lives here and 3.1 imports it).

- A single `tools/call` for a `longRunning` tool answers as `text/event-stream`: `: keep-alive` right away and every 15 s, then one `message` event with the reply. Everything else stays JSON. There is no JSON fallback for a long tool: MCP clients have to accept both, and all four measured agents do. A request without `text/event-stream` in `Accept` gets 406; in a batch the call gets a JSON-RPC error.
- `/api/mcp` for `sdk-agent`: `server.timeout(req, 0)` instead of 120. Tools have their own limits, and a dropped connection still aborts `signal`.
- `signal` aborts when the client drops the connection or sends `notifications/cancelled` for that request id in the same chat.
- `handedOver`: the client is gone before the reply is written, or the stream's `cancel` fires before its end → `dropped`; otherwise `sent`. (Checked with Bun 1.5.0: a dropped stream fires `signal` and `cancel`, and a later `enqueue` throws.)
- The bridge handles lines concurrently, writes each reply as it comes, aborts its own request on `notifications/cancelled` (and forwards the notification), and waits for open requests when stdin ends.

- [ ] **Step 1: Failing tests.** Through a real `createServer`: with a shortened keep-alive a slow tool sends several and then the reply; `/api/mcp` sets no idle limit; dropping the client aborts `signal` and gives `dropped`; no event stream in `Accept` → 406; a cancel notification aborts it, one from another chat doesn't; `html_render` still answers as JSON. Bridge: `ping` is answered while a call is open; cancel aborts the right one; replies of two calls don't mix; the existing order test is adapted, because replies may now overtake each other.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Hold one stream directly and one through the bridge for 330 s side by side, in the background, against a sandboxed backend. Both must answer: a short test can't show Bun's real limit.
- [ ] **Step 4:** Commit `feat(mcp): let a tool call wait for minutes`.

## Task 3.3: `request_secret` and answers from clients

**Files:** Create `packages/backend/src/services/mcp/secret-tool.ts` with a test. Modify `api/routes.ts`, `src/index.ts`, `handlers/session.ts`, `ws/mobile-policy.ts`.

**Produces:** `requestSecretTool(service: SecretRequestService): McpTool`; WS message `MSG.SDK_SESSION_ANSWER_SECRET` with `SdkSessionAnswerSecretPayload` → `{ success: true }`.

Tool description, exact text ("Read a file only … bun test." is `SECRET_FILE_GUIDE` from 1.1):

> Ask the user for an API key, password or other secret in a private card. Use this instead of asking in chat: open it, don't offer it. One value per field; never combine values. Returns a file path per value. Read a file only inside the command that needs it. Pass the value through the environment or stdin, not as an argument, for example OPENAI_API_KEY="$(cat <file>)" bun test. Never print it, copy it into code or repeat it in chat. Files are deleted after 24 hours. The call waits a few minutes. If it returns "waiting", the card stays open and the answer comes as a new message after your turn has ended. Finish what you can without it, then end your turn; don't wait or poll for it.

Result texts for the agent: `declined` and `waiting` as in the spec's table; `cancelled`: `The card was closed because the turn was stopped. Ask again only if it is still needed.` Results are `structuredContent` plus the same JSON as text, like `html_render`. `_meta: { "anthropic/alwaysLoad": true }` in the tool definition, so Claude doesn't defer it. Annotations: not read-only, not destructive, not idempotent, closed world.

Wiring: files in `config.secretsDir`; the data folder gate from `index.ts`; `start()` at boot, stopped at shutdown; `waitMs` from the chat's agent type. The tool isn't registered twice when the HTML service is missing. The handler passes the caller on, and access for phones is checked like for `SDK_SESSION_RESPOND_REQUEST`, once more at the write (2.1). Phones may answer.

- [ ] **Step 1: Failing tests.** End to end with a fake driver and a real server: call → item appears → WS answer → result has a path whose file holds the value; bad input → tool error with the reason; answer from a phone works, from a revoked one doesn't; a failing answer's WS error has no value in it; the transcript file, all broadcast events and captured console output don't contain the value; the path is refused by the media routes; a restart that starts between the answer and the hand-over waits for it.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(backend): agents can ask for a key`.

## Task 3.4: Every agent

**Files:** Modify `services/sdk/claude-driver.ts`, `codex-driver.ts`, `acp-driver.ts` and their tests.

- Claude: server `timeout` 360 000; `request_secret` in `allowedTools`. Codex: `tool_timeout_sec` 360; auto-accept its elicitation. Kimi: `KIMI_MCP_TOOL_TIMEOUT_MS=360000` in the child's environment, unless the owner has set it.
- One shared rule recognises Taskflow's own three tools. Claude's `canUseTool`, Codex's elicitation check and the ACP auto-approval (`autoHtml`) all use it.

- [ ] **Step 1: Failing tests** for each value and for auto-approval in all five agents; Claude is tested through `canUseTool` too. A tool named `request_secret` on another server is treated as today, where the agent reports the server: Claude and the ACP agents ask the owner, Codex's elicitation is refused.
- [ ] **Step 2:** Implement, tests pass.
- [ ] **Step 3:** Commit `feat(sdk): give every agent time to wait for a key`.
