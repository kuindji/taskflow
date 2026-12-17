import * as Clipboard from "expo-clipboard";
import { memo, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { codeRoleColor, highlightCode } from "../lib/highlight";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";

const COPIED_MS = 1500;

/** A fenced code block: highlighted spans in theme colours, a horizontal scroll and a Copy button. */
export const CodeBlock = memo(function CodeBlock(props: {
    code: string;
    language: string;
}): ReactElement {
    const theme = useTheme();
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lines = useMemo(
        () => highlightCode(props.code, props.language || undefined),
        [props.code, props.language],
    );

    useEffect(
        () => () => {
            if (timer.current) clearTimeout(timer.current);
        },
        [],
    );

    const copy = () => {
        void Clipboard.setStringAsync(props.code).then(() => {
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), COPIED_MS);
        });
    };

    return (
        <View style={[styles.block, { backgroundColor: theme.card, borderColor: theme.hairline }]}>
            <View style={[styles.head, { borderBottomColor: theme.hairline }]}>
                <Text style={[styles.language, { color: theme.mutedForeground }]}>
                    {props.language || "code"}
                </Text>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={copied ? "Copied code" : "Copy code"}
                    hitSlop={8}
                    onPress={copy}
                    style={styles.copy}>
                    <Text style={[styles.copyLabel, { color: theme.accent }]}>
                        {copied ? "Copied" : "Copy"}
                    </Text>
                </Pressable>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Text selectable style={[styles.code, { color: theme.foreground }]}>
                    {lines.map((line, lineIndex) => (
                        <Text key={lineIndex}>
                            {line.map((span, spanIndex) => (
                                <Text
                                    key={spanIndex}
                                    style={{ color: codeRoleColor(span.role, theme) }}>
                                    {span.text}
                                </Text>
                            ))}
                            {lineIndex < lines.length - 1 ? "\n" : ""}
                        </Text>
                    ))}
                </Text>
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create({
    block: {
        marginVertical: 6,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: "hidden",
    },
    head: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingLeft: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    language: { fontSize: TYPE.caption },
    copy: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center" },
    copyLabel: { fontSize: TYPE.caption, fontWeight: "600" },
    code: {
        fontFamily: FONT_CODE,
        fontSize: 13,
        lineHeight: 20,
        paddingHorizontal: 12,
        paddingVertical: 10,
    },
});
