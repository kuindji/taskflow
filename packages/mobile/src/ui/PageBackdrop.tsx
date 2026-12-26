import type { ReactElement } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { ChatBackground } from "../native/chat-background";
import { useTheme } from "../theme/useTheme";
import { AmbientGlow } from "./Chrome";

/** The chats' tile behind a whole page, on the iPhone; an iPad's pages stay plain. */
export function PageTile(): ReactElement | null {
    const theme = useTheme();
    if (Platform.OS !== "ios" || Platform.isPad) return null;
    return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <ChatBackground
                canvasColor={theme.background}
                tileColor={theme.accent}
                tileOpacity={theme.chatTileOpacity}
                style={StyleSheet.absoluteFill}
            />
        </View>
    );
}

/** What a page's content sits on: the tile, and the glow over it. Goes first in the page. */
export function PageBackdrop(): ReactElement {
    return (
        <>
            <PageTile />
            <AmbientGlow />
        </>
    );
}
