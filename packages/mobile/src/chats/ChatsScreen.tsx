import type { ClosedChatOwner } from "@taskflow/mobile-core";
import { useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { NavBar } from "../ui/NavBar";
import { PageBackdrop } from "../ui/PageBackdrop";
import { ChatList } from "./ChatList";

/** The chats of one task or project as a screen, where no panel fits. */
export function ChatsScreen(props: {
    owner: ClosedChatOwner;
    /** The task's or project's name. */
    title: string;
    onBack: () => void;
    onOpenChat: (sessionId: string, restored: boolean) => void;
}): ReactElement {
    const theme = useTheme();
    const [headerHeight, setHeaderHeight] = useState(0);
    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.fill, { backgroundColor: theme.background }]}>
            <PageBackdrop />
            <View style={styles.fill}>
                <ChatList
                    owner={props.owner}
                    topInset={headerHeight}
                    onOpenChat={props.onOpenChat}
                />
                <NavBar
                    floating
                    onMeasuredHeight={setHeaderHeight}
                    title="Chats"
                    subtitle={props.title}
                    onBack={props.onBack}
                />
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
