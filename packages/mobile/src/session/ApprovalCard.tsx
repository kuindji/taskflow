import type { SdkApprovalDecision, SdkPendingApprovalRequest } from "@taskflow/shared";
import { memo, useState, type ReactElement } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { detailMayClip } from "../lib/approval-detail";
import { isActionable } from "../lib/request-submit";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { Button, TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";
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

const DETAIL_LINES = 4;

/** An approval request: the command or file, the reason, and a button per decision. */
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
    const [detailOpen, setDetailOpen] = useState(false);
    const actionable = !actions.readOnly && isActionable(submit, request.requestId, pending);
    const submitting = submit.submitting.includes(request.requestId);
    const error = submit.errors[request.requestId];
    const options = DECISION_ORDER.filter((option) => request.options.includes(option));
    // Clamp only where "Show more" is offered, so no detail is ever hidden without a way to read it.
    const clampable = request.detail ? detailMayClip(request.detail, DETAIL_LINES) : false;
    const canSendFeedback = request.options.includes("deny") && request.supportsFeedback === true;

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
            style={[
                styles.card,
                { backgroundColor: theme.warningTint, borderColor: theme.warning },
            ]}>
            <Text style={[styles.kicker, { color: theme.warning }]}>
                {REQUEST_KIND_LABELS[request.requestKind]}
            </Text>
            <Text style={[styles.title, { color: theme.foreground }]}>{request.title}</Text>
            {request.command ? (
                <Text
                    selectable
                    style={[
                        styles.code,
                        { color: theme.foreground, backgroundColor: theme.background },
                    ]}>
                    {request.command}
                </Text>
            ) : null}
            {request.filePath ? (
                <Text selectable style={[styles.path, { color: theme.mutedForeground }]}>
                    {request.filePath}
                </Text>
            ) : null}
            {request.detail ? (
                <View>
                    <Text
                        numberOfLines={clampable && !detailOpen ? DETAIL_LINES : undefined}
                        style={[styles.detail, { color: theme.mutedForeground }]}>
                        {request.detail}
                    </Text>
                    {clampable ? (
                        <TextButton
                            label={detailOpen ? "Show less" : "Show more"}
                            onPress={() => setDetailOpen(!detailOpen)}
                        />
                    ) : null}
                </View>
            ) : null}
            {request.detailTruncated ? (
                <Text style={[styles.detail, { color: theme.warning }]}>
                    Request details were truncated due to size limits.
                </Text>
            ) : null}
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
                            backgroundColor: theme.background,
                            borderColor: theme.hairline,
                        },
                    ]}
                />
            ) : null}
            <View style={styles.actions}>
                {options.map((option) => (
                    <Button
                        key={option}
                        label={submitting ? "Sending…" : DECISION_LABELS[option]}
                        variant={option === "allow_once" ? "primary" : "default"}
                        disabled={!actionable}
                        onPress={() => respond(option)}
                    />
                ))}
            </View>
            {error ? (
                <Text
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </Text>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 14,
        borderRadius: 18,
        borderWidth: 1,
        gap: 8,
    },
    kicker: { fontSize: TYPE.caption, fontWeight: "700" },
    title: { fontSize: TYPE.body, fontWeight: "600" },
    code: { fontFamily: FONT_CODE, fontSize: 14, padding: 10, borderRadius: 10 },
    path: { fontFamily: FONT_CODE, fontSize: 13 },
    detail: { fontSize: TYPE.caption, lineHeight: 18 },
    input: {
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        fontSize: 16,
    },
    actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    error: { fontSize: TYPE.caption },
});
