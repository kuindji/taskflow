import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { mixColors } from "@taskflow/shared";
import { memo, useMemo, useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { parseAnsi } from "../lib/ansi";
import { outputActions } from "../lib/command-output";
import type { MobileTheme } from "../lib/theme-build";
import { FONT_CODE, FONT_CODE_BOLD } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { useSessionActions } from "./SessionContexts";

const SHOWN_LINES = 200;

function ansiColor(name: keyof MobileTheme["ansi"] | null, theme: MobileTheme): string {
    return name === null ? theme.foreground : theme.ansi[name];
}

/** A command's output as ANSI-coloured lines: the first 200, with Show all / Load full output. */
export const CommandOutput = memo(function CommandOutput(props: {
    itemId: string;
    output: string;
    status: string;
    outputTruncated: boolean;
}): ReactElement | null {
    const theme = useTheme();
    const actions = useSessionActions();
    const [shown, setShown] = useState(SHOWN_LINES);
    const loading = useSdkSessionStore(
        (state) => state.sessions[actions.sessionKey]?.itemDetailLoading[`${props.itemId}:output`],
    );
    const rawLines = useMemo(() => props.output.split(/\r\n|\r|\n/), [props.output]);
    const lines = useMemo(() => parseAnsi(rawLines.slice(0, shown).join("\n")), [rawLines, shown]);
    const offered = outputActions(
        { status: props.status, outputTruncated: props.outputTruncated },
        rawLines.length,
        shown,
    );

    if (props.output === "" && !offered.note && !offered.fetchFull) return null;

    const wellBackground = mixColors(theme.background, theme.card, 0.72);

    return (
        <View style={[styles.box, { backgroundColor: wellBackground }]}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Text selectable style={[styles.text, { color: theme.foreground }]}>
                    {lines.map((line, lineIndex) => (
                        <Text key={lineIndex}>
                            {line.map((span, spanIndex) => (
                                <Text
                                    key={spanIndex}
                                    style={{
                                        color: ansiColor(span.fg, theme),
                                        fontFamily: span.bold ? FONT_CODE_BOLD : FONT_CODE,
                                    }}>
                                    {span.text}
                                </Text>
                            ))}
                            {lineIndex < lines.length - 1 ? "\n" : ""}
                        </Text>
                    ))}
                </Text>
            </ScrollView>
            {offered.expandLocal ? (
                <Pressable
                    accessibilityRole="button"
                    onPress={() => setShown(Number.MAX_SAFE_INTEGER)}
                    style={styles.action}>
                    <AppText
                        weight="semibold"
                        style={[styles.actionLabel, { color: theme.accent }]}>
                        Show all {rawLines.length} lines
                    </AppText>
                </Pressable>
            ) : null}
            {offered.fetchFull ? (
                <Pressable
                    accessibilityRole="button"
                    disabled={loading}
                    onPress={() => void actions.loadDetail(props.itemId, "output")}
                    style={styles.action}>
                    <AppText
                        weight="semibold"
                        style={[styles.actionLabel, { color: theme.accent }]}>
                        {loading ? "Loading…" : "Load full output"}
                    </AppText>
                </Pressable>
            ) : null}
            {offered.note ? (
                <AppText style={[styles.note, { color: theme.mutedForeground }]}>
                    {offered.note}
                </AppText>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    box: { marginTop: 4, marginBottom: 8, padding: 10, borderRadius: 12 },
    text: { fontFamily: FONT_CODE, fontSize: 12, lineHeight: 18 },
    action: { minHeight: 44, justifyContent: "center" },
    actionLabel: { fontSize: TYPE.caption },
    note: { fontSize: TYPE.caption, marginTop: 6 },
});
