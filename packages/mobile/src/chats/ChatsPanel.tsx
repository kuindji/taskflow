import type { ClosedChatOwner } from "@taskflow/mobile-core";
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { Animated, Easing, Keyboard, Pressable, StyleSheet, View } from "react-native";

import { CHATS_PANEL_WIDTH } from "../lib/layout";
import { useReduceMotion } from "../native/use-reduce-motion";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { GradientEdgeHeader } from "../ui/Chrome";
import { GlassIconButton } from "../ui/GlassSurface";
import { ClosedChatList } from "./ClosedChatList";

const SLIDE_MS = 220;

/**
 * The closed chats of the shown task or project, on two panes. `beside` takes its own column next
 * to the chat; `over` slides in above it, with a dimmed area that closes it. Both are one tree, so
 * the list keeps its place when the width changes.
 */
export function ChatsPanel(props: {
    owner: ClosedChatOwner;
    /** Another workspace starts its list at the top. */
    workspaceId: string;
    mode: "beside" | "over";
    onRestored: (sessionId: string) => void;
    onClose: () => void;
}): ReactElement {
    const theme = useTheme();
    const reduceMotion = useReduceMotion();
    const over = props.mode === "over";
    const { workspaceId, onRestored, onClose } = props;
    const [headerHeight, setHeaderHeight] = useState(0);
    /** 0 is hidden to the right, 1 is in place. */
    const [shown] = useState(() => new Animated.Value(over && !reduceMotion ? 0 : 1));
    const slides = over && !reduceMotion;

    useEffect(() => {
        if (!slides) {
            shown.setValue(1);
            return;
        }
        const slideIn = Animated.timing(shown, {
            toValue: 1,
            duration: SLIDE_MS,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
        });
        slideIn.start();
        return () => slideIn.stop();
    }, [slides, shown]);

    useEffect(() => {
        // The keyboard of the chat below would cover the list.
        if (over) Keyboard.dismiss();
    }, [over]);

    const close = useCallback(() => {
        if (!slides) {
            onClose();
            return;
        }
        Animated.timing(shown, {
            toValue: 0,
            duration: SLIDE_MS,
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
        }).start(({ finished }) => {
            if (finished) onClose();
        });
    }, [slides, shown, onClose]);

    // A restore can end after the panel has changed its mode or its workspace, or has gone.
    const closeAfterRestore = useRef<((workspaceId: string) => void) | null>(null);
    useEffect(() => {
        closeAfterRestore.current = (restoredIn) => {
            if (over && restoredIn === workspaceId) close();
        };
        return () => {
            closeAfterRestore.current = null;
        };
    }, [over, workspaceId, close]);
    const handleRestored = useCallback(
        (sessionId: string) => {
            onRestored(sessionId);
            closeAfterRestore.current?.(workspaceId);
        },
        [onRestored, workspaceId],
    );

    return (
        <View
            accessibilityViewIsModal={over}
            onAccessibilityEscape={close}
            style={over ? styles.cover : styles.column}>
            {over ? (
                <Animated.View style={[StyleSheet.absoluteFill, { opacity: shown }]}>
                    <Pressable accessible={false} onPress={close} style={styles.dim} />
                </Animated.View>
            ) : null}
            <Animated.View
                style={[
                    styles.panel,
                    { backgroundColor: theme.background, borderLeftColor: theme.hairline },
                    {
                        transform: [
                            {
                                translateX: shown.interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [CHATS_PANEL_WIDTH, 0],
                                }),
                            },
                        ],
                    },
                ]}>
                <ClosedChatList
                    key={workspaceId}
                    owner={props.owner}
                    topInset={headerHeight}
                    onRestored={handleRestored}
                />
                <GradientEdgeHeader onMeasuredHeight={setHeaderHeight}>
                    <View style={styles.header}>
                        <AppText
                            accessibilityRole="header"
                            weight="semibold"
                            style={[styles.title, { color: theme.foreground }]}>
                            Chats
                        </AppText>
                        <GlassIconButton
                            icon="close"
                            accessibilityLabel="Close chats"
                            onPress={close}
                        />
                    </View>
                </GradientEdgeHeader>
            </Animated.View>
        </View>
    );
}

const styles = StyleSheet.create({
    column: { width: CHATS_PANEL_WIDTH },
    cover: { ...StyleSheet.absoluteFill, zIndex: 20, overflow: "hidden" },
    dim: { flex: 1, backgroundColor: "rgba(0, 0, 0, 0.35)" },
    panel: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        width: CHATS_PANEL_WIDTH,
        borderLeftWidth: StyleSheet.hairlineWidth,
    },
    header: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingLeft: 20,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 8,
        minHeight: 46,
    },
    title: { fontSize: 19, lineHeight: 24 },
});
