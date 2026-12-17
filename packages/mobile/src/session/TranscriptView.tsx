import type { ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { TYPE } from "../ui/type";

/** The bar under a read-only transcript: Resume (when possible) and Close. */
export function TranscriptBar(props: {
    label: string;
    resumeAvailable: boolean;
    resuming: boolean;
    error: string | null;
    onResume: () => void;
    onClose: () => void;
}): ReactElement {
    const theme = useTheme();
    return (
        <View style={[styles.bar, { borderTopColor: theme.hairline, backgroundColor: theme.card }]}>
            <Text style={[styles.text, { color: theme.foreground }]}>
                {props.resumeAvailable
                    ? "This session was interrupted."
                    : `${props.label} stopped when the backend restarted and cannot be resumed.`}
            </Text>
            <View style={styles.actions}>
                {props.resumeAvailable ? (
                    <Button
                        label={props.resuming ? "Resuming…" : "Resume"}
                        variant="primary"
                        disabled={props.resuming}
                        onPress={props.onResume}
                    />
                ) : null}
                <Button label="Close" disabled={props.resuming} onPress={props.onClose} />
            </View>
            {props.error ? (
                <Text
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {props.error}
                </Text>
            ) : null}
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
            <Text style={[styles.text, { color: theme.foreground }]}>
                Couldn't load this transcript.
            </Text>
            <Button label="Try again" onPress={props.onRetry} />
        </View>
    );
}

const styles = StyleSheet.create({
    bar: { padding: 14, gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
    strip: { margin: 16, padding: 14, borderRadius: 14, gap: 10 },
    text: { fontSize: TYPE.second },
    actions: { flexDirection: "row", gap: 8 },
    error: { fontSize: TYPE.caption },
});
