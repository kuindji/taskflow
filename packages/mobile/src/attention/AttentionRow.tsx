import { attentionReasonText, shortElapsed } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";
import type { ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { attentionRowLabel, type AttentionRow as AttentionRowModel } from "../lib/attention-list";
import { StatusDot } from "../sidebar/StatusDot";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { AttentionApproval } from "./AttentionApproval";

const DOT = 8;
/** Readable, and only a little wider than the dot in the other rows. */
const UNSENT_ICON = 11;

/** A chat that waits on the owner: its name and time, where it is, why, and an approval's answers. */
export function AttentionRow(props: {
    row: AttentionRowModel;
    now: Date;
    /** Null while nothing can be answered. */
    transport: SdkTransport | null;
    /** See `useSettledList`. */
    isSettled: () => boolean;
    onPress: () => void;
}): ReactElement {
    const theme = useTheme();
    const { row, now } = props;
    const { pill, place, attention } = row;
    const { approval } = attention;
    const isRequest = attention.reason !== "finished" && attention.reason !== "unsent";
    const quiet = { color: theme.cardMutedForeground };
    return (
        <View>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={attentionRowLabel(row, now)}
                onPress={props.onPress}
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                <View style={styles.lead}>
                    {attention.reason === "unsent" ? (
                        // The chat's own status doesn't change.
                        <View style={styles.unsent}>
                            <PenIcon
                                name="edit"
                                color={theme.cardMutedForeground}
                                size={UNSENT_ICON}
                            />
                        </View>
                    ) : (
                        <StatusDot status={pill.status} size={DOT} />
                    )}
                    <PenIcon
                        name={agentPenIconName(pill.type)}
                        color={theme.cardForeground}
                        size={16}
                    />
                </View>
                <View style={styles.texts}>
                    <View style={styles.nameRow}>
                        <AppText
                            weight="medium"
                            numberOfLines={1}
                            style={[styles.name, { color: theme.cardForeground }]}>
                            {pill.label}
                        </AppText>
                        {attention.since !== null ? (
                            <AppText style={[styles.time, quiet]}>
                                {shortElapsed(attention.since, now)}
                            </AppText>
                        ) : null}
                    </View>
                    <AppText numberOfLines={1} style={[styles.line, quiet]}>
                        {place}
                    </AppText>
                    <AppText
                        weight={isRequest ? "semibold" : "regular"}
                        style={[styles.line, isRequest ? { color: theme.warning } : quiet]}>
                        {attentionReasonText(attention.reason)}
                        {approval ? ` · ${approval.title}` : null}
                    </AppText>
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
    row: {
        flexDirection: "row",
        gap: 9,
        minHeight: 44,
        paddingHorizontal: SPACING.md,
        paddingVertical: 12,
    },
    pressed: { opacity: 0.6 },
    // As high as the name's line, so both are centred on it.
    lead: { flexDirection: "row", alignItems: "center", gap: 7, height: 20 },
    // Takes the dot's place, so the icons and names of all rows line up.
    unsent: { width: DOT, alignItems: "center" },
    texts: { flex: 1, minWidth: 0, gap: 2 },
    nameRow: { flexDirection: "row", alignItems: "center", gap: SPACING.sm },
    name: { flex: 1, minWidth: 0, fontSize: TYPE.second, lineHeight: 20 },
    time: { fontSize: TYPE.caption, lineHeight: 18, fontVariant: ["tabular-nums"] },
    line: { fontSize: TYPE.caption, lineHeight: 18 },
});
