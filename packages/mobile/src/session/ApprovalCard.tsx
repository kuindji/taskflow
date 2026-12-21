import {
    mixColors,
    type SdkApprovalDecision,
    type SdkPendingApprovalRequest,
} from "@taskflow/shared";
import { memo, type ReactElement } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { ApprovalScope } from "./ApprovalScope";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const DECISION_LABELS: Record<SdkApprovalDecision, string> = {
    allow_once: "Allow once",
    allow_session: "Allow for session",
    allow_always: "Always allow",
    deny: "Deny",
};

const DECISION_ORDER: readonly SdkApprovalDecision[] = [
    "allow_once",
    "allow_session",
    "allow_always",
    "deny",
];

const REQUEST_KIND_LABELS: Record<SdkPendingApprovalRequest["requestKind"], string> = {
    command: "Command approval",
    file_change: "File edit approval",
    file_read: "File read approval",
    tool: "Tool approval",
    permission: "Permission request",
    plan: "Plan approval",
};

/** An approval request: borderless semantic card with command/file scope and full-pill actions. */
export const ApprovalCard = memo(function ApprovalCard(props: {
    request: SdkPendingApprovalRequest;
}): ReactElement {
    const theme = useTheme();
    const actions = useSessionActions();
    const { submit, pending } = useRequestSubmit();
    const { request } = props;
    const feedback = useSessionUi(
        actions.sessionKey,
        (ui) => ui.denyReasons[request.requestId] ?? "",
    );
    const actionable = !actions.readOnly && isActionable(submit, request.requestId, pending);
    const submitting = submit.submitting.includes(request.requestId);
    const error = submit.errors[request.requestId];
    const options = DECISION_ORDER.filter((option) => request.options.includes(option));
    const canSendFeedback = request.options.includes("deny") && request.supportsFeedback === true;
    const inputFill = mixColors(theme.background, theme.warningTint, 0.68);

    const respond = (decision: SdkApprovalDecision) => {
        const trimmed = feedback.trim();
        void actions.respondApproval(
            request.requestId,
            decision,
            decision === "deny" && canSendFeedback && trimmed ? trimmed : undefined,
        );
    };

    return (
        <View
            accessibilityLabel={request.title}
            style={[styles.card, { backgroundColor: theme.warningTint }]}>
            <View style={styles.kickerRow}>
                <PenIcon name="warning" color={theme.warning} size={14} />
                <AppText weight="semibold" style={[styles.kicker, { color: theme.warning }]}>
                    {REQUEST_KIND_LABELS[request.requestKind]}
                </AppText>
            </View>
            <AppText weight="semibold" style={[styles.title, { color: theme.foreground }]}>
                {request.title}
            </AppText>
            <ApprovalScope request={request} tint={theme.warningTint} />
            {canSendFeedback ? (
                <TextInput
                    accessibilityLabel="Reason for denying"
                    placeholder="Reason for denying (optional)"
                    placeholderTextColor={theme.mutedForeground}
                    value={feedback}
                    onChangeText={(value) =>
                        sessionUi.setDenyReason(actions.sessionKey, request.requestId, value)
                    }
                    editable={actionable}
                    style={[
                        styles.input,
                        {
                            color: theme.foreground,
                            backgroundColor: inputFill,
                            fontFamily: FONT_SANS.regular,
                        },
                    ]}
                />
            ) : null}
            <View style={styles.actions}>
                {options.map((option) => (
                    <Button
                        key={option}
                        size="sm"
                        label={submitting ? "Sending…" : DECISION_LABELS[option]}
                        variant={option === "allow_once" ? "primary" : "subtle"}
                        icon={option === "allow_once" ? "check" : undefined}
                        disabled={!actionable}
                        onPress={() => respond(option)}
                    />
                ))}
            </View>
            {error ? (
                <AppText
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </AppText>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 10,
    },
    kickerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    kicker: { fontSize: 12.5, lineHeight: 16 },
    title: { fontSize: TYPE.md, lineHeight: 22 },
    input: {
        minHeight: 44,
        paddingHorizontal: 14,
        borderRadius: 13,
        fontSize: TYPE.second,
    },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
    error: { fontSize: TYPE.caption },
});
