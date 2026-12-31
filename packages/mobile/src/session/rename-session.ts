import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type SessionRenamePayload, type SessionRef } from "@taskflow/shared";
import { Alert } from "react-native";

import { errorMessage } from "../lib/composer-state";

/**
 * Asks for a new name, starting from the current one. An empty name changes nothing. Confirming a
 * default name keeps it: no generated name replaces it.
 */
export function promptRenameSession(
    transport: SdkTransport,
    session: Pick<SessionRef, "id" | "label" | "labelSource">,
): void {
    const rename = (name: string | undefined): void => {
        const label = name?.trim() ?? "";
        if (label === "") return;
        if (label === session.label && session.labelSource !== "default") return;
        const payload: SessionRenamePayload = { sessionId: session.id, label };
        transport.sendRequest(MSG.SESSION_RENAME, payload).catch((error: unknown) => {
            Alert.alert("Couldn't rename session", errorMessage(error));
        });
    };
    Alert.prompt(
        "Rename session",
        undefined,
        [
            { text: "Cancel", style: "cancel" },
            { text: "Rename", onPress: rename },
        ],
        "plain-text",
        session.label,
    );
}
