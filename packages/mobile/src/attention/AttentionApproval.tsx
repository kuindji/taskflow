import {
    approvalText,
    DECISION_LABELS,
    detailMayClip,
    LISTED_APPROVAL_LINES,
    splitApprovalOptions,
    useApprovalAnswer,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import type { SdkPendingApprovalRequest } from "@taskflow/shared";
import { useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button, TextButton } from "../ui/Button";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

/** Under a row: what the agent asks for, and the two usual answers. The others are in the chat. */
export function AttentionApproval(props: {
    request: SdkPendingApprovalRequest;
    transport: SdkTransport | null;
    isSettled: () => boolean;
}): ReactElement {
    const theme = useTheme();
    const { request, transport, isSettled } = props;
    const [expanded, setExpanded] = useState(false);
    const { sending, error, answer } = useApprovalAnswer(transport, request);
    const text = approvalText(request);
    // Clamped only where "Show all" is offered, so nothing is hidden without a way to read it.
    const clampable = detailMayClip(text, LISTED_APPROVAL_LINES);

    return (
        <View style={styles.approval}>
            {text ? (
                <View style={[styles.well, { backgroundColor: theme.background }]}>
                    <AppText
                        mono
                        numberOfLines={clampable && !expanded ? LISTED_APPROVAL_LINES : undefined}
                        style={[styles.text, { color: theme.foreground }]}>
                        {text}
                    </AppText>
                </View>
            ) : null}
            {error !== null ? (
                <AppText
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </AppText>
            ) : null}
            <View style={styles.actions}>
                {clampable ? (
                    <View style={styles.more}>
                        <TextButton
                            label={expanded ? "Show less" : "Show all"}
                            onPress={() => setExpanded(!expanded)}
                        />
                    </View>
                ) : null}
                {splitApprovalOptions(request.options).primary.map((decision) => (
                    <Button
                        key={decision}
                        size="sm"
                        variant={decision === "deny" ? "secondary" : "primary"}
                        label={DECISION_LABELS[decision]}
                        disabled={sending || transport === null}
                        onPress={() => {
                            if (isSettled()) answer(decision);
                        }}
                    />
                ))}
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    approval: { gap: 10, paddingHorizontal: SPACING.md, paddingBottom: 14 },
    well: { paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12 },
    text: { fontSize: 12.5, lineHeight: 18 },
    error: { fontSize: TYPE.caption, lineHeight: 18 },
    actions: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: SPACING.sm,
    },
    more: { marginRight: "auto" },
});
