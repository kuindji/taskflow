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

function sliceOutputLines(
    output: string,
    maxLines: number,
): { visibleText: string; totalLines: number } {
    let totalLines = 1;
    let visibleEnd = -1;
    let i = 0;
    const len = output.length;
    while (i < len) {
        const ch = output.charCodeAt(i);
        if (ch === 13 || ch === 10) {
            if (totalLines === maxLines && visibleEnd === -1) {
                visibleEnd = i;
            }
            if (ch === 13 && i + 1 < len && output.charCodeAt(i + 1) === 10) {
                i += 2;
            } else {
                i += 1;
            }
            totalLines += 1;
            continue;
        }
        i += 1;
    }
    const rawSlice = visibleEnd === -1 ? output : output.slice(0, visibleEnd);
    const visibleText = rawSlice.includes("\r") ? rawSlice.replace(/\r\n|\r/g, "\n") : rawSlice;
    return { visibleText, totalLines };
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
    const { visibleText, totalLines } = useMemo(
        () => sliceOutputLines(props.output, shown),
        [props.output, shown],
    );
    const lines = useMemo(() => parseAnsi(visibleText), [visibleText]);
    const offered = outputActions(
        { status: props.status, outputTruncated: props.outputTruncated },
        totalLines,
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
                        Show all {totalLines} lines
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
