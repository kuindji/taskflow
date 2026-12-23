import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG } from "@taskflow/shared";
import { Alert } from "react-native";

export interface CloseSessionOptions {
    transport: SdkTransport;
    sessionId: string;
    label: string;
    interrupted: boolean;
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

/** Confirmation title and body copy for closing an SDK session from mobile. */
export function closeSessionAlertCopy(
    label: string,
    interrupted: boolean,
    restorable: boolean,
): { title: string; message: string } {
    const trimmed = label.trim();
    const title = `Close ${trimmed || "this session"}?`;
    if (!restorable) {
        const gone = "The master workspace keeps no closed chats, so you can't restore it.";
        return { title, message: interrupted ? gone : `This stops the agent. ${gone}` };
    }
    const message = interrupted
        ? "You can restore it from Chats for 30 days."
        : "This stops the agent. You can restore the chat from Chats for 30 days.";
    return { title, message };
}

/** Sends one `MSG.SESSION_CLOSE` at a time per session id, refreshes tasks, and reports completion or error. */
export async function executeCloseSession(options: CloseSessionOptions): Promise<boolean> {
    const { transport, sessionId, refreshTasks, onClosed, onError } = options;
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

/** Prompts for confirmation before closing an SDK session on the connected machine. */
export function confirmAndCloseSession(options: CloseSessionOptions): void {
    if (closingSessionIds.has(options.sessionId)) return;
    const { title, message } = closeSessionAlertCopy(
        options.label,
        options.interrupted,
        options.restorable,
    );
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
