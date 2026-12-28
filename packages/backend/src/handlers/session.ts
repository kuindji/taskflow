import { isSessionMode, MEDIA_LIMITS, MSG } from "@taskflow/shared";
import type {
    AttachmentUploadCreatePayload,
    MediaUrlCreatePayload,
    SdkBroadcastPayload,
    SdkBroadcastTargetsResponse,
    SdkMediaResource,
    SdkSessionCommandsPayload,
    SdkSessionStartersPayload,
    SdkSessionStartersResponse,
    SdkSessionHistoryPagePayload,
    SdkSessionInterruptPayload,
    SdkSessionVisitPayload,
    SdkSessionItemDetailPayload,
    SdkSessionPromptPayload,
    SdkSessionQueueEditPayload,
    SdkSessionQueuePromotePayload,
    SdkSessionQueueRemovePayload,
    SdkSessionQueueReorderPayload,
    SdkSessionQueueResumePayload,
    SdkSessionRespondRequestPayload,
    SdkSessionAnswerSecretPayload,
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
    SessionSetNotificationsPayload,
    SessionResumePayload,
    SessionSnapshotPayload,
    TerminalAttachPayload,
    TerminalAttachResponse,
    TerminalDetachPayload,
    TerminalResizePayload,
} from "@taskflow/shared";
import type { ClientContext, Router } from "../ws/router";
import type { BroadcastService } from "../services/broadcast-service";
import type { PtyManager } from "../services/pty-manager";
import { assertTerminalGrid } from "../services/terminal-grid";
import { viewerClientOf, type TerminalViewers } from "../services/terminal-viewers";
import type { TaskStore } from "../services/task-store";
import type { createSessionLifecycle } from "../services/session-lifecycle";
import { SendCutOffError, type SdkSessionManager } from "../services/sdk/sdk-session-manager";
import type { ChatDraftService } from "../services/chat-draft-service";
import { parseChatDraftSource } from "./chat-draft";
import { filterMasterSessions } from "../services/instance-filter";
import { assertLaunchKey, createLaunchDedupe, launchScope } from "../services/launch-dedupe";
import { config } from "../config";
import type { MediaAccess, MintPrincipal } from "../services/media/media-access";
import type { RestartResumer } from "../services/restart-resumer";
import type { SecretRequestService } from "../services/secrets/secret-request-service";
import type { AttachmentStore } from "../services/media/attachments";

interface SessionHandlerDeps {
    router: Router;
    ptyManager: PtyManager;
    terminalViewers: TerminalViewers;
    taskStore: TaskStore;
    sessionLifecycle: ReturnType<typeof createSessionLifecycle>;
    sdkSessionManager?: SdkSessionManager;
    mediaAccess?: MediaAccess;
    attachments?: AttachmentStore;
    restartResumer?: Pick<RestartResumer, "resumeNow">;
    /** What a phone's shell runs; `null` when none was found. */
    systemShellPath: string | null;
    secretRequests?: Pick<SecretRequestService, "answer">;
    broadcastService?: BroadcastService;
    chatDrafts?: Pick<ChatDraftService, "messageTaken">;
}

/** At most this many ids per discard request. */
const MAX_DISCARD_IDS = 20;

function isValidSessionMode(mode: unknown): mode is SessionMode | undefined {
    return mode === undefined || isSessionMode(mode);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMediaResource(value: unknown): SdkMediaResource | null {
    if (!isRecord(value)) return null;
    switch (value.kind) {
        case "file":
            return typeof value.path === "string" ? { kind: "file", path: value.path } : null;
        case "tool-output": {
            const { itemId, index } = value;
            if (typeof itemId !== "string" || typeof index !== "number") return null;
            if (!Number.isSafeInteger(index) || index < 0) return null;
            return { kind: "tool-output", itemId, index };
        }
        case "html-render":
            return typeof value.renderId === "string" && /^[a-z0-9-]{1,64}$/.test(value.renderId)
                ? { kind: "html-render", renderId: value.renderId }
                : null;
        case "attachment":
            return typeof value.attachmentId === "string"
                ? { kind: "attachment", attachmentId: value.attachmentId }
                : null;
        default:
            return null;
    }
}

function parseMediaUrlCreate(payload: unknown): MediaUrlCreatePayload {
    const invalid = new Error("Invalid media request");
    if (!isRecord(payload)) throw invalid;
    const { sessionId, download } = payload;
    if (typeof sessionId !== "string" || sessionId.length === 0) throw invalid;
    if (download !== undefined && typeof download !== "boolean") throw invalid;
    const resource = parseMediaResource(payload.resource);
    if (!resource) throw invalid;
    return { sessionId, resource, ...(download !== undefined ? { download } : {}) };
}

function parseAttachmentUploadCreate(payload: unknown): AttachmentUploadCreatePayload {
    const invalid = new Error("Invalid attachment request");
    if (!isRecord(payload)) throw invalid;
    const { sessionId, name, mimeType, sizeBytes } = payload;
    if (typeof sessionId !== "string" || sessionId.length === 0) throw invalid;
    if (typeof name !== "string" || typeof mimeType !== "string") throw invalid;
    if (typeof sizeBytes !== "number") throw invalid;
    return { sessionId, name, mimeType, sizeBytes };
}

function parseAttachmentDiscard(payload: unknown): { sessionId: string; attachmentIds: string[] } {
    const invalid = new Error("Invalid attachment request");
    if (!isRecord(payload)) throw invalid;
    const { sessionId, attachmentIds } = payload;
    if (typeof sessionId !== "string" || sessionId.length === 0) throw invalid;
    if (!Array.isArray(attachmentIds) || attachmentIds.length > MAX_DISCARD_IDS) throw invalid;
    const ids: string[] = [];
    for (const id of attachmentIds) {
        if (typeof id !== "string") throw invalid;
        ids.push(id);
    }
    return { sessionId, attachmentIds: ids };
}

/** Local desktop clients mint for any session, mobile only through its pairing; nobody else. */
function mintPrincipalOf(ctx: ClientContext): MintPrincipal {
    if (ctx.principal === undefined || ctx.principal === "local") return { kind: "local" };
    if (ctx.principal === "mobile" && ctx.mobileSessionId) {
        return { kind: "mobile", mobileSessionId: ctx.mobileSessionId };
    }
    throw new Error("Media URLs are not permitted for this client");
}

export function registerSessionHandlers(deps: SessionHandlerDeps): void {
    const {
        router,
        ptyManager,
        terminalViewers,
        taskStore,
        sessionLifecycle,
        sdkSessionManager,
        mediaAccess,
        attachments,
        restartResumer,
        systemShellPath,
        secretRequests,
        broadcastService,
        chatDrafts,
    } = deps;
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

    function requireBroadcastService(): BroadcastService {
        if (!broadcastService) throw new Error("Broadcasts are not configured");
        return broadcastService;
    }

    function assertNotLiveSdk(sessionId: string): void {
        if (sdkSessionManager?.has(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
    }

    /**
     * Synchronous fast-path for live PTY messages (`SESSION_INPUT`, `TERMINAL_RESIZE`,
     * `SESSION_SNAPSHOT`) so concurrent WebSocket frames never reorder behind an async
     * store scan. Falls back to the durable lookup only when no live PTY exists.
     */
    async function assertNotSdkForPtyOp(sessionId: string): Promise<void> {
        assertNotLiveSdk(sessionId);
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
            cliFallback,
            label,
            prompt,
            cwd,
            cols,
            rows,
            agentOptions,
            editorId,
            filePath,
            line,
            launchId,
            terminalColors,
        } = payload as SessionCreatePayload;
        let { shell } = payload as SessionCreatePayload;
        if (!isValidSessionMode(mode)) {
            throw new Error(`Invalid session mode: ${String(mode)}`);
        }
        if (ctx.principal === "mobile" && type === "shell") {
            if (!systemShellPath) throw new Error("No shell found on this machine");
            shell = systemShellPath;
        }
        if (terminalColors) terminalViewers.setColors(ctx.clientId, terminalColors);
        const start = () =>
            sessionLifecycle.createSessionWithMeta({
                owner: { taskId, projectId, master },
                type,
                mode,
                useDefaultSessionMode: true,
                // A phone starts a terminal only when the owner picks one, so there it fails instead.
                cliFallback: ctx?.principal === "mobile" ? undefined : cliFallback,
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
        assertLaunchKey(launchId, "launchId");
        // Everything that shapes the session; cols/rows only size the first frame.
        const fingerprint = JSON.stringify([
            taskId,
            projectId,
            master,
            type,
            mode,
            cliFallback,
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

    router.register(MSG.SESSION_INPUT, async (payload, ctx) => {
        const { sessionId, data, typed } = payload as SessionInputPayload;
        // A phone's terminal gives no answers, so all it sends was typed.
        const trusted = typed === true || ctx.principal === "mobile";
        assertNotLiveSdk(sessionId);
        sessionLifecycle.assertLiveTerminalForMobile(sessionId, ctx);
        if (ptyManager.has(sessionId)) {
            ptyManager.writeFromClient(sessionId, data, trusted);
            return { success: true };
        }
        if (await sessionLifecycle.isSdkSession(sessionId)) {
            throw new Error("PTY operations are not supported on SDK sessions");
        }
        ptyManager.writeFromClient(sessionId, data, trusted);
        return { success: true };
    });

    router.register(MSG.SESSION_RESUME, async (payload, ctx) => {
        const { sessionId, cols, rows, terminalColors } = payload as SessionResumePayload;
        if (terminalColors) terminalViewers.setColors(ctx.clientId, terminalColors);
        return {
            sessionId: await (restartResumer?.resumeNow(sessionId, cols, rows, ctx) ??
                sessionLifecycle.resumeSession(sessionId, cols, rows, ctx)),
        };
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

    router.register(MSG.SESSION_SET_NOTIFICATIONS, async (payload, ctx) => {
        const { sessionId, notifications } = payload as SessionSetNotificationsPayload;
        if (notifications !== "on" && notifications !== "off" && notifications !== null) {
            throw new Error("Invalid notifications value");
        }
        if (!(await sessionLifecycle.setSessionNotifications(sessionId, notifications, ctx))) {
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
        assertNotLiveSdk(sessionId);
        if (ptyManager.has(sessionId)) {
            terminalViewers.legacyResize(sessionId, { cols, rows });
            return { success: true };
        }
        await assertNotSdkForPtyOp(sessionId);
        terminalViewers.legacyResize(sessionId, { cols, rows });
        return { success: true };
    });

    router.register(MSG.TERMINAL_ATTACH, async (payload, ctx): Promise<TerminalAttachResponse> => {
        const { sessionId, cols, rows, colors } = payload as TerminalAttachPayload;
        assertNotLiveSdk(sessionId);
        sessionLifecycle.assertLiveTerminalForMobile(sessionId, ctx);
        if (colors) terminalViewers.setColors(ctx.clientId, colors);
        const size =
            cols === undefined && rows === undefined
                ? null
                : { cols: cols ?? Number.NaN, rows: rows ?? Number.NaN };
        // Before the lookup, so that a detach sent right after can't overtake it.
        const grid = terminalViewers.attach(viewerClientOf(ctx), sessionId, size);
        if (grid) return { grid };
        try {
            await assertNotSdkForPtyOp(sessionId);
        } catch (error) {
            terminalViewers.detach(ctx.clientId, sessionId);
            throw error;
        }
        // The process may have started meanwhile.
        const started = ptyManager.getGrid(sessionId);
        return { grid: started && { cols: started.cols, rows: started.rows } };
    });

    router.register(MSG.TERMINAL_DETACH, async (payload, ctx) => {
        const { sessionId } = payload as TerminalDetachPayload;
        terminalViewers.detach(ctx.clientId, sessionId);
        return { success: true };
    });

    router.register(MSG.SESSION_HISTORY, async (payload, ctx) => {
        const { taskId, projectId, master, sessionId, fit } = payload as SessionHistoryPayload;
        if (fit) assertTerminalGrid(fit);
        const ownerId = master ? "master" : (taskId ?? projectId);
        if (!ownerId || (!master && taskId && projectId)) {
            throw new Error("Exactly one of taskId, projectId, or master is required");
        }
        assertNotLiveSdk(sessionId);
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
        return sessionLifecycle.readSessionHistory(sessionId, ownerId, { fit, callerCtx: ctx });
    });

    router.register(MSG.SESSION_SNAPSHOT, async (payload, ctx) => {
        const { sessionId, scrollback } = payload as SessionSnapshotPayload;
        assertNotLiveSdk(sessionId);
        sessionLifecycle.assertLiveTerminalForMobile(sessionId, ctx);
        await assertNotSdkForPtyOp(sessionId);
        const snapshot = await ptyManager.getSnapshot(sessionId, { scrollback });
        // Its owner may be on its way out meanwhile.
        sessionLifecycle.assertLiveTerminalForMobile(sessionId, ctx);
        return snapshot;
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
        const { sessionId, cursor, limitBytes, imageCandidatesOnly } =
            payload as SdkSessionHistoryPagePayload;
        return requireSdkManager().getHistoryPage(
            sessionId,
            cursor,
            limitBytes,
            ctx,
            imageCandidatesOnly === true,
        );
    });

    const CLIENT_MESSAGE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

    router.register(MSG.SDK_SESSION_PROMPT, async (payload, ctx) => {
        const { sessionId, text, attachments, mode, clientMessageId, draft } =
            payload as SdkSessionPromptPayload;
        if (typeof text !== "string") {
            throw new Error('Field "text" must be a string');
        }
        if (
            attachments !== undefined &&
            (!Array.isArray(attachments) ||
                attachments.length > MEDIA_LIMITS.maxAttachments ||
                !attachments.every((id) => typeof id === "string" && id.length > 0))
        ) {
            throw new Error(
                `Field "attachments" must be at most ${MEDIA_LIMITS.maxAttachments} non-empty strings`,
            );
        }
        if (mode !== undefined && mode !== "queue" && mode !== "steer") {
            throw new Error('Field "mode" must be "queue" or "steer"');
        }
        if (
            clientMessageId !== undefined &&
            (typeof clientMessageId !== "string" ||
                !CLIENT_MESSAGE_ID_PATTERN.test(clientMessageId))
        ) {
            throw new Error('Field "clientMessageId" must be 8-64 URL-safe characters');
        }
        const source = draft === undefined ? null : parseChatDraftSource(draft);
        const manager = requireSdkManager();
        // Here and not in `sendPrompt`: a broadcast or an agent's message never empties a draft.
        const noteTaken = async () => {
            try {
                await chatDrafts?.messageTaken(sessionId, {
                    text,
                    clientMessageId: clientMessageId ?? null,
                    source,
                });
            } catch (error) {
                console.error(`[session] Failed to empty the draft of ${sessionId}:`, error);
            }
        };
        try {
            const answer = await manager.sendPrompt(sessionId, text, ctx, {
                attachments,
                mode,
                clientMessageId,
            });
            // Before the answer, so the sender knows by then what is left of its draft.
            await noteTaken();
            return answer;
        } catch (error) {
            const isKept =
                error instanceof SendCutOffError
                    ? error.isKept
                    : clientMessageId !== undefined &&
                      manager.hasQueuedMessage(sessionId, clientMessageId);
            if (isKept) await noteTaken();
            throw error;
        }
    });

    router.register(
        MSG.SDK_BROADCAST_TARGETS,
        async (_payload, ctx): Promise<SdkBroadcastTargetsResponse> => ({
            count: await requireBroadcastService().countTargets(ctx),
        }),
    );

    router.register(MSG.SDK_BROADCAST, async (payload, ctx) =>
        requireBroadcastService().broadcast(payload as SdkBroadcastPayload, ctx),
    );

    router.register(MSG.SDK_SESSION_QUEUE_EDIT, async (payload, ctx) => {
        const {
            sessionId,
            promptId,
            expectedRevision,
            text,
            keepAttachmentIds,
            attachments,
            promote,
        } = payload as SdkSessionQueueEditPayload;
        if (typeof promptId !== "string" || promptId.length === 0) {
            throw new Error('Field "promptId" must be a non-empty string');
        }
        if (
            expectedRevision !== undefined &&
            (typeof expectedRevision !== "number" ||
                !Number.isInteger(expectedRevision) ||
                expectedRevision < 1)
        ) {
            throw new Error('Field "expectedRevision" must be a positive integer');
        }
        if (typeof text !== "string") {
            throw new Error('Field "text" must be a string');
        }
        if (
            keepAttachmentIds !== undefined &&
            (!Array.isArray(keepAttachmentIds) ||
                keepAttachmentIds.length > MEDIA_LIMITS.maxAttachments ||
                !keepAttachmentIds.every((id) => typeof id === "string" && id.length > 0))
        ) {
            throw new Error(
                `Field "keepAttachmentIds" must be at most ${MEDIA_LIMITS.maxAttachments} non-empty strings`,
            );
        }
        if (
            attachments !== undefined &&
            (!Array.isArray(attachments) ||
                attachments.length > MEDIA_LIMITS.maxAttachments ||
                !attachments.every((id) => typeof id === "string" && id.length > 0))
        ) {
            throw new Error(
                `Field "attachments" must be at most ${MEDIA_LIMITS.maxAttachments} non-empty strings`,
            );
        }
        if (promote !== undefined && typeof promote !== "boolean") {
            throw new Error('Field "promote" must be a boolean');
        }
        return requireSdkManager().editQueuedPrompt(
            sessionId,
            { promptId, expectedRevision, text, keepAttachmentIds, attachments, promote },
            ctx,
        );
    });

    router.register(MSG.SDK_SESSION_QUEUE_REMOVE, async (payload, ctx) => {
        const { sessionId, promptId } = payload as SdkSessionQueueRemovePayload;
        if (typeof promptId !== "string" || promptId.length === 0) {
            throw new Error('Field "promptId" must be a non-empty string');
        }
        await requireSdkManager().removeQueuedPrompt(sessionId, promptId, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_QUEUE_REORDER, async (payload, ctx) => {
        const { sessionId, promptId, beforePromptId } = payload as SdkSessionQueueReorderPayload;
        if (typeof promptId !== "string" || promptId.length === 0) {
            throw new Error('Field "promptId" must be a non-empty string');
        }
        if (
            beforePromptId !== null &&
            (typeof beforePromptId !== "string" || beforePromptId.length === 0)
        ) {
            throw new Error('Field "beforePromptId" must be a non-empty string or null');
        }
        await requireSdkManager().reorderQueuedPrompt(sessionId, promptId, beforePromptId, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_QUEUE_RESUME, async (payload, ctx) => {
        const { sessionId, promptId } = payload as SdkSessionQueueResumePayload;
        if (promptId !== undefined && (typeof promptId !== "string" || promptId.length === 0)) {
            throw new Error('Field "promptId" must be a non-empty string');
        }
        await requireSdkManager().resumeQueue(sessionId, promptId, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_QUEUE_PROMOTE, async (payload, ctx) => {
        const { sessionId, promptId } = payload as SdkSessionQueuePromotePayload;
        if (typeof promptId !== "string" || promptId.length === 0) {
            throw new Error('Field "promptId" must be a non-empty string');
        }
        await requireSdkManager().promoteQueuedPrompt(sessionId, promptId, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_INTERRUPT, async (payload, ctx) => {
        const { sessionId, force, turnId } = payload as SdkSessionInterruptPayload;
        const expectedTurnId = typeof turnId === "string" && turnId.length > 0 ? turnId : undefined;
        await requireSdkManager().interrupt(sessionId, { force, turnId: expectedTurnId }, ctx);
        return { success: true };
    });

    router.register(MSG.SDK_SESSION_VISIT, async (payload, ctx) => {
        const { sessionId, outcome } = payload as SdkSessionVisitPayload;
        if (typeof outcome !== "string") throw new Error("outcome is required");
        return requireSdkManager().visit(sessionId, outcome, ctx);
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

    if (secretRequests) {
        // The payload holds the value: it goes nowhere but to the service.
        router.register(MSG.SDK_SESSION_ANSWER_SECRET, async (payload, ctx) => {
            const { sessionId, requestId, reply } = payload as SdkSessionAnswerSecretPayload;
            await secretRequests.answer(sessionId, requestId, reply, ctx);
            return { success: true };
        });
    }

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

    router.register(MSG.SDK_SESSION_FILE_PREVIEW, async (payload, ctx) => {
        if (
            !isRecord(payload) ||
            typeof payload.sessionId !== "string" ||
            typeof payload.path !== "string"
        ) {
            throw new Error("Invalid file preview request");
        }
        return sessionLifecycle.previewChatFile(payload.sessionId.trim(), payload.path, ctx);
    });

    router.register(MSG.SDK_SESSION_ITEM_DETAIL, async (payload, ctx) => {
        const { sessionId, itemId, field, offset, limit } = payload as SdkSessionItemDetailPayload;
        return requireSdkManager().getItemDetail(sessionId, itemId, field, offset, limit, ctx);
    });

    router.register(
        MSG.SDK_SESSION_STARTERS,
        async (payload, ctx): Promise<SdkSessionStartersResponse> => {
            const { sessionId } = payload as SdkSessionStartersPayload;
            return { starters: await sessionLifecycle.chatStarters(sessionId, ctx) };
        },
    );

    router.register(MSG.SDK_SESSION_COMMANDS, async (payload, ctx) => {
        const { sessionId } = payload as SdkSessionCommandsPayload;
        return requireSdkManager().listCommands(sessionId, ctx);
    });

    if (mediaAccess) {
        // `MediaError` reaches the client as `Media <code>` (not-found | forbidden | not-media).
        router.register(MSG.MEDIA_URL_CREATE, async (payload, ctx) => {
            const principal = mintPrincipalOf(ctx);
            const { sessionId, resource, download } = parseMediaUrlCreate(payload);
            return mediaAccess.mint(principal, sessionId, resource, { download });
        });
    }

    if (attachments) {
        router.register(MSG.ATTACHMENT_UPLOAD_CREATE, async (payload, ctx) => {
            const principal = mintPrincipalOf(ctx);
            const { sessionId, ...input } = parseAttachmentUploadCreate(payload);
            return attachments.createUpload(principal, sessionId, input);
        });
        router.register(MSG.ATTACHMENT_DISCARD, async (payload, ctx) => {
            mintPrincipalOf(ctx);
            const { sessionId, attachmentIds } = parseAttachmentDiscard(payload);
            await attachments.discard(sessionId, attachmentIds);
            return { success: true };
        });
    }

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
            outcomes: sdkManager.getUnseenOutcomes(principal),
            since: sdkManager.getPendingRequestTimes(principal),
            approvals: sdkManager.getPendingApprovals(principal),
            outcomeTimes: sdkManager.getUnseenOutcomeTimes(principal),
        };
    });
}
