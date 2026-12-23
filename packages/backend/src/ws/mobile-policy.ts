import { MSG, supportsSdkMode, type WsEvent } from "@taskflow/shared";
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
    MSG.USAGE_LIMITS_GET,
    // Added without a new MOBILE_PROTOCOL_VERSION: that would make the phone refuse every older
    // machine, and a phone that is refused this list simply shows no actions.
    MSG.FLOW_ACTIONS_LIST,
]);

const MOBILE_SCOPED_SESSION_WS_TYPES = new Set<string>([
    MSG.SESSION_RESUME,
    MSG.SESSION_CLOSE,
    MSG.SESSION_RENAME,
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
    MSG.SDK_SESSION_COMMANDS,
    MSG.MEDIA_URL_CREATE,
    MSG.ATTACHMENT_UPLOAD_CREATE,
    MSG.ATTACHMENT_DISCARD,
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
]);

const MOBILE_SESSION_SCOPED_BROADCASTS = new Set<string>([
    MSG.SESSION_STATUS,
    MSG.SESSION_EXITED,
    MSG.SDK_PENDING_REQUESTS_CHANGED,
    MSG.SDK_SESSION_QUEUE_CHANGED,
]);

/**
 * Enforces the explicit HTTP allowlist for mobile principals:
 * - `mobile-public`: ONLY `POST /api/mobile/pair/exchange`
 * - `mobile`: ONLY `GET /api/mobile/auth/status` and `POST /api/mobile/auth/logout`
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
    return false;
}

export interface MobileWsGuardDeps {
    taskStore: TaskStore;
    isMobileEnabled: () => boolean;
    isMobileSessionActive: (mobileSessionId: string) => boolean;
    isSessionMobileEligible: (sessionId: string) => Promise<boolean>;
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

        if (MOBILE_ALLOWED_READ_WS_TYPES.has(type)) {
            return;
        }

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
            if (body.mode !== "sdk") {
                throw new MobilePolicyForbiddenError(
                    'Mobile clients may only launch sessions with mode "sdk"',
                );
            }
            if (!supportsSdkMode(body.type)) {
                throw new MobilePolicyForbiddenError(
                    `Agent type "${String(body.type)}" does not support SDK mode`,
                );
            }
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

        if (MOBILE_SCOPED_SESSION_WS_TYPES.has(type)) {
            const eligible = await deps.isSessionMobileEligible(assertSessionId(asRecord(payload)));
            if (!eligible) {
                throw new MobilePolicyForbiddenError("Session is not accessible from mobile");
            }
            return;
        }

        throw new MobilePolicyForbiddenError(`Message type "${type}" is not permitted for mobile`);
    };
}

export function createMobileBroadcastFilter(
    isSessionVisibleToMobileBroadcast: (sessionId: string) => boolean,
): (event: WsEvent) => boolean {
    return (event) => {
        if (MOBILE_ALLOWED_GLOBAL_BROADCASTS.has(event.type)) {
            return true;
        }
        if (MOBILE_SESSION_SCOPED_BROADCASTS.has(event.type)) {
            const payload = event.payload as { sessionId?: unknown } | null | undefined;
            if (!payload || typeof payload.sessionId !== "string") {
                return false;
            }
            return isSessionVisibleToMobileBroadcast(payload.sessionId);
        }
        return false;
    };
}
