import {
    usageAsOfLabel,
    usageBand,
    usageErrorLine,
    usageMeter,
    usagePercentLabel,
    usageStatusLabel,
    type UsageBand,
    type UsageDayMarker,
    type UsageLimitAccount,
    type UsageLimitWeekly,
} from "@taskflow/shared";
import type { ReactElement, ReactNode } from "react";
import {
    ActivityIndicator,
    StyleSheet,
    useWindowDimensions,
    View,
    type DimensionValue,
} from "react-native";

import { limitRowLabel } from "../lib/limits-view";
import type { MobileTheme } from "../lib/theme-build";
import { useMinuteClock } from "../native/use-minute-clock";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { ListSection } from "../ui/ListSection";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";

const BAR_HEIGHT = 5;
const MARK_WIDTH = 1.5;
/** iOS's accessibility text sizes start above this; one line can't hold a row's title there. */
const LARGE_TEXT = 1.5;

function bandFill(theme: MobileTheme, band: UsageBand): string {
    if (band === "normal") return theme.accent;
    return band === "warning" ? theme.warning : theme.destructive;
}

function bandText(theme: MobileTheme, band: UsageBand): string {
    if (band === "normal") return theme.chatAccent;
    return band === "warning" ? theme.ansiYellow : theme.ansiRed;
}

function markColor(theme: MobileTheme, phase: UsageDayMarker["phase"]): string {
    if (phase === "current") return theme.cardForeground;
    return phase === "past" ? theme.mutedForeground : theme.secondaryForeground;
}

const share = (fraction: number): DimensionValue => `${fraction * 100}%`;

function LimitBar({ weekly, now }: { weekly: UsageLimitWeekly | null; now: Date }): ReactElement {
    const theme = useTheme();
    const { fill, ghost, overBudgetFrom, markers } = usageMeter(weekly, now);
    return (
        <View style={[styles.track, { backgroundColor: theme.muted }]}>
            {ghost !== null ? (
                <View
                    style={[
                        styles.layer,
                        styles.ghost,
                        { width: share(ghost), backgroundColor: theme.accent },
                    ]}
                />
            ) : null}
            <View
                style={[
                    styles.layer,
                    {
                        width: share(fill),
                        backgroundColor: bandFill(theme, usageBand(weekly?.usedPercent ?? 0)),
                    },
                ]}
            />
            {overBudgetFrom !== null ? (
                <View
                    style={[
                        styles.layer,
                        styles.over,
                        {
                            left: share(overBudgetFrom),
                            width: share(fill - overBudgetFrom),
                            backgroundColor: theme.destructive,
                        },
                    ]}
                />
            ) : null}
            {markers.map(({ fraction, phase }) => (
                <View
                    key={fraction}
                    style={[
                        styles.mark,
                        { left: share(fraction), backgroundColor: markColor(theme, phase) },
                    ]}
                />
            ))}
        </View>
    );
}

function LimitRow({ account, now }: { account: UsageLimitAccount; now: Date }): ReactElement {
    const theme = useTheme();
    const largeText = useWindowDimensions().fontScale > LARGE_TEXT;
    const { agent, label, plan, weekly, readAt } = account;
    const status = usageStatusLabel(account);
    const quiet = { color: theme.cardMutedForeground };
    return (
        <View accessible accessibilityLabel={limitRowLabel(account, now)} style={styles.row}>
            <View style={[styles.titleRow, largeText && styles.wrap]}>
                <View style={styles.account}>
                    <PenIcon
                        name={agentPenIconName(agent)}
                        color={theme.cardForeground}
                        size={16}
                    />
                    <AppText
                        weight="medium"
                        numberOfLines={largeText ? undefined : 1}
                        style={[styles.name, { color: theme.cardForeground }]}>
                        {label}
                    </AppText>
                </View>
                {plan ? <AppText style={[styles.plan, quiet]}>{plan}</AppText> : null}
                <AppText
                    weight="semibold"
                    style={[
                        styles.percent,
                        weekly ? { color: bandText(theme, usageBand(weekly.usedPercent)) } : quiet,
                    ]}>
                    {usagePercentLabel(weekly?.usedPercent ?? null)}
                </AppText>
            </View>
            <LimitBar weekly={weekly} now={now} />
            {status || readAt ? (
                <View style={[styles.noteRow, styles.wrap]}>
                    <AppText style={[styles.note, quiet]}>{status}</AppText>
                    {readAt ? (
                        <AppText style={[styles.note, quiet]}>
                            {usageAsOfLabel(readAt, now)}
                        </AppText>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

/** Says that the rows are the previous ones, with new ones on their way. */
function Updating(): ReactElement {
    const theme = useTheme();
    return (
        <View style={styles.updating}>
            <ActivityIndicator
                size="small"
                color={theme.mutedForeground}
                style={styles.updatingSpinner}
            />
            <AppText style={[styles.updatingText, { color: theme.mutedForeground }]}>
                Updating…
            </AppText>
        </View>
    );
}

/** Each account's weekly limit; the desktop dialog shows the same card. */
export function WeeklyLimitsCard(props: {
    accounts: readonly UsageLimitAccount[];
    /** On screen, so the pace moves. */
    live: boolean;
    /** The rows are being read again. */
    updating: boolean;
    /** A line above the rows, for a problem that isn't one account's. */
    notice: string | null;
    /** Shown instead of rows while there are none. */
    placeholder: ReactNode;
}): ReactElement {
    const { accounts, notice } = props;
    const theme = useTheme();
    // Moves the pace and drops it at the reset without a fetch.
    const now = useMinuteClock(props.live);
    const errors = usageErrorLine(accounts, now);
    return (
        <View>
            {[notice, errors].map((line, i) =>
                line ? (
                    <AppText
                        key={i}
                        accessibilityRole="alert"
                        style={[styles.error, { color: theme.ansiRed }]}>
                        {line}
                    </AppText>
                ) : null,
            )}
            <ListSection
                title="Weekly limits"
                titleAccessory={props.updating ? <Updating /> : null}>
                {accounts.length > 0
                    ? accounts.map((account) => (
                          <LimitRow key={account.id} account={account} now={now} />
                      ))
                    : props.placeholder}
            </ListSection>
        </View>
    );
}

const styles = StyleSheet.create({
    row: {
        paddingHorizontal: SPACING.md,
        paddingVertical: 14,
        gap: 9,
    },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
    account: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1 },
    wrap: { flexWrap: "wrap" },
    name: { fontSize: TYPE.second, lineHeight: 20, flexShrink: 1 },
    plan: { fontSize: TYPE.caption, lineHeight: 18 },
    percent: {
        fontSize: TYPE.second,
        lineHeight: 20,
        marginLeft: "auto",
        paddingLeft: SPACING.sm,
        fontVariant: ["tabular-nums"],
    },
    track: {
        height: BAR_HEIGHT,
        borderRadius: BAR_HEIGHT / 2,
        overflow: "hidden",
    },
    layer: {
        position: "absolute",
        top: 0,
        bottom: 0,
        left: 0,
        borderRadius: BAR_HEIGHT / 2,
    },
    ghost: { opacity: 0.35 },
    over: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
    mark: {
        position: "absolute",
        top: 0,
        bottom: 0,
        width: MARK_WIDTH,
        marginLeft: -MARK_WIDTH / 2,
    },
    noteRow: { flexDirection: "row", justifyContent: "space-between", gap: SPACING.sm },
    note: { fontSize: TYPE.xs, lineHeight: 16, fontVariant: ["tabular-nums"] },
    updating: { flexDirection: "row", alignItems: "center", gap: 5 },
    // The small spinner is 20 pt; the title's line is lower and must not grow with it.
    updatingSpinner: { width: 14, height: 14, transform: [{ scale: 0.7 }] },
    updatingText: { fontSize: TYPE.caption },
    error: {
        fontSize: TYPE.caption,
        lineHeight: 18,
        marginBottom: 12,
        paddingHorizontal: SPACING.xs,
    },
});
