import { DECISION_LABELS, splitApprovalOptions } from "@taskflow/session-ui/core";
import type { SdkApprovalDecision, SdkPendingApprovalRequest } from "@taskflow/shared";
import { memo, useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { isActionable } from "../lib/request-submit";
import { useTheme } from "../theme/useTheme";
import type { DropdownOption } from "../ui/dropdown-context";
import { GlassMenuButton } from "../ui/GlassMenuButton";
import { CONTROL_HEIGHT } from "../ui/tokens";
import { ApprovalScope } from "./ApprovalScope";
import {
    RequestActions,
    RequestButton,
    RequestField,
    RequestForm,
    useRequestColors,
} from "./RequestForm";
import { useRequestSubmit, useSessionActions } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const DENY_WITH_REASON = "deny_with_reason";

/** What the agent wants to do, with the usual answers as buttons and the others in a menu. */
export const ApprovalForm = memo(function ApprovalForm(props: {
    request: SdkPendingApprovalRequest;
}): ReactElement {
    const theme = useTheme();
    const colors = useRequestColors();
    const actions = useSessionActions();
    const { submit, pending } = useRequestSubmit();
    const { request } = props;
    const reason = useSessionUi(
        actions.sessionKey,
        (ui) => ui.denyReasons[request.requestId] ?? "",
    );
    /** A reason that was kept comes back without the keyboard. */
    const [reasonForm, setReasonForm] = useState<"asked" | "kept" | null>(
        reason === "" ? null : "kept",
    );
    const disabled = actions.readOnly || !isActionable(submit, request.requestId, pending);
    const { primary, overflow } = splitApprovalOptions(request.options);

    const respond = (decision: SdkApprovalDecision, feedback?: string) =>
        void actions.respondApproval(request.requestId, decision, feedback);

    const menu: DropdownOption<SdkApprovalDecision | typeof DENY_WITH_REASON>[] = overflow.map(
        (decision) => ({ value: decision, label: DECISION_LABELS[decision] }),
    );
    if (request.options.includes("deny") && request.supportsFeedback === true) {
        menu.push({
            value: DENY_WITH_REASON,
            label: "Deny with a reason",
            dividerBefore: overflow.length > 0,
        });
    }

    return (
        <RequestForm
            label={request.title}
            error={submit.errors[request.requestId]}
            footer={
                reasonForm ? (
                    <View style={styles.reason}>
                        <RequestField
                            label="Reason for denying"
                            hideLabel
                            autoFocus={reasonForm === "asked"}
                            autoCorrect
                            placeholder="Why not, or what to do instead"
                            value={reason}
                            onChangeText={(value) =>
                                sessionUi.setDenyReason(
                                    actions.sessionKey,
                                    request.requestId,
                                    value,
                                )
                            }
                            editable={!disabled}
                        />
                        <RequestActions>
                            <RequestButton
                                label="Cancel"
                                disabled={disabled}
                                onPress={() => {
                                    sessionUi.setDenyReason(
                                        actions.sessionKey,
                                        request.requestId,
                                        "",
                                    );
                                    setReasonForm(null);
                                }}
                            />
                            <RequestButton
                                main
                                label={DECISION_LABELS.deny}
                                disabled={disabled}
                                onPress={() => respond("deny", reason.trim() || undefined)}
                            />
                        </RequestActions>
                    </View>
                ) : (
                    <RequestActions>
                        {menu.length > 0 ? (
                            <View style={styles.menu}>
                                <GlassMenuButton
                                    bare
                                    accessibilityLabel="More approval options"
                                    align="start"
                                    options={menu}
                                    color={colors.text}
                                    disabled={disabled}
                                    size={CONTROL_HEIGHT.md}
                                    style={[styles.menuButton, { backgroundColor: colors.button }]}
                                    onSelect={(value) =>
                                        value === DENY_WITH_REASON
                                            ? setReasonForm("asked")
                                            : respond(value)
                                    }
                                />
                            </View>
                        ) : null}
                        {primary.map((decision) => (
                            <RequestButton
                                key={decision}
                                main={decision !== "deny"}
                                label={DECISION_LABELS[decision]}
                                disabled={disabled}
                                onPress={() => respond(decision)}
                            />
                        ))}
                    </RequestActions>
                )
            }>
            <View style={styles.scope}>
                <ApprovalScope request={request} tint={theme.requestPanel} />
            </View>
        </RequestForm>
    );
});

const styles = StyleSheet.create({
    scope: { gap: 8 },
    reason: { gap: 8 },
    menu: { marginRight: "auto" },
    menuButton: { borderRadius: 12 },
});
