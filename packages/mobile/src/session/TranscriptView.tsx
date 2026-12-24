import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { UnsentText } from "./UnsentText";

/** The bar under a read-only transcript: the unsent answer, Resume (when possible) and Close. */
export function TranscriptBar(props: {
    /** The chat, for its unsent answer; a terminal has none. */
    sessionKey?: string;
    label: string;
    resumeAvailable: boolean;
    /** Why a restore could not continue the chat. */
    reason?: string;
    resuming: boolean;
    error: string | null;
    onResume: () => void;
    onClose: () => void;
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();

    return (
        <View style={[styles.barWrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <View
                style={[
                    styles.bar,
                    {
                        backgroundColor: theme.card,
                        shadowColor: theme.isLight ? theme.foreground : theme.background,
                        shadowOpacity: theme.isLight ? 0.08 : 0.28,
                    },
                ]}>
                <View style={styles.row}>
                    <PenIcon name="warning" color={theme.warning} size={18} />
                    <AppText weight="medium" style={[styles.text, { color: theme.cardForeground }]}>
                        {props.reason ??
                            (props.resumeAvailable
                                ? "This session was interrupted."
                                : `${props.label} stopped when the backend restarted and cannot be resumed.`)}
                    </AppText>
                </View>
                {props.sessionKey ? <UnsentText sessionKey={props.sessionKey} /> : null}
                <View style={styles.actions}>
                    {props.resumeAvailable ? (
                        <Button
                            label={props.resuming ? "Resuming…" : "Resume"}
                            variant="primary"
                            icon="restart"
                            disabled={props.resuming}
                            onPress={props.onResume}
                            style={styles.actionBtn}
                        />
                    ) : null}
                    <Button
                        label="Close"
                        variant="secondary"
                        disabled={props.resuming}
                        onPress={props.onClose}
                        style={styles.actionBtn}
                    />
                </View>
                {props.error ? (
                    <AppText
                        accessibilityRole="alert"
                        style={[styles.error, { color: theme.destructive }]}>
                        {props.error}
                    </AppText>
                ) : null}
            </View>
        </View>
    );
}

/** "Couldn't load this transcript." with a retry. */
export function TranscriptLoadFailed(props: { onRetry: () => void }): ReactElement {
    const theme = useTheme();
    return (
        <View
            accessibilityRole="alert"
            style={[styles.strip, { backgroundColor: theme.destructiveTint }]}>
            <View style={styles.row}>
                <PenIcon name="warning" color={theme.destructiveTintForeground} size={18} />
                <AppText
                    weight="medium"
                    style={[styles.text, { color: theme.destructiveTintForeground }]}>
                    Couldn't load this transcript.
                </AppText>
            </View>
            <Button
                variant="subtle"
                size="sm"
                icon="restart"
                label="Try again"
                onPress={props.onRetry}
                style={styles.retryBtn}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    barWrap: {
        paddingHorizontal: 12,
        paddingTop: 6,
    },
    bar: {
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 12,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 3 },
    },
    strip: {
        marginHorizontal: 16,
        marginTop: 10,
        marginBottom: 6,
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 12,
    },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
    },
    text: {
        flex: 1,
        fontSize: TYPE.second,
        lineHeight: 21,
    },
    actions: {
        flexDirection: "row",
        gap: 10,
    },
    actionBtn: {
        flex: 1,
    },
    retryBtn: {
        alignSelf: "flex-start",
    },
    error: {
        fontSize: TYPE.caption,
        lineHeight: 18,
    },
});
