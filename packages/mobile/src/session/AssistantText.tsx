import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import {
    EnrichedMarkdownText,
    type LinkPressEvent,
    type MarkdownCodeBlock,
    type MarkdownImageSource,
    type MarkdownRenderers,
} from "react-native-enriched-markdown";

import type { FeedRow } from "../lib/feed-rows";
import { webLinkUrl } from "../lib/web-link";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { CodeBlock } from "./CodeBlock";
import { buildMarkdownStyle } from "./markdown-style";
import { useSessionActions } from "./SessionContexts";

// Stable across renders: a new callback each chunk would invalidate the markdown block cache.
const MARKDOWN_RENDERERS: MarkdownRenderers = {
    code: (block: MarkdownCodeBlock) => <CodeBlock code={block.code} language={block.language} />,
};

// Remote images would contact a third party when a chat opens, outside the Tailscale-only
// connection. An empty source keeps the placeholder and never requests the Markdown URL.
const BLOCK_IMAGE: MarkdownImageSource = { uri: "" };
const blockImages = (): Promise<MarkdownImageSource> => Promise.resolve(BLOCK_IMAGE);

// The renderer opens nothing itself: every link tap (text, tables, quotes) arrives here.
const openLink = (event: LinkPressEvent): void => {
    const url = webLinkUrl(event.url);
    if (url) Linking.openURL(url).catch(() => {});
};

/** Markdown in the machine's theme, with fenced code handed to `CodeBlock`. */
export function ThemedMarkdown(props: { markdown: string; streaming: boolean }): ReactElement {
    const theme = useTheme();
    const style = useMemo(() => buildMarkdownStyle(theme), [theme]);
    return (
        <EnrichedMarkdownText
            markdown={props.markdown}
            markdownStyle={style}
            flavor="github"
            selectable
            streaming={props.streaming}
            renderers={MARKDOWN_RENDERERS}
            resolveImageSource={blockImages}
            onLinkPress={openLink}
        />
    );
}

/** Plain prose on the background. A message the wire cut short offers "Load full message". */
export const AssistantText = memo(
    function AssistantText(props: { row: Extract<FeedRow, { kind: "assistant" }> }): ReactElement {
        const theme = useTheme();
        const actions = useSessionActions();
        const { row } = props;
        const loading = useSdkSessionStore(
            (state) => state.sessions[actions.sessionKey]?.itemDetailLoading[`${row.id}:text`],
        );
        return (
            <View style={styles.wrap}>
                <ThemedMarkdown markdown={row.text} streaming={row.streaming} />
                {row.truncated ? (
                    row.streaming ? (
                        <Text style={[styles.note, { color: theme.mutedForeground }]}>
                            Message truncated while streaming — full text once it finishes
                        </Text>
                    ) : (
                        <Pressable
                            accessibilityRole="button"
                            disabled={loading}
                            onPress={() => void actions.loadDetail(row.id, "text")}
                            style={styles.load}>
                            <Text style={[styles.loadLabel, { color: theme.accent }]}>
                                {loading ? "Loading…" : "Load full message"}
                            </Text>
                        </Pressable>
                    )
                ) : null}
            </View>
        );
    },
    (a, b) =>
        a.row.text === b.row.text &&
        a.row.streaming === b.row.streaming &&
        a.row.truncated === b.row.truncated &&
        a.row.id === b.row.id,
);

const styles = StyleSheet.create({
    wrap: { paddingHorizontal: 16, paddingVertical: 6 },
    note: { fontSize: TYPE.caption, fontStyle: "italic", marginTop: 4 },
    load: { minHeight: 44, justifyContent: "center" },
    loadLabel: { fontSize: TYPE.caption, fontWeight: "600" },
});
