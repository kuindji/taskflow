import * as Clipboard from "expo-clipboard";
import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { codeRoleColor, highlightCode } from "../lib/highlight";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { MarkdownMutedContext } from "./markdown-style";

const COPIED_MS = 1500;

/** A fenced code block: highlighted spans in theme colours, a horizontal scroll and a Copy button. */
export const CodeBlock = memo(function CodeBlock(props: {
    code: string;
    language: string;
}): ReactElement {
    const theme = useTheme();
    const muted = useContext(MarkdownMutedContext);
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
        <View style={[styles.block, { backgroundColor: muted ? theme.subtleSurface : theme.card }]}>
            <View style={[styles.head, { borderBottomColor: theme.hairline }]}>
                <AppText mono style={[styles.language, { color: theme.mutedForeground }]}>
                    {props.language || "code"}
                </AppText>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={copied ? "Copied code" : "Copy code"}
                    hitSlop={8}
                    onPress={copy}
                    style={styles.copy}>
                    <AppText
                        weight="semibold"
                        style={[
                            styles.copyLabel,
                            { color: muted ? theme.mutedForeground : theme.accent },
                        ]}>
                        {copied ? "Copied" : "Copy"}
                    </AppText>
                </Pressable>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <Text
                    selectable
                    style={[
                        styles.code,
                        muted && styles.mutedCode,
                        { color: muted ? theme.mutedForeground : theme.foreground },
                    ]}>
                    {muted
                        ? props.code
                        : lines.map((line, lineIndex) => (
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
        borderRadius: 16,
        overflow: "hidden",
    },
    head: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingLeft: 14,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    language: { fontSize: TYPE.xs },
    copy: { minHeight: 44, paddingHorizontal: 14, justifyContent: "center" },
    copyLabel: { fontSize: TYPE.caption },
    code: {
        fontFamily: FONT_CODE,
        fontSize: 13,
        lineHeight: 20,
        paddingHorizontal: 14,
        paddingVertical: 12,
    },
    mutedCode: {
        fontSize: 12,
        lineHeight: 18,
    },
});
