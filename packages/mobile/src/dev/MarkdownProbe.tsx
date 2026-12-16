import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
    EnrichedMarkdownText,
    type MarkdownCodeBlock,
    type MarkdownRenderers,
    type MarkdownStyle,
} from "react-native-enriched-markdown";
import { SafeAreaView } from "react-native-safe-area-context";

import type { MobileTheme } from "../lib/theme-build";
import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { PROBE_REPLY } from "./probe-reply";

const STREAM_MS = 10_000;
const TICK_MS = 50;
const DROPPED_FRAME_GAP_MS = 20;

function markdownStyle(theme: MobileTheme): MarkdownStyle {
    const body = { color: theme.foreground, fontSize: 16, lineHeight: 23 };
    const heading = (fontSize: number) => ({
        color: theme.foreground,
        fontSize,
        fontWeight: "600",
        marginTop: 8,
        marginBottom: 6,
    });
    return {
        paragraph: { ...body, marginBottom: 8 },
        h2: heading(20),
        h3: heading(18),
        h4: heading(16),
        list: { ...body, bulletColor: theme.mutedForeground, markerColor: theme.mutedForeground },
        blockquote: {
            ...body,
            color: theme.mutedForeground,
            borderColor: theme.border,
            backgroundColor: theme.card,
        },
        link: { color: theme.accent },
        code: { color: theme.foreground, backgroundColor: theme.card, fontFamily: FONT_CODE },
        strong: { color: theme.foreground },
        table: {
            ...body,
            fontSize: 14,
            borderColor: theme.border,
            headerBackgroundColor: theme.card,
            headerTextColor: theme.foreground,
            rowEvenBackgroundColor: theme.background,
            rowOddBackgroundColor: theme.card,
        },
    };
}

/** Stand-in for Section 6's CodeBlock: proves fenced code reaches our own component. */
function ProbeCodeBlock(props: { block: MarkdownCodeBlock }): ReactElement {
    const theme = useTheme();
    return (
        <View style={[styles.code, { backgroundColor: theme.warningTint }]}>
            <Text selectable style={[styles.codeText, { color: theme.foreground }]}>
                {props.block.code}
            </Text>
        </View>
    );
}

// Stable across renders: a new callback each chunk would invalidate the fork's block cache.
const RENDERERS: MarkdownRenderers = {
    code: (block: MarkdownCodeBlock) => <ProbeCodeBlock block={block} />,
};

/** Streams a fixed reply at 20 Hz for 10 s and counts JS frames that took longer than 20 ms. */
export function MarkdownProbe(): ReactElement {
    const theme = useTheme();
    const style = useMemo(() => markdownStyle(theme), [theme]);
    const [length, setLength] = useState(PROBE_REPLY.length);
    const [running, setRunning] = useState(false);
    const [dropped, setDropped] = useState<number | null>(null);
    const droppedRef = useRef(0);

    useEffect(() => {
        if (!running) return;
        const start = Date.now();
        const step = Math.ceil(PROBE_REPLY.length / (STREAM_MS / TICK_MS));
        setLength(0);
        droppedRef.current = 0;
        const timer = setInterval(() => {
            setLength((current) => Math.min(PROBE_REPLY.length, current + step));
        }, TICK_MS);
        let last = performance.now();
        let frame = requestAnimationFrame(function count(now) {
            if (now - last > DROPPED_FRAME_GAP_MS) droppedRef.current += 1;
            last = now;
            if (Date.now() - start < STREAM_MS) {
                frame = requestAnimationFrame(count);
            } else {
                clearInterval(timer);
                setLength(PROBE_REPLY.length);
                setDropped(droppedRef.current);
                setRunning(false);
            }
        });
        return () => {
            clearInterval(timer);
            cancelAnimationFrame(frame);
        };
    }, [running]);

    return (
        <SafeAreaView style={[styles.screen, { backgroundColor: theme.background }]}>
            <View style={styles.toolbar}>
                <Pressable
                    accessibilityRole="button"
                    disabled={running}
                    onPress={() => setRunning(true)}
                    style={[styles.button, { backgroundColor: theme.secondary }]}>
                    <Text style={{ color: theme.secondaryForeground }}>
                        {running ? "Streaming…" : "Stream 10 s"}
                    </Text>
                </Pressable>
                <Text style={{ color: theme.mutedForeground }}>
                    dropped frames: {dropped === null ? "–" : dropped}
                </Text>
            </View>
            <ScrollView contentContainerStyle={styles.content}>
                <EnrichedMarkdownText
                    markdown={PROBE_REPLY.slice(0, length)}
                    markdownStyle={style}
                    flavor="github"
                    selectable
                    streaming={running}
                    renderers={RENDERERS}
                />
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    toolbar: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 16,
        paddingVertical: 8,
    },
    button: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
    content: { padding: 16 },
    code: { borderRadius: 8, padding: 12, marginVertical: 6 },
    codeText: { fontFamily: FONT_CODE, fontSize: 13, lineHeight: 19 },
});
