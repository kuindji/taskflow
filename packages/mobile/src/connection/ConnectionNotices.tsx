import { useMobileStore } from "@taskflow/mobile-core";
import type { ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { UnreachableNotice } from "./UnreachableNotice";
import { useConnection } from "./useConnection";

/** Above a list of this machine's data: the machine can't be reached, or part of it didn't load. */
export function ConnectionNotices(): ReactElement | null {
    const theme = useTheme();
    const { state, controller, transport, reloadData } = useConnection();
    const loadError = useMobileStore((s) => s.loadError);
    if (!("machine" in state)) return null;
    const { label } = state.machine;
    const text = { color: theme.destructiveTintForeground };
    return (
        <>
            {state.kind === "unreachable" ? (
                <UnreachableNotice
                    label={label}
                    retrying={state.retrying}
                    onRetry={() => controller.retry()}
                />
            ) : null}
            {loadError ? (
                <View
                    accessibilityRole="alert"
                    style={[styles.loadError, { backgroundColor: theme.destructiveTint }]}>
                    <AppText weight="semibold" style={[styles.title, text]}>
                        Couldn't load everything from {label}.
                    </AppText>
                    <AppText style={[styles.message, text]}>{loadError}</AppText>
                    <Button
                        variant="subtle"
                        size="sm"
                        label="Try again"
                        disabled={!transport}
                        onPress={() => {
                            // Through the connection, so the machine's theme comes with the data.
                            // The store records a failed load.
                            reloadData().catch(() => {});
                        }}
                        style={styles.retry}
                    />
                </View>
            ) : null}
        </>
    );
}

const styles = StyleSheet.create({
    loadError: {
        marginHorizontal: SPACING.md,
        marginBottom: 12,
        padding: 14,
        borderRadius: RADIUS.md,
        gap: 4,
    },
    title: { fontSize: TYPE.sm, lineHeight: 19 },
    message: { fontSize: TYPE.xs, lineHeight: 17 },
    retry: { marginTop: 6, alignSelf: "flex-start" },
});
