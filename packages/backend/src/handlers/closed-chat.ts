import { isAgentType, MSG } from "@taskflow/shared";
import type {
    ClosedChat,
    ClosedChatDeletePayload,
    ClosedChatListPayload,
    ClosedChatListResponse,
    ClosedChatRestorePayload,
    ClosedChatRestoreResponse,
    SessionOwnerRef,
} from "@taskflow/shared";
import type { ClosedChatEntry, ClosedChatStore } from "../services/closed-chat-store";
import type { createSessionLifecycle } from "../services/session-lifecycle";
import type { TerminalViewers } from "../services/terminal-viewers";
import type { Router } from "../ws/router";

interface ClosedChatHandlerDeps {
    router: Router;
    closedChats: ClosedChatStore;
    sessionLifecycle: ReturnType<typeof createSessionLifecycle>;
    terminalViewers: Pick<TerminalViewers, "setColors">;
}

function ownerOf({ taskId, projectId }: ClosedChatListPayload): SessionOwnerRef {
    if (taskId && !projectId) return { taskId };
    if (projectId && !taskId) return { projectId };
    throw new Error("Either 'taskId' or 'projectId' is required");
}

/** Field by field: paths, agent options and native ids stay on this machine. */
function toClosedChat({ ref, closedAt, restoreError }: ClosedChatEntry): ClosedChat | null {
    if (!isAgentType(ref.type)) return null;
    return {
        id: ref.id,
        type: ref.type,
        mode: ref.mode ?? "cli",
        label: ref.label,
        createdAt: ref.createdAt,
        closedAt,
        restorable: !restoreError,
        ...(restoreError && { reason: restoreError }),
    };
}

function registerClosedChatHandlers({
    router,
    closedChats,
    sessionLifecycle,
    terminalViewers,
}: ClosedChatHandlerDeps): void {
    router.register(MSG.CLOSED_CHAT_LIST, async (payload): Promise<ClosedChatListResponse> => ({
        chats: closedChats
            .list(ownerOf(payload as ClosedChatListPayload))
            .map(toClosedChat)
            .filter((chat) => chat !== null),
    }));

    router.register(
        MSG.CLOSED_CHAT_RESTORE,
        async (payload, ctx): Promise<ClosedChatRestoreResponse> => {
            const { sessionId, cols, rows, terminalColors } = payload as ClosedChatRestorePayload;
            if (terminalColors) terminalViewers.setColors(ctx.clientId, terminalColors);
            return sessionLifecycle.restoreClosedChat(sessionId, { cols, rows, callerCtx: ctx });
        },
    );

    router.register(MSG.CLOSED_CHAT_DELETE, async (payload, ctx) => {
        const { sessionId } = payload as ClosedChatDeletePayload;
        await sessionLifecycle.deleteClosedChat(sessionId, ctx);
        return { success: true };
    });
}

export { registerClosedChatHandlers };
