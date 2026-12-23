# Section 1: The setting on a chat

### Task 1.1: Shared rule and wording

**Files:**
- Create: `packages/shared/src/utils/session-alert.ts`, `packages/shared/src/utils/session-alert.test.ts`
- Modify: `packages/shared/src/types/task.ts` (`SessionRef`), `packages/shared/src/types/mobile.ts`, `packages/shared/src/index.ts`, `packages/mobile/src/lib/alert-detector.ts`

**Interfaces — Produces:**

```ts
// types/task.ts
export type ChatNotifications = "on" | "off";
// SessionRef: /** Phone notifications for this chat; absent follows the phone's own switch. */
//   notifications?: ChatNotifications;

// types/mobile.ts
export interface PhoneAlertSettings { enabled: boolean; requests: boolean; finished: boolean }

// utils/session-alert.ts
export type SessionAlertKind = SdkPendingAttentionKind | "waiting";
export const DEFAULT_PHONE_ALERT_SETTINGS: PhoneAlertSettings; // false, true, false
export function wantsSessionAlert(settings: PhoneAlertSettings, chat: ChatNotifications | undefined, kind: SessionAlertKind): boolean;
export function sessionAlertText(agentType: SessionRef["type"], workspaceTitle: string, kind: SessionAlertKind): string;
export function alertTaskTitle(task: Pick<Task, "title">): string; // title.trim(), else "an untitled task"
```

An untitled task's sidebar title falls back to its description, which can be the agent's prompt. Notifications must not: use `alertTaskTitle` on the phone and the Mac, and leave `taskWorkspaceTitle` to the sidebar.

- [ ] Write the failing tests. `wantsSessionAlert`: a table over `enabled` × `chat` (undefined, on, off) × kind, with these fixed points: `(defaults, undefined, "approval")` false; `(defaults, "on", "approval" | "question" | "plan")` true; `(defaults, "on", "waiting")` false; `({enabled: true, requests: true, finished: true}, "off", any)` false; `({enabled: true, requests: false, finished: true}, "on", "approval")` false and `"waiting"` true.
  `sessionAlertText("claude", "Work on TSK-60", kind)`: `Claude needs approval in Work on TSK-60`, `Claude has a question in Work on TSK-60`, `Claude has a plan ready in Work on TSK-60`, `Claude is waiting for you in Work on TSK-60`. A 300-character title gives a text of at most 178 characters ending in `…`, without splitting a surrogate pair. `alertTaskTitle` of a blank title gives `an untitled task`; a type test or call with a description can't leak it.
- [ ] Run `bun test packages/shared/src/utils/session-alert.test.ts`. Expected: FAIL, module not found.
- [ ] Implement. Reuse the agent display names in `packages/shared/src/types/agent.ts` (near line 38); don't add a second map.
- [ ] Make the detector use `alertTaskTitle` and `sessionAlertText`; delete its `SUFFIX` and local kind type. Update the wording in `alert-detector.test.ts`.
- [ ] Run `bun test packages/shared/src/utils/session-alert.test.ts packages/mobile/src/lib/alert-detector.test.ts` and both packages' type checks. Expected: PASS.
- [ ] Commit: `feat(shared): one rule and wording for phone alerts`.

### Task 1.2: Set it, and keep it through a resume

**Files:**
- Modify: `packages/shared/src/constants.ts`, `packages/shared/src/types/ws.ts`, `packages/backend/src/handlers/session.ts`, `packages/backend/src/ws/mobile-policy.ts`, `packages/backend/src/services/session-lifecycle.ts` (`keepChanges`, both `SessionRef` literals near lines 2306 and 2836, a setter next to `renameSession`)
- Test: `packages/backend/tests/services/session-history-restore.test.ts`, `packages/backend/src/handlers/__tests__/session-sdk.test.ts`, and the mobile policy's existing tests

**Interfaces — Produces:**

```ts
MSG.SESSION_SET_NOTIFICATIONS = "session:set-notifications"
export interface SessionSetNotificationsPayload { sessionId: string; notifications: ChatNotifications | null } // null: default
// session-lifecycle
setSessionNotifications(sessionId: string, value: ChatNotifications | null, callerCtx?: ClientContext): Promise<boolean>
```

- [ ] Write the failing tests:
  - on, off and null are stored, and `TASK_UPDATED` / `PROJECT_UPDATED` is broadcast; null removes the field;
  - any other value is refused with `Invalid notifications value`;
  - an unknown session is refused with `Session not found: <id>`;
  - a phone may set it on an SDK chat it can see, not on a CLI session or a Master chat;
  - it survives: SDK resume, CLI resume, restore from history, a move to another task, and re-reading the store as after a restart;
  - set while the resume is starting its driver: the new value is there after the resume.
- [ ] Run them. Expected: FAIL.
- [ ] Implement with `sessionQueue.run`, `assertMobileChatAccess(ctx, …, "changed")` and `patchOwnedSessionRef`, like `renameSession`. Add the message to `MOBILE_SCOPED_SESSION_WS_TYPES`.
- [ ] Run the three test files. Expected: PASS.
- [ ] Commit: `feat(backend): notification setting on a chat`.

### Task 1.3: Chained chats inherit it

**Files:**
- Modify: `packages/backend/src/services/session-lifecycle.ts` (`CreateSessionOpts`, `createSessionWithMeta`), `packages/backend/src/api/routes/session-routes.ts`, `packages/backend/src/api/routes/flow-routes.ts` (`/api/flow-actions/:id/run`)
- Modify: `packages/backend/src/services/taskflow-cli.sh` (`action run`: plain `tf_curl` sends no session header; use the `api_request` helper or add the header) and `packages/backend/src/services/taskflow-cli-bin.ts` (`action run` and `agent run`: pass `contextHeaders()`). Both CLIs ship: the shell one on macOS and Linux, the other on Windows.
- Create: `packages/backend/src/api/starter-session.ts`
- Test: `packages/backend/src/handlers/__tests__/session-sdk.test.ts`, `packages/backend/tests/api/routes.test.ts`, `packages/backend/tests/services/taskflow-cli.test.ts`, `packages/backend/tests/services/taskflow-cli-bin-session.test.ts`

**Interfaces — Produces:**

```ts
// CreateSessionOpts: /** The session whose notification setting the new one copies. Grants nothing. */
//   notificationsFrom?: string;
export function starterSessionId(req: Request, ctx?: ApiRequestContext): string | undefined;
```

`starterSessionId` returns `ctx.sessionId` for an `sdk-agent`, otherwise the `X-Taskflow-Session-Id` header. `startedBySessionId` keeps its current meaning and callers.

- [ ] Write the failing tests:
  - SDK starter On → `POST /api/sessions` → the new chat is On; the same through `/api/flow-actions/:id/run`;
  - an SDK agent sending another session's id in the header still copies its own value;
  - CLI starter with the header; CLI starter already closed and in history; unknown id → default;
  - SDK → CLI → SDK keeps On;
  - changing the starter afterwards changes nothing in the new chat;
  - a starter that is itself still starting passes on the value it inherited;
  - the setting is changed while the starter is resuming, before it starts the other chat: the new value is copied;
  - the starter is being moved to another task at that moment: its value is still found;
  - both CLIs send `X-Taskflow-Session-Id` with `agent run` and `action run`, checked on the real outgoing request;
  - `SESSION_CREATE` from a client, a flow and a schedule give the default.
- [ ] Run them. Expected: FAIL.
- [ ] Implement. At the start of `createSessionWithMeta`, look in a `Map<sessionId, ChatNotifications | null>` of new sessions that aren't published yet, then use the queued lookup the module exports as `findChat` (`sessionQueue.run(id, () => findChat(id))`), so a move can't hide the starter. The map holds new sessions only, never resumes, whose current ref is already listed; an entry goes when the launch is published or fails. A resume uses its own ref's value and ignores `notificationsFrom`.
- [ ] Run both files. Expected: PASS.
- [ ] Commit: `feat(backend): chained chats copy the notification setting`.
