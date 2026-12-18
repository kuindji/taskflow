import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
    EnrichedMarkdownText,
    type MarkdownCodeBlock,
    type MarkdownImageBlock,
    type MarkdownRenderers,
} from "react-native-enriched-markdown";

import type { FeedRow } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { CodeBlock } from "./CodeBlock";
import { buildMarkdownStyle } from "./markdown-style";
import { AudioSheet } from "./media/AudioSheet";
import { MarkdownMediaBlock } from "./media/MarkdownMediaBlock";
import { MessageMediaContext } from "./media/MessageMediaContext";
import { useMessageMarkdownMedia } from "./media/use-message-markdown-media";
import { useSessionActions } from "./SessionContexts";

// Stable across renders: a new callback each chunk would invalidate the markdown block cache.
// Block media read their message's media from context; the `link` slot stays native, so a
// linked thumbnail keeps its image and its tap reports the link target.
const MARKDOWN_RENDERERS: MarkdownRenderers = {
    code: (block: MarkdownCodeBlock) => <CodeBlock code={block.code} language={block.language} />,
    image: (block: MarkdownImageBlock) => (
        <MarkdownMediaBlock url={block.url} alt={block.altText} />
    ),
};

/**
 * Markdown in the machine's theme, with fenced code handed to `CodeBlock` and media shown from
 * the phone's media file cache (never fetched by the renderer from the Markdown URL).
 */
export function ThemedMarkdown(props: { markdown: string; streaming: boolean }): ReactElement {
    const theme = useTheme();
    const style = useMemo(() => buildMarkdownStyle(theme), [theme]);
    const media = useMessageMarkdownMedia(props.markdown);
    return (
        <MessageMediaContext.Provider value={media.messageMedia}>
            <EnrichedMarkdownText
                key={media.rendererKey}
                markdown={props.markdown}
                markdownStyle={style}
                flavor="github"
                selectable
                streaming={props.streaming}
                renderers={MARKDOWN_RENDERERS}
                resolveImageSource={media.resolveImageSource}
                onImagePress={media.onImagePress}
                onLinkPress={media.onLinkPress}
            />
            {media.audioItem ? (
                <AudioSheet item={media.audioItem} onClose={media.closeAudio} />
            ) : null}
        </MessageMediaContext.Provider>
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
