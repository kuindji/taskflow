import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { mixColors, type SdkPendingApprovalRequest } from "@taskflow/shared";
import { memo, useState, type ReactElement } from "react";
import { StyleSheet, TextInput, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button, TextButton } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { ThemedMarkdown } from "./AssistantText";
import { ApprovalScope } from "./ApprovalScope";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const COLLAPSED_HEIGHT = 288;
const COLLAPSE_AFTER_CHARS = 900;

/** The plan as markdown in a borderless tinted card, with Approve plan / Keep planning while pending. */
export const PlanCard = memo(function PlanCard(props: {
    itemId: string;
    approval: SdkPendingApprovalRequest | null;
}): ReactElement | null {
    const theme = useTheme();
    const actions = useSessionActions();
    const { submit, pending } = useRequestSubmit();
    const item = useSdkSessionStore((state) => {
        const found = state.sessions[actions.sessionKey]?.itemsById[props.itemId];
        return found?.kind === "proposed_plan" ? found : undefined;
    });
    const loadingFull = useSdkSessionStore(
        (state) =>
            state.sessions[actions.sessionKey]?.itemDetailLoading[`${props.itemId}:markdown`],
    );
    const [expanded, setExpanded] = useState(false);
    const feedback = useSessionUi(
        actions.sessionKey,
        (ui) => ui.denyReasons[props.approval?.requestId ?? ""] ?? "",
    );
    if (!item) return null;

    const { approval } = props;
    const requestId = approval?.requestId ?? "";
    const actionable =
        approval !== null && !actions.readOnly && isActionable(submit, requestId, pending);
    const submitting = approval !== null && submit.submitting.includes(requestId);
    const error = approval ? submit.errors[requestId] : undefined;
    const canCollapse = !item.streaming && item.markdown.length > COLLAPSE_AFTER_CHARS;
    const collapsed = canCollapse && !expanded;
    const needsFullPlan = item.markdownTruncated ?? false;
    const statusLabel =
        item.status === "approved"
            ? "Approved"
            : item.status === "rejected"
              ? "Changes requested"
              : "Plan";
    const statusColor =
        item.status === "approved"
            ? theme.ansiGreen
            : item.status === "rejected"
              ? theme.ansiRed
              : theme.planAccent;
    const inputFill = mixColors(theme.background, theme.planTint, 0.68);

    return (
        <View style={[styles.card, { backgroundColor: theme.planTint }]}>
            <View style={styles.kickerRow}>
                <PenIcon name="notes" color={statusColor} size={14} />
                <AppText weight="semibold" style={[styles.kicker, { color: statusColor }]}>
                    {statusLabel}
                </AppText>
            </View>
            <View style={collapsed ? styles.collapsed : undefined}>
                <ThemedMarkdown markdown={item.markdown} streaming={item.streaming} />
            </View>
            {canCollapse ? (
                <TextButton
                    label={expanded ? "Collapse plan" : "Expand plan"}
                    onPress={() => setExpanded(!expanded)}
                />
            ) : null}
            {needsFullPlan ? (
                item.streaming ? (
                    <AppText style={[styles.note, { color: theme.mutedForeground }]}>
                        Plan truncated while streaming — full plan available once finished
                    </AppText>
                ) : (
                    <TextButton
                        label={loadingFull ? "Loading…" : "Load full plan"}
                        disabled={loadingFull}
                        onPress={() => void actions.loadDetail(item.id, "markdown")}
                    />
                )
            ) : null}
            {approval ? (
                <View style={styles.scope}>
                    {approval.title ? (
                        <AppText
                            weight="semibold"
                            style={[styles.scopeTitle, { color: theme.warning }]}>
                            {approval.title}
                        </AppText>
                    ) : null}
                    <ApprovalScope request={approval} tint={theme.planTint} />
                </View>
            ) : null}
            {approval ? (
                <View style={styles.actions}>
                    {approval.supportsFeedback ? (
                        <TextInput
                            accessibilityLabel="Plan feedback"
                            placeholder="What should change? (optional)"
                            placeholderTextColor={theme.mutedForeground}
                            value={feedback}
                            onChangeText={(value) =>
                                sessionUi.setDenyReason(actions.sessionKey, requestId, value)
                            }
                            editable={actionable}
                            multiline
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
                    <View style={styles.buttons}>
                        {approval.options.includes("allow_once") ? (
                            <Button
                                size="sm"
                                label={submitting ? "Sending…" : "Approve plan"}
                                variant="success"
                                icon="check"
                                disabled={!actionable || needsFullPlan || item.streaming}
                                onPress={() =>
                                    void actions.respondApproval(requestId, "allow_once")
                                }
                            />
                        ) : null}
                        {approval.options.includes("deny") ? (
                            <Button
                                size="sm"
                                variant="subtle"
                                label="Keep planning"
                                disabled={!actionable}
                                onPress={() =>
                                    void actions.respondApproval(
                                        requestId,
                                        "deny",
                                        approval.supportsFeedback && feedback.trim()
                                            ? feedback.trim()
                                            : undefined,
                                    )
                                }
                            />
                        ) : null}
                    </View>
                    {error ? (
                        <AppText
                            accessibilityRole="alert"
                            style={[styles.note, { color: theme.destructive }]}>
                            {error}
                        </AppText>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    scope: { gap: 8, marginTop: 8 },
    scopeTitle: { fontSize: TYPE.caption },
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 16,
        borderRadius: RADIUS.md,
        gap: 8,
    },
    kickerRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    kicker: { fontSize: 12.5, lineHeight: 16 },
    collapsed: { maxHeight: COLLAPSED_HEIGHT, overflow: "hidden" },
    note: { fontSize: TYPE.caption },
    actions: { gap: 10, marginTop: 6 },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    input: {
        minHeight: 44,
        maxHeight: 120,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 13,
        fontSize: TYPE.second,
    },
});
