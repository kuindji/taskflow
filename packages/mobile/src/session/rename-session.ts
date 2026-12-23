import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type SessionRenamePayload, type SessionRef } from "@taskflow/shared";
import { Alert } from "react-native";

import { errorMessage } from "../lib/composer-state";

/** Asks for a new name, starting from the current one. An empty name changes nothing. */
export function promptRenameSession(
    transport: SdkTransport,
    session: Pick<SessionRef, "id" | "label">,
): void {
    const rename = (name: string | undefined): void => {
        const label = name?.trim() ?? "";
        if (label === "" || label === session.label) return;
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
