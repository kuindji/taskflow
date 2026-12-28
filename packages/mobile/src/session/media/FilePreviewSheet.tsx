import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type FileReadResponse } from "@taskflow/shared";
import { useEffect, useMemo, useState } from "react";
import {
    ActivityIndicator,
    FlatList,
    Modal,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { codeRoleColor, highlightCode } from "../../lib/highlight";
import { useTheme } from "../../theme/useTheme";
import { AppText } from "../../ui/AppText";
import { Button } from "../../ui/Button";
import { SheetHeader } from "../../ui/SheetChrome";
import { TYPE } from "../../ui/type";

const LINE_HEIGHT = 22;
const NUMBER_WIDTH = 62;
const ROW_PADDING_RIGHT = 16;
const MAX_HIGHLIGHT_CHARS = 32_000;
const MAX_HIGHLIGHT_LINE_CHARS = 1_000;
// Monospace with allowFontScaling=false: Menlo/SF Mono at 13pt is ~7.8pt per glyph; 8.5pt
// leaves headroom for wider glyphs without clipping long lines. Cap at 16,000pt to stay safe
// for CoreAnimation backing layers on single-line minified files.
const CHAR_WIDTH = 8.5;
const MAX_CONTENT_WIDTH = 16_000;

function SourceLines({ content, path, line }: { content: string; path: string; line?: number }) {
    const theme = useTheme();
    const { lines, contentWidth } = useMemo(() => {
        const code = content.replace(/\r\n?/g, "\n").replace(/\t/g, "    ");
        const rawLines = code.split("\n");
        let maxChars = 0;
        for (const raw of rawLines) {
            if (raw.length > maxChars) maxChars = raw.length;
        }
        // Large or minified files stay plain. Only visible rows mount native Text views.
        const language = /\.([a-z0-9]+)$/i.exec(path)?.[1];
        const renderedLines =
            code.length < MAX_HIGHLIGHT_CHARS && maxChars <= MAX_HIGHLIGHT_LINE_CHARS && language
                ? highlightCode(code, language)
                : rawLines;
        const estimatedWidth = NUMBER_WIDTH + ROW_PADDING_RIGHT + Math.ceil(maxChars * CHAR_WIDTH);
        return {
            lines: renderedLines,
            contentWidth: Math.min(estimatedWidth, MAX_CONTENT_WIDTH),
        };
    }, [content, path]);
    const selected = line && line <= lines.length ? line : 0;
    return (
        <ScrollView horizontal contentContainerStyle={styles.source}>
            <FlatList<(typeof lines)[number]>
                data={lines}
                style={{ minWidth: contentWidth }}
                contentContainerStyle={styles.listContent}
                initialScrollIndex={Math.max(0, selected - 4)}
                getItemLayout={(_, index) => ({
                    length: LINE_HEIGHT,
                    offset: LINE_HEIGHT * index,
                    index,
                })}
                keyExtractor={(_, index) => String(index)}
                renderItem={({ item, index }) => (
                    <View
                        style={[
                            styles.row,
                            index + 1 === selected && { backgroundColor: theme.subtleSurface },
                        ]}>
                        <AppText
                            mono
                            allowFontScaling={false}
                            style={[
                                styles.number,
                                {
                                    color:
                                        index + 1 === selected
                                            ? theme.accent
                                            : theme.mutedForeground,
                                },
                            ]}>
                            {index + 1}
                        </AppText>
                        <AppText
                            mono
                            allowFontScaling={false}
                            numberOfLines={1}
                            selectable
                            style={[styles.code, { color: theme.foreground }]}>
                            {typeof item === "string"
                                ? item
                                : item.map((span, i) => (
                                      <Text
                                          key={i}
                                          style={{ color: codeRoleColor(span.role, theme) }}>
                                          {span.text}
                                      </Text>
                                  ))}
                        </AppText>
                    </View>
                )}
            />
        </ScrollView>
    );
}

interface FilePreviewProps {
    sessionId: string;
    transport: SdkTransport;
    path: string;
    line?: number;
    onClose: () => void;
}

export function FilePreviewSheet({ sessionId, transport, path, line, onClose }: FilePreviewProps) {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const [result, setResult] = useState<FileReadResponse | "failed" | null>(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let active = true;
        setResult(null);
        void transport
            .sendRequest<FileReadResponse>(MSG.SDK_SESSION_FILE_PREVIEW, { sessionId, path })
            .then(
                (response) => {
                    if (active) setResult(response);
                },
                () => {
                    if (active) setResult("failed");
                },
            );
        return () => {
            active = false;
        };
    }, [sessionId, transport, path, attempt]);

    const name = path.split(/[\\/]/).at(-1) ?? path;
    return (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
            <View
                style={[
                    styles.sheet,
                    { backgroundColor: theme.background, paddingBottom: insets.bottom },
                ]}>
                <SheetHeader title={name} onClose={onClose} />
                <AppText
                    mono
                    selectable
                    style={[
                        styles.path,
                        { color: theme.mutedForeground, borderBottomColor: theme.hairline },
                    ]}>
                    {path}
                </AppText>
                {result && result !== "failed" && result.content ? (
                    <SourceLines content={result.content} path={path} line={line} />
                ) : (
                    <View style={styles.message}>
                        {!result ? (
                            <ActivityIndicator
                                accessibilityLabel="Loading file"
                                color={theme.accent}
                            />
                        ) : (
                            <AppText style={{ color: theme.mutedForeground }}>
                                {result === "failed"
                                    ? "File unavailable in this chat."
                                    : result.state === "tooLarge"
                                      ? "This file is too large to preview."
                                      : result.state === "binary"
                                        ? "This binary file has no text preview."
                                        : "This file is empty."}
                            </AppText>
                        )}
                        {result === "failed" ? (
                            <Button label="Try again" onPress={() => setAttempt((n) => n + 1)} />
                        ) : null}
                    </View>
                )}
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    sheet: { flex: 1 },
    path: {
        fontSize: TYPE.xs,
        paddingHorizontal: 16,
        paddingBottom: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    message: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, gap: 12 },
    source: { flexGrow: 1 },
    listContent: { paddingVertical: 10 },
    row: {
        flexDirection: "row",
        height: LINE_HEIGHT,
        alignItems: "center",
        paddingRight: ROW_PADDING_RIGHT,
    },
    number: { width: NUMBER_WIDTH, paddingRight: 12, textAlign: "right", fontSize: TYPE.xs },
    code: { fontSize: TYPE.caption, lineHeight: LINE_HEIGHT },
});
