import { memo, useContext, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { codeRoleColor, highlightCode } from "../lib/highlight";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { MarkdownMutedContext } from "./markdown-style";
import { useCopy } from "./use-copy";

const MAX_HIGHLIGHT_CHARS = 32_000;
const MAX_HIGHLIGHT_LINE_CHARS = 1_000;

function canHighlightCode(code: string): boolean {
    if (code.length > MAX_HIGHLIGHT_CHARS) return false;
    let lineStart = 0;
    while (lineStart < code.length) {
        const nl = code.indexOf("\n", lineStart);
        const lineEnd = nl === -1 ? code.length : nl;
        if (lineEnd - lineStart > MAX_HIGHLIGHT_LINE_CHARS) return false;
        if (nl === -1) break;
        lineStart = nl + 1;
    }
    return true;
}

const STREAM_HIGHLIGHT_DEBOUNCE_MS = 150;

/** A fenced code block: highlighted spans in theme colours, a horizontal scroll and a Copy button. */
export const CodeBlock = memo(function CodeBlock(props: {
    code: string;
    language: string;
}): ReactElement {
    const theme = useTheme();
    const muted = useContext(MarkdownMutedContext);
    const { copied, copy } = useCopy(props.code);
    // Highlight immediately on initial mount (static/completed blocks), but debounce
    // re-tokenization while `code` is actively changing chunk-by-chunk during streaming.
    const [settledCode, setSettledCode] = useState(props.code);
    useEffect(() => {
        if (props.code === settledCode) return undefined;
        const timer = setTimeout(() => {
            setSettledCode(props.code);
        }, STREAM_HIGHLIGHT_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [props.code, settledCode]);

    const isSettled = props.code === settledCode;
    const lines = useMemo(
        () =>
            muted || !isSettled || !canHighlightCode(settledCode)
                ? null
                : highlightCode(settledCode, props.language || undefined),
        [muted, isSettled, settledCode, props.language],
    );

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
                    {muted || lines === null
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
