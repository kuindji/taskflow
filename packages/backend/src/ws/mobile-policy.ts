import { isAgentType, MSG, supportsSdkMode, type WsEvent } from "@taskflow/shared";
import type { TaskStore } from "../services/task-store";
import { canDisableFailedWorktree } from "../services/worktree-setup";
import type { ClientContext } from "./router";

export class MobileSessionRevokedError extends Error {
    constructor(message = "Mobile session has been revoked") {
        super(message);
        this.name = "MobileSessionRevokedError";
    }
}

/** Mobile access is off or unreachable for now; the pairing itself is still valid. */
export class MobileAccessUnavailableError extends Error {
    constructor(message = "Mobile access is unavailable") {
        super(message);
        this.name = "MobileAccessUnavailableError";
    }
}

export class MobilePolicyForbiddenError extends Error {
    constructor(message = "Forbidden for mobile principal") {
        super(message);
        this.name = "MobilePolicyForbiddenError";
    }
}

const MOBILE_ALLOWED_READ_WS_TYPES = new Set<string>([
    MSG.SYSTEM_INFO,
    MSG.PROJECT_LIST,
    MSG.TASK_LIST,
    MSG.TASK_LIST_ARCHIVED,
    MSG.MASTER_SESSIONS_LIST,
    MSG.AGENTS_LIST,
    MSG.SETTINGS_GET,
    MSG.CODEX_MODELS,
    MSG.OPENCODE_MODELS,
    MSG.KIMI_MODELS,
    MSG.ANTIGRAVITY_MODELS,
    MSG.SDK_PENDING_REQUESTS_LIST,
    MSG.THEMES_LIST,
    MSG.GIT_STATUS,
    // An older machine refuses it: then the phone offers no branch for a new task.
    MSG.GIT_BRANCHES,
    MSG.USAGE_LIMITS_GET,
    // Added without a new MOBILE_PROTOCOL_VERSION: that would make the phone refuse every older
    // machine, and a phone that is refused this list simply shows no actions.
    MSG.FLOW_ACTIONS_LIST,
    // The handler leaves out the chats a phone may not open.
    MSG.CHAT_DRAFT_LIST,
]);

/** For sessions of either kind. */
const MOBILE_ANY_SESSION_WS_TYPES = new Set<string>([
    MSG.SESSION_RESUME,
    MSG.SESSION_CLOSE,
    MSG.SESSION_RENAME,
    MSG.SESSION_SET_NOTIFICATIONS,
]);

/** For SDK sessions only. */
const MOBILE_SDK_SESSION_WS_TYPES = new Set<string>([
    MSG.SDK_SESSION_SUBSCRIBE,
    MSG.SDK_SESSION_UNSUBSCRIBE,
    MSG.SDK_SESSION_HISTORY_PAGE,
    MSG.SDK_SESSION_TRANSCRIPT,
    MSG.SDK_SESSION_PROMPT,
    MSG.SDK_SESSION_QUEUE_EDIT,
    MSG.SDK_SESSION_QUEUE_REMOVE,
    MSG.SDK_SESSION_QUEUE_REORDER,
    MSG.SDK_SESSION_QUEUE_RESUME,
    MSG.SDK_SESSION_QUEUE_PROMOTE,
    MSG.SDK_SESSION_INTERRUPT,
    MSG.SDK_SESSION_VISIT,
    MSG.SDK_SESSION_RESPOND_REQUEST,
    MSG.SDK_SESSION_ANSWER_SECRET,
    MSG.SDK_SESSION_SET_CONFIG,
    MSG.SDK_SESSION_ITEM_DETAIL,
    MSG.SDK_SESSION_FILE_PREVIEW,
    MSG.SDK_SESSION_STARTERS,
    MSG.SDK_SESSION_COMMANDS,
    MSG.MEDIA_URL_CREATE,
    MSG.ATTACHMENT_UPLOAD_CREATE,
    MSG.ATTACHMENT_DISCARD,
]);

/** They name no session: the broadcast service leaves out the chats a phone may not open. */
const MOBILE_BROADCAST_WS_TYPES = new Set<string>([MSG.SDK_BROADCAST_TARGETS, MSG.SDK_BROADCAST]);

/** The handler checks these in the same tick in which it acts, so that input keeps its order. */
const MOBILE_LIVE_TERMINAL_WS_TYPES = new Set<string>([
    MSG.TERMINAL_ATTACH,
    MSG.TERMINAL_DETACH,
    MSG.SESSION_SNAPSHOT,
    MSG.SESSION_INPUT,
]);

const MOBILE_ALLOWED_GLOBAL_BROADCASTS = new Set<string>([
    MSG.PROJECT_CREATED,
    MSG.PROJECT_UPDATED,
    MSG.PROJECT_REMOVED,
    MSG.PROJECT_REORDERED,
    MSG.TASK_CREATED,
    MSG.TASK_UPDATED,
    MSG.TASK_DELETED,
    MSG.TASK_LOG_ADDED,
    MSG.MASTER_SESSIONS_LIST,
    MSG.GIT_CHANGE_STATS,
    MSG.CLOSED_CHATS_CHANGED,
    MSG.SETTINGS_UPDATED,
    // Its sender has checked that a phone may open the chat. The filter for sessions knows only
    // live ones and would hide an interrupted chat's unsent text.
    MSG.CHAT_DRAFT_CHANGED,
]);

const MOBILE_SESSION_SCOPED_BROADCASTS = new Set<string>([
    MSG.SESSION_STATUS,
    MSG.SESSION_EXITED,
    MSG.SDK_PENDING_REQUESTS_CHANGED,
    MSG.SDK_SESSION_QUEUE_CHANGED,
]);

/** Only for phones that show the terminal: anything more is wasted mobile data. */
const MOBILE_ATTACHED_TERMINAL_BROADCASTS = new Set<string>([
    MSG.TERMINAL_OUTPUT,
    MSG.TERMINAL_GRID,
]);

/**
 * Enforces the explicit HTTP allowlist for mobile principals:
 * - `mobile-public`: ONLY `POST /api/mobile/pair/exchange`
 * - `mobile`: ONLY `GET /api/mobile/auth/status`, `POST /api/mobile/auth/logout` and
 *   `POST /api/mobile/requests/answer`
 */
export function isMobileHttpRouteAllowed(
    method: string,
    pathname: string,
    principal: "mobile" | "mobile-public",
): boolean {
    const upper = method.toUpperCase();
    if (principal === "mobile-public") {
        return upper === "POST" && pathname === "/api/mobile/pair/exchange";
    }
    if (upper === "GET" && pathname === "/api/mobile/auth/status") return true;
    if (upper === "POST" && pathname === "/api/mobile/auth/logout") return true;
    if (upper === "POST" && pathname === "/api/mobile/requests/answer") return true;
    return false;
}

export interface MobileWsGuardDeps {
    taskStore: TaskStore;
    isMobileEnabled: () => boolean;
    isMobileSessionActive: (mobileSessionId: string) => boolean;
    isSessionMobileEligible: (sessionId: string) => Promise<boolean>;
    /** The same for terminal sessions, running or saved. */
    isTerminalMobileEligible: (sessionId: string) => Promise<boolean>;
    /** A paired phone sent something. */
    noteActivity: (clientId: string) => void;
}

function asRecord(payload: unknown): Record<string, unknown> {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        throw new MobilePolicyForbiddenError("Invalid mobile request payload");
    }
    return payload as Record<string, unknown>;
}

/** The request names exactly one owner: an active task or a project that exists. */
async function assertActiveOwner(
    taskStore: TaskStore,
    body: Record<string, unknown>,
    message: string,
): Promise<void> {
    const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
    const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
    if ((taskId && projectId) || (!taskId && !projectId)) {
        throw new MobilePolicyForbiddenError(message);
    }
    if (taskId) {
        const task = await taskStore.getTask(taskId);
        if (!task || task.status !== "active") {
            throw new MobilePolicyForbiddenError("Task is not active");
        }
    } else if (!(await taskStore.getProject(projectId))) {
        throw new MobilePolicyForbiddenError("Project not found");
    }
}

function assertSessionId(body: Record<string, unknown>): string {
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (!sessionId) throw new MobilePolicyForbiddenError('Field "sessionId" is required');
    return sessionId;
}

/** An agent as a chat or a terminal, whichever the phone asks for, or a shell. */
function assertLaunchable({ type, mode }: Record<string, unknown>): void {
    if (type === "shell") {
        if (mode === undefined || mode === "cli") return;
        throw new MobilePolicyForbiddenError('A shell has no other mode than "cli"');
    }
    if (mode === "cli") {
        if (isAgentType(type)) return;
        throw new MobilePolicyForbiddenError(`Mobile clients cannot start "${String(type)}"`);
    }
    if (mode !== "sdk") {
        throw new MobilePolicyForbiddenError('An agent needs the mode "sdk" or "cli"');
    }
    if (!supportsSdkMode(type)) {
        throw new MobilePolicyForbiddenError(
            `Agent type "${String(type)}" does not support SDK mode`,
        );
    }
}

export function createMobileWsGuard(
    deps: MobileWsGuardDeps,
): (type: string, payload: unknown, ctx: ClientContext) => Promise<void> {
    return async (type, payload, ctx) => {
        if (ctx.principal !== "mobile") return;

        // Synchronous revocation / disablement check on every mobile dispatch.
        if (!ctx.mobileSessionId || !deps.isMobileSessionActive(ctx.mobileSessionId)) {
            throw new MobileSessionRevokedError();
        }
        if (!deps.isMobileEnabled()) {
            throw new MobileAccessUnavailableError();
        }
        deps.noteActivity(ctx.clientId);

        if (MOBILE_ALLOWED_READ_WS_TYPES.has(type) || MOBILE_BROADCAST_WS_TYPES.has(type)) {
            return;
        }

        // Changes only the pairing that sends it.
        if (type === MSG.MOBILE_PUSH_REGISTER) return;

        if (type === MSG.TASK_CREATE) {
            const body = asRecord(payload);
            if ("initCommand" in body && body.initCommand !== undefined) {
                throw new MobilePolicyForbiddenError("Mobile clients cannot specify initCommand");
            }
            const parentId = typeof body.parentId === "string" ? body.parentId.trim() : "";
            if (parentId) {
                const parent = await deps.taskStore.getTask(parentId);
                if (!parent || parent.status !== "active") {
                    throw new MobilePolicyForbiddenError("Parent task is not active");
                }
                const project = await deps.taskStore.getProject(parent.projectId);
                if (!project) {
                    throw new MobilePolicyForbiddenError("Project not found");
                }
                return;
            }
            const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
            if (!projectId) {
                throw new MobilePolicyForbiddenError('Field "projectId" is required');
            }
            const project = await deps.taskStore.getProject(projectId);
            if (!project) {
                throw new MobilePolicyForbiddenError("Project not found");
            }
            return;
        }

        if (type === MSG.TASK_UPDATE) {
            // An older machine refuses it: then the phone says so and the task stays as it was.
            const { id, collapsed, ...others } = asRecord(payload);
            if (
                typeof id !== "string" ||
                typeof collapsed !== "boolean" ||
                Object.keys(others).length > 0
            ) {
                throw new MobilePolicyForbiddenError(
                    "Mobile clients can only collapse or expand a task",
                );
            }
            // The id becomes a file name: one with a path in it would read some other file.
            const task = /^[\w-]+$/.test(id) ? await deps.taskStore.getTask(id) : null;
            if (!task || task.status !== "active" || task.parentId) {
                throw new MobilePolicyForbiddenError("Task is not active");
            }
            return;
        }

        if (type === MSG.TASK_DISABLE_FAILED_WORKTREE) {
            const body = asRecord(payload);
            const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
            if (!taskId) {
                throw new MobilePolicyForbiddenError('Field "taskId" is required');
            }
            if (!(await canDisableFailedWorktree(deps.taskStore, taskId))) {
                throw new MobilePolicyForbiddenError(
                    "Task does not have a failed worktree to disable",
                );
            }
            return;
        }

        if (type === MSG.SESSION_CREATE) {
            const body = asRecord(payload);
            if (body.cwd !== undefined) {
                throw new MobilePolicyForbiddenError("Mobile clients cannot specify cwd");
            }
            if (body.shell !== undefined) {
                throw new MobilePolicyForbiddenError("Mobile clients cannot specify shell");
            }
            if (body.editorId !== undefined) {
                throw new MobilePolicyForbiddenError("Mobile clients cannot specify editorId");
            }
            if (body.filePath !== undefined) {
                throw new MobilePolicyForbiddenError("Mobile clients cannot specify filePath");
            }
            if (body.line !== undefined) {
                throw new MobilePolicyForbiddenError("Mobile clients cannot specify line");
            }
            if (body.master !== undefined && typeof body.master !== "boolean") {
                throw new MobilePolicyForbiddenError('Field "master" must be a boolean');
            }
            assertLaunchable(body);
            if (body.master) {
                if (body.taskId || body.projectId) {
                    throw new MobilePolicyForbiddenError(
                        "A master session cannot have a taskId or projectId",
                    );
                }
                return;
            }
            await assertActiveOwner(
                deps.taskStore,
                body,
                "Mobile sessions require an active taskId, a projectId or master",
            );
            return;
        }

        if (type === MSG.CLOSED_CHAT_LIST) {
            await assertActiveOwner(
                deps.taskStore,
                asRecord(payload),
                "Closed chats need an active taskId or projectId",
            );
            return;
        }

        if (type === MSG.CLOSED_CHAT_RESTORE || type === MSG.CLOSED_CHAT_DELETE) {
            // Which chats a phone may touch is checked in the session's queue, where it
            // can't change any more.
            assertSessionId(asRecord(payload));
            return;
        }

        if (type === MSG.CHAT_DRAFT_SAVE || type === MSG.CHAT_DRAFT_LEAVE) {
            // The handler checks the chat, because it answers for a closed one, too.
            assertSessionId(asRecord(payload));
            return;
        }

        if (MOBILE_LIVE_TERMINAL_WS_TYPES.has(type)) {
            assertSessionId(asRecord(payload));
            return;
        }

        const isForEither = MOBILE_ANY_SESSION_WS_TYPES.has(type);
        const isForSdk = isForEither || MOBILE_SDK_SESSION_WS_TYPES.has(type);
        const isForTerminal = isForEither || type === MSG.SESSION_HISTORY;
        if (isForSdk || isForTerminal) {
            const sessionId = assertSessionId(asRecord(payload));
            const eligible =
                (isForSdk && (await deps.isSessionMobileEligible(sessionId))) ||
                (isForTerminal && (await deps.isTerminalMobileEligible(sessionId)));
            if (!eligible) {
                throw new MobilePolicyForbiddenError("Session is not accessible from mobile");
            }
            return;
        }

        throw new MobilePolicyForbiddenError(`Message type "${type}" is not permitted for mobile`);
    };
}

export function createMobileBroadcastFilter(
    isSessionVisible: (sessionId: string) => boolean,
    isTerminalAttached: (clientId: string, sessionId: string) => boolean,
): (event: WsEvent, client: { clientId: string }) => boolean {
    return (event, { clientId }) => {
        if (MOBILE_ALLOWED_GLOBAL_BROADCASTS.has(event.type)) {
            return true;
        }
        const needsAttachment = MOBILE_ATTACHED_TERMINAL_BROADCASTS.has(event.type);
        if (!needsAttachment && !MOBILE_SESSION_SCOPED_BROADCASTS.has(event.type)) return false;
        const payload = event.payload as { sessionId?: unknown } | null | undefined;
        if (!payload || typeof payload.sessionId !== "string") {
            return false;
        }
        const { sessionId } = payload;
        return (
            isSessionVisible(sessionId) &&
            (!needsAttachment || isTerminalAttached(clientId, sessionId))
        );
    };
}
