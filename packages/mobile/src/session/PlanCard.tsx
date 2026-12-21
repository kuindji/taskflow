import { useSdkSessionStore } from "@taskflow/session-ui/core";
import type { SdkPendingApprovalRequest } from "@taskflow/shared";
import { memo, useState, type ReactElement } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { useTheme } from "../theme/useTheme";
import { Button, TextButton } from "../ui/Button";
import { TYPE } from "../ui/type";
import { ThemedMarkdown } from "./AssistantText";
import { ApprovalScope } from "./ApprovalScope";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const COLLAPSED_HEIGHT = 288;
const COLLAPSE_AFTER_CHARS = 900;

/** The plan as markdown in a bordered block, with Approve plan / Keep planning while one is pending. */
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

    return (
        <View
            style={[
                styles.card,
                {
                    borderColor: theme.planBorder,
                    borderLeftColor: theme.planAccent,
                    backgroundColor: theme.planTint,
                },
            ]}>
            <Text style={[styles.kicker, { color: statusColor }]}>{statusLabel}</Text>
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
                    <Text style={[styles.note, { color: theme.mutedForeground }]}>
                        Plan truncated while streaming — full plan available once finished
                    </Text>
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
                        <Text style={[styles.scopeTitle, { color: theme.warning }]}>
                            {approval.title}
                        </Text>
                    ) : null}
                    <ApprovalScope request={approval} />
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
                                    backgroundColor: theme.background,
                                    borderColor: theme.hairline,
                                },
                            ]}
                        />
                    ) : null}
                    <View style={styles.buttons}>
                        {approval.options.includes("allow_once") ? (
                            <Button
                                label={submitting ? "Sending…" : "Approve plan"}
                                variant="primary"
                                disabled={!actionable || needsFullPlan || item.streaming}
                                onPress={() =>
                                    void actions.respondApproval(requestId, "allow_once")
                                }
                            />
                        ) : null}
                        {approval.options.includes("deny") ? (
                            <Button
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
                        <Text
                            accessibilityRole="alert"
                            style={[styles.note, { color: theme.destructive }]}>
                            {error}
                        </Text>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    scope: { gap: 8, marginTop: 8 },
    scopeTitle: { fontSize: 13, fontWeight: "600" },
    card: {
        marginHorizontal: 16,
        marginVertical: 6,
        padding: 14,
        borderRadius: 16,
        borderWidth: 1,
        borderLeftWidth: 3,
        gap: 6,
    },
    kicker: { fontSize: TYPE.caption, fontWeight: "700" },
    collapsed: { maxHeight: COLLAPSED_HEIGHT, overflow: "hidden" },
    note: { fontSize: TYPE.caption },
    actions: { gap: 8, marginTop: 6 },
    buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    input: {
        minHeight: 44,
        maxHeight: 120,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        fontSize: 16,
    },
});
