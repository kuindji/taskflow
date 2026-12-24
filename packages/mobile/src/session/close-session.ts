import type { SdkTransport } from "@taskflow/session-ui/core";
import { AGENT_DISPLAY_NAMES, isAgentType, MSG, type SessionRef } from "@taskflow/shared";
import { Alert } from "react-native";

type ClosingSession = Pick<SessionRef, "id" | "type" | "label" | "mode" | "state" | "messaged">;

export interface CloseSessionOptions {
    transport: SdkTransport;
    session: ClosingSession;
    /** Whether its workspace keeps closed chats (see `closedChatOwner`). */
    restorable: boolean;
    refreshTasks: (transport: SdkTransport) => Promise<void>;
    onConfirm?: () => void;
    onClosed?: () => void;
    onError?: (message: string) => void;
}

const closingSessionIds = new Set<string>();

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function closeSessionMessage(
    session: Omit<ClosingSession, "id">,
    restorable: boolean,
): string | undefined {
    const isInterrupted = session.state === "interrupted";
    if (!isAgentType(session.type)) {
        if (isInterrupted) return undefined;
        return session.type === "shell"
            ? "This stops the shell and anything running in it."
            : "This stops the editor.";
    }
    // A terminal nothing was sent in doesn't become a closed chat.
    const isKept = session.mode === "sdk" || session.messaged !== false;
    const gone = "The master workspace keeps no closed chats, so you can't restore it.";
    if (isInterrupted) {
        if (!isKept) return undefined;
        return restorable ? "You can restore it from Chats for 30 days." : gone;
    }
    const name = session.mode === "sdk" ? "the agent" : AGENT_DISPLAY_NAMES[session.type];
    const stops = `This stops ${name}.`;
    if (!isKept) return stops;
    return `${stops} ${restorable ? "You can restore the chat from Chats for 30 days." : gone}`;
}

/** What the owner is asked before a session closes. */
export function closeSessionAlertCopy(
    session: Omit<ClosingSession, "id">,
    restorable: boolean,
): {
    title: string;
    message: string | undefined;
} {
    return {
        title: `Close ${session.label.trim() || "this session"}?`,
        message: closeSessionMessage(session, restorable),
    };
}

/** Sends one `MSG.SESSION_CLOSE` at a time per session id, refreshes tasks, and reports completion or error. */
export async function executeCloseSession(options: CloseSessionOptions): Promise<boolean> {
    const { transport, refreshTasks, onClosed, onError } = options;
    const sessionId = options.session.id;
    if (closingSessionIds.has(sessionId)) return false;
    closingSessionIds.add(sessionId);
    try {
        try {
            await transport.sendRequest(MSG.SESSION_CLOSE, { sessionId });
        } finally {
            // Once closed, the chat can be restored with this id and closed again.
            closingSessionIds.delete(sessionId);
        }
        await refreshTasks(transport);
        onClosed?.();
        return true;
    } catch (error) {
        const message = errorMessage(error);
        if (onError) onError(message);
        else Alert.alert("Couldn't close session", message);
        return false;
    }
}

/** Prompts for confirmation before closing a session on the connected machine. */
export function confirmAndCloseSession(options: CloseSessionOptions): void {
    if (closingSessionIds.has(options.session.id)) return;
    const { title, message } = closeSessionAlertCopy(options.session, options.restorable);
    Alert.alert(title, message, [
        { text: "Cancel", style: "cancel" },
        {
            text: "Close session",
            style: "destructive",
            onPress: () => {
                options.onConfirm?.();
                void executeCloseSession(options);
            },
        },
    ]);
}
