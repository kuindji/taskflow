import { useIsFocused } from "@react-navigation/native";
import { useEffect } from "react";
import { AppState } from "react-native";

import { useConnection } from "../connection/useConnection";

/**
 * Tells when the owner leaves the chat, so an unsent answer is listed at once: another screen or
 * chat, or the app in the background. The app switcher (`inactive`) and a sheet over the chat don't
 * count. `sessionKey` is null for a session without a chat.
 */
export function useChatLeft(sessionKey: string | null): void {
    const { chatShown, chatLeft, flushDrafts } = useConnection();
    const isFocused = useIsFocused();
    useEffect(() => {
        if (sessionKey === null || !isFocused) return undefined;
        const hide = chatShown(sessionKey);
        const subscription = AppState.addEventListener("change", (state) => {
            if (state !== "background") return;
            chatLeft(sessionKey);
            // iOS may end the app from here on.
            void flushDrafts();
        });
        return () => {
            subscription.remove();
            hide();
        };
    }, [sessionKey, isFocused, chatShown, chatLeft, flushDrafts]);
}
