import type { ClosedChatOwner } from "@taskflow/mobile-core";
import { useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { AmbientGlow } from "../ui/Chrome";
import { NavBar } from "../ui/NavBar";
import { ClosedChatList } from "./ClosedChatList";

/** The closed chats of one task or project as a screen, where no panel fits. */
export function ChatsScreen(props: {
    owner: ClosedChatOwner;
    /** The task's or project's name. */
    title: string;
    onBack: () => void;
    onRestored: (sessionId: string) => void;
}): ReactElement {
    const theme = useTheme();
    const [headerHeight, setHeaderHeight] = useState(0);
    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.fill, { backgroundColor: theme.background }]}>
            <AmbientGlow />
            <View style={styles.fill}>
                <ClosedChatList
                    owner={props.owner}
                    topInset={headerHeight}
                    onRestored={props.onRestored}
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
