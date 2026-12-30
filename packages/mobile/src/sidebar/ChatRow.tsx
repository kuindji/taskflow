import { chatAge } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";
import type { ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { AttentionApproval } from "../attention/AttentionApproval";
import { chatRowLabel, chatStateText, type ChatRow as ChatRowModel } from "../lib/chat-list";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { StatusDot } from "./StatusDot";

const DOT = 8;
/** As in the Attention rows: readable, and only a little wider than the dot. */
const UNSENT_ICON = 11;
const AGENT_ICON = 16;
const LEAD_GAP = 7;

/** An open chat: its name and age, its project and task, its branch and state, and its approval. */
export function ChatRow(props: {
    row: ChatRowModel;
    now: Date;
    selected: boolean;
    /** Null while nothing can be answered. */
    transport: SdkTransport | null;
    /** See `useSettledList`. */
    isSettled: () => boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const { row, now, selected } = props;
    const { pill, project, task, branch, state } = row;
    const approval = pill.attention?.approval;
    const age = chatAge(row.createdAt, now);
    const strong = { color: selected ? theme.selectedForeground : theme.cardForeground };
    const quiet = { color: theme.cardMutedForeground };
    const isRequest = state.group === "needs-you";
    const stateText = (
        <AppText
            weight={isRequest ? "semibold" : "regular"}
            style={[styles.line, isRequest ? { color: theme.warning } : quiet]}>
            {chatStateText(row)}
        </AppText>
    );
    return (
        <View style={[styles.card, { backgroundColor: selected ? theme.selected : theme.card }]}>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={chatRowLabel(row, now)}
                accessibilityState={{ selected }}
                onPress={props.onPress}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                <View style={styles.lead}>
                    {state.group === "unsent" ? (
                        <View style={styles.unsent}>
                            <PenIcon
                                name="edit"
                                color={theme.cardMutedForeground}
                                size={UNSENT_ICON}
                            />
                        </View>
                    ) : (
                        <StatusDot
                            status={state.status ?? "idle"}
                            interrupted={state.group === "interrupted"}
                            size={DOT}
                        />
                    )}
                    <PenIcon
                        name={agentPenIconName(pill.type)}
                        color={strong.color}
                        size={AGENT_ICON}
                    />
                </View>
                <View style={styles.texts}>
                    <View style={styles.nameRow}>
                        <AppText weight="medium" numberOfLines={2} style={[styles.name, strong]}>
                            {pill.label}
                        </AppText>
                        {age !== null ? <AppText style={[styles.age, quiet]}>{age}</AppText> : null}
                    </View>
                    <AppText numberOfLines={1} style={[styles.line, quiet]}>
                        <AppText style={strong}>{project}</AppText>
                        {task !== null ? ` / ${task}` : null}
                    </AppText>
                    {branch !== null ? (
                        <View style={styles.branchRow}>
                            <PenIcon
                                name="git-branch"
                                color={theme.cardMutedForeground}
                                size={12}
                            />
                            <AppText mono numberOfLines={1} style={[styles.branch, quiet]}>
                                {branch}
                            </AppText>
                            {approval ? null : stateText}
                        </View>
                    ) : null}
                    {/* What is asked can be long, so it doesn't share a line with the branch. */}
                    {branch === null || approval ? stateText : null}
                </View>
            </Pressable>
            {approval ? (
                <AttentionApproval
                    key={approval.requestId}
                    request={approval}
                    transport={props.transport}
                    isSettled={props.isSettled}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    card: { marginHorizontal: 10, marginBottom: SPACING.sm, borderRadius: RADIUS.md },
    row: {
        flexDirection: "row",
        gap: 9,
        paddingHorizontal: 14,
        paddingVertical: 12,
    },
    pressed: { opacity: 0.6 },
    // As high as the name's first line, so both are centred on it.
    lead: { flexDirection: "row", alignItems: "center", gap: LEAD_GAP, height: 20 },
    // Takes the dot's place, so the icons and names of all rows line up.
    unsent: { width: DOT, alignItems: "center" },
    texts: { flex: 1, minWidth: 0, gap: 2 },
    nameRow: { flexDirection: "row", gap: SPACING.sm },
    name: { flex: 1, minWidth: 0, fontSize: TYPE.second, lineHeight: 20 },
    age: { fontSize: TYPE.xs, lineHeight: 20, fontVariant: ["tabular-nums"] },
    line: { fontSize: TYPE.caption, lineHeight: 18 },
    branchRow: { flexDirection: "row", alignItems: "center", gap: 5 },
    branch: { flex: 1, minWidth: 0, fontSize: TYPE.xs, lineHeight: 18 },
});
