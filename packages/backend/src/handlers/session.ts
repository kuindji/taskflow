import { isSessionMode, MSG } from "@taskflow/shared";
import type {
    SdkSessionHistoryPagePayload,
    SdkSessionInterruptPayload,
    SdkSessionItemDetailPayload,
    SdkSessionPromptPayload,
    SdkSessionRespondRequestPayload,
    SdkSessionSetConfigPayload,
    SdkSessionSubscribePayload,
    SdkSessionTranscriptPayload,
    SdkSessionUnsubscribePayload,
    SessionClosePayload,
    SessionCreatePayload,
    SessionHistoryPayload,
    SessionInputPayload,
    SessionMode,
    SessionMovePayload,
    SessionRenamePayload,
    SessionResumePayload,
    SessionSnapshotPayload,
    TerminalResizePayload,
} from "@taskflow/shared";
import type { ClientContext, Router } from "../ws/router";
import type { PtyManager } from "../services/pty-manager";
import type { TaskStore } from "../services/task-store";
import type { createSessionLifecycle } from "../services/session-lifecycle";
import type { SdkSessionManager } from "../services/sdk/sdk-session-manager";
import { filterMasterSessions } from "../services/instance-filter";
import { createLaunchDedupe } from "../services/launch-dedupe";
import { config } from "../config";

interface SessionHandlerDeps {
    router: Router;
    ptyManager: PtyManager;
    taskStore: TaskStore;
    sessionLifecycle: ReturnType<typeof createSessionLifecycle>;
    sdkSessionManager?: SdkSessionManager;
}

function isValidSessionMode(mode: unknown): mode is SessionMode | undefined {
    return mode === undefined || isSessionMode(mode);
}

const MAX_LAUNCH_ID_LENGTH = 128;

/** Launch ids are scoped per pairing (stable across phone reconnects) or to the desktop. */
function launchScope(ctx: ClientContext): string {
    return ctx.principal === "mobile" ? `mobile:${ctx.mobileSessionId ?? ""}` : "local";
}

export function registerSessionHandlers(deps: SessionHandlerDeps): void {
    const { router, ptyManager, taskStore, sessionLifecycle, sdkSessionManager } = deps;
    const sessionLaunches = createLaunchDedupe<{ sessionId: string; mode: SessionMode }>({
        ttlMs: 10 * 60_000,
        maxEntries: 200,
        // A retry long after a lost reply must still find a session that is running.
        keep: ({ sessionId }) =>
            (sdkSessionManager?.has(sessionId) ?? false) || ptyManager.has(sessionId),
    });

    function requireSdkManager(): SdkSessionManager {
        if (!sdkSessionManager) {
            throw new Error("SDK session manager is not configured");
        }
        return sdkSessionManager;
    }

    /**
     * Synchronous fast-path for live PTY messages (`SESSION_INPUT`, `TERMINAL_RESIZE`,
     * `SESSION_SNAPSHOT`) so concurrent WebSocket frames never reorder behind an async
     * store scan. Falls back to the durable lookup only when no live PTY exists.
     */
    async function assertNotSdkForPtyOp(sessionId: string): Promise<void> {
        if (sdkSessionManager?.has(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
        if (ptyManager.has(sessionId)) {
            return;
        }
        if (await sessionLifecycle.isSdkSession(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
    }

    router.register(MSG.SESSION_CREATE, async (payload, ctx) => {
        const {
            taskId,
            projectId,
            master,
            type,
            mode,
            label,
            prompt,
            shell,
            cwd,
            cols,
            rows,
            agentOptions,
            editorId,
            filePath,
            line,
            launchId,
        } = payload as SessionCreatePayload;
        if (!isValidSessionMode(mode)) {
            throw new Error(`Invalid session mode: ${String(mode)}`);
        }
        const start = () =>
            sessionLifecycle.createSessionWithMeta({
                owner: { taskId, projectId, master },
                type,
                mode,
                useDefaultSessionMode: true,
                label,
                prompt,
                shell,
                cwd,
                agentOptions,
                cols,
                rows,
                editorId,
                filePath,
                line,
                callerCtx: ctx,
            });
        if (launchId === undefined) return start();
        if (
            typeof launchId !== "string" ||
            launchId.length === 0 ||
            launchId.length > MAX_LAUNCH_ID_LENGTH
        ) {
            throw new Error("Invalid launchId");
        }
        // Everything that shapes the session; cols/rows only size the first frame.
        const fingerprint = JSON.stringify([
            taskId,
            projectId,
            master,
            type,
            mode,
            label,
            prompt,
            shell,
            cwd,
            agentOptions,
            editorId,
            filePath,
            line,
        ]);
        return sessionLaunches.run(`${launchScope(ctx)}:${launchId}`, fingerprint, start);
    });

    router.register(MSG.SESSION_INPUT, async (payload) => {
        const { sessionId, data } = payload as SessionInputPayload;
        if (sdkSessionManager?.has(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
        if (ptyManager.has(sessionId)) {
            ptyManager.write(sessionId, data);
            return { success: true };
        }
        if (await sessionLifecycle.isSdkSession(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
        ptyManager.write(sessionId, data);
        return { success: true };
    });

    router.register(MSG.SESSION_RESUME, async (payload, ctx) => {
        const { sessionId, cols, rows } = payload as SessionResumePayload;
        return { sessionId: await sessionLifecycle.resumeSession(sessionId, cols, rows, ctx) };
    });

    router.register(MSG.SESSION_CLOSE, async (payload, ctx) => {
        const { sessionId } = payload as SessionClosePayload;
        await sessionLifecycle.closeClientSession(sessionId, ctx);
        return { success: true };
    });

    router.register(MSG.SESSION_RENAME, async (payload, ctx) => {
        const { sessionId, label } = payload as SessionRenamePayload;
        if (!(await sessionLifecycle.renameSession(sessionId, label, ctx))) {
            throw new Error(`Session not found: ${sessionId}`);
        }
        return { success: true };
    });

    router.register(MSG.SESSION_MOVE, async (payload) => {
        const { sessionId, taskId, projectId, master } = payload as SessionMovePayload;
        await sessionLifecycle.moveSession(sessionId, { taskId, projectId, master });
        return { success: true };
    });

    router.register(MSG.TERMINAL_RESIZE, async (payload) => {
        const { sessionId, cols, rows } = payload as TerminalResizePayload;
        if (sdkSessionManager?.has(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
        if (ptyManager.has(sessionId)) {
            ptyManager.resize(sessionId, cols, rows);
            return { success: true };
        }
        await assertNotSdkForPtyOp(sessionId);
        ptyManager.resize(sessionId, cols, rows);
        return { success: true };
    });

    router.register(MSG.SESSION_HISTORY, async (payload) => {
        const { taskId, projectId, master, sessionId } = payload as SessionHistoryPayload;
        const ownerId = master ? "master" : (taskId ?? projectId);
        if (!ownerId || (!master && taskId && projectId)) {
            throw new Error("Exactly one of taskId, projectId, or master is required");
        }
        if (sdkSessionManager?.has(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
        if (!ptyManager.has(sessionId)) {
            // Check only the supplied owner rather than scanning every task on disk.
            const ownerSessions = master
                ? taskStore.getMasterSessions()
                : taskId
                  ? (await taskStore.getTask(taskId))?.sessions
                  : projectId
                    ? (await taskStore.getProject(projectId))?.sessions
                    : undefined;
            const ref = ownerSessions?.find((session) => session.id === sessionId);
            if (ref?.mode === "sdk") {
                throw new Error("PTY operations are not supported on SDK sessions");
            }
        }
        return sessionLifecycle.readSessionHistory(sessionId, ownerId);
    });

    router.register(MSG.SESSION_SNAPSHOT, async (payload) => {
        const { sessionId } = payload as SessionSnapshotPayload;
        await assertNotSdkForPtyOp(sessionId);
        return await ptyManager.getSnapshot(sessionId);
    });

    router.register(MSG.MASTER_SESSIONS_LIST, async () => {
        return {
            sessions: filterMasterSessions(taskStore.getMasterSessions(), config.instanceId),
        };
    });

    // --- SDK Session handlers ---

    router.register(MSG.SDK_SESSION_SUBSCRIBE, async (payload, ctx) => {
        const { sessionId, afterGeneration, afterSequence } = payload as SdkSessionSubscribePayload;
        return requireSdkManager().subscribe(ctx.clientId, sessionId, {
            afterGeneration,
            afterSequence,
            callerCtx: ctx,
        });
    });

    router.register(MSG.SDK_SESSION_UNSUBSCRIBE, async (payload, ctx) => {
        const { sessionId } = payload as SdkSessionUnsubscribePayload;
        requireSdkManager().unsubscribe(ctx.clientId, sessionId);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_TRANSCRIPT, async (payload, ctx) => {
        const { sessionId } = payload as SdkSessionTranscriptPayload;
        return requireSdkManager().getTranscript(sessionId, ctx);
    });

    router.register(MSG.SDK_SESSION_HISTORY_PAGE, async (payload, ctx) => {
        const { sessionId, cursor, limitBytes } = payload as SdkSessionHistoryPagePayload;
        return requireSdkManager().getHistoryPage(sessionId, cursor, limitBytes, ctx);
    });

    router.register(MSG.SDK_SESSION_PROMPT, async (payload, ctx) => {
        const { sessionId, text } = payload as SdkSessionPromptPayload;
        if (typeof text !== "string") {
            throw new Error('Field "text" must be a string');
        }
        await requireSdkManager().sendPrompt(sessionId, text, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_INTERRUPT, async (payload, ctx) => {
        const { sessionId, force } = payload as SdkSessionInterruptPayload;
        await requireSdkManager().interrupt(sessionId, { force }, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_RESPOND_REQUEST, async (payload, ctx) => {
        const { sessionId, requestId, decision, feedback, answers } =
            payload as SdkSessionRespondRequestPayload;
        await requireSdkManager().respondRequest(
            sessionId,
            { requestId, decision, feedback, answers },
            ctx,
        );
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_SET_CONFIG, async (payload, ctx) => {
        const { sessionId, model, effort, permissionMode, approvalPolicy, sandbox, mode, options } =
            payload as SdkSessionSetConfigPayload;
        await requireSdkManager().setConfig(
            sessionId,
            { model, effort, permissionMode, approvalPolicy, sandbox, mode, options },
            ctx,
        );
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_ITEM_DETAIL, async (payload, ctx) => {
        const { sessionId, itemId, field, offset, limit } = payload as SdkSessionItemDetailPayload;
        return requireSdkManager().getItemDetail(sessionId, itemId, field, offset, limit, ctx);
    });

    router.register(MSG.SDK_PENDING_REQUESTS_LIST, async (_payload, ctx) => {
        const sdkManager = requireSdkManager();
        const principal = ctx.principal ?? "local";
        const statuses = sdkManager.getGlobalSessionStatuses(principal);
        if (principal === "mobile") {
            Object.assign(statuses, sessionLifecycle.getCliStatuses());
        }
        return {
            counts: sdkManager.getPendingRequestCounts(principal),
            statuses,
            kinds: sdkManager.getPendingRequestKinds(principal),
        };
    });
}
