import type { SdkAssistantMessageItem } from "@taskflow/shared";
import { useSdkSessionStore, viewedImageItem } from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import {
    EnrichedMarkdownText,
    type MarkdownCodeBlock,
    type MarkdownImageBlock,
    type MarkdownRenderers,
} from "react-native-enriched-markdown";

import { sameAssistantRow, type FeedRow } from "../lib/feed-rows";
import { isRegularWidth } from "../lib/layout";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { CodeBlock } from "./CodeBlock";
import { buildMarkdownStyle, MarkdownMutedContext } from "./markdown-style";
import { AudioSheet } from "./media/AudioSheet";
import { ChatImage } from "./media/ChatImage";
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
 * the phone's media file cache (never fetched by the renderer from the Markdown URL). Generated
 * images follow the text as block images in the same gallery; empty text draws no block.
 */
export function ThemedMarkdown(props: {
    markdown: string;
    streaming: boolean;
    muted?: boolean;
    generatedImages?: SdkAssistantMessageItem["generatedImages"];
}): ReactElement {
    const theme = useTheme();
    const regular = isRegularWidth(useWindowDimensions().width);
    const muted = props.muted === true;
    const style = useMemo(() => buildMarkdownStyle(theme, regular, muted), [theme, regular, muted]);
    const { generatedImages } = props;
    const media = useMessageMarkdownMedia(props.markdown, generatedImages);
    // As on the desktop: only image paths show; items stay stable while the array does.
    const generated = useMemo(
        () => (generatedImages ?? []).flatMap((image) => viewedImageItem(image.path) ?? []),
        [generatedImages],
    );
    return (
        <MarkdownMutedContext.Provider value={muted}>
            <MessageMediaContext.Provider value={media.messageMedia}>
                {props.markdown.trim() === "" ? null : (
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
                )}
                {generated.length > 0 ? (
                    <View style={styles.generated}>
                        {generated.map((item) => (
                            <ChatImage key={item.key} item={item} />
                        ))}
                    </View>
                ) : null}
                {media.audioItem ? (
                    <AudioSheet item={media.audioItem} onClose={media.closeAudio} />
                ) : null}
            </MessageMediaContext.Provider>
        </MarkdownMutedContext.Provider>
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
            <View
                style={
                    row.intermediate
                        ? [styles.intermediateWrap, { borderLeftColor: theme.hairline }]
                        : styles.wrap
                }>
                <ThemedMarkdown
                    markdown={row.text}
                    streaming={row.streaming}
                    muted={row.intermediate}
                    generatedImages={row.generatedImages}
                />
                {row.truncated ? (
                    row.streaming ? (
                        <AppText style={[styles.note, { color: theme.mutedForeground }]}>
                            Message truncated while streaming — full text once it finishes
                        </AppText>
                    ) : (
                        <Pressable
                            accessibilityRole="button"
                            disabled={loading}
                            onPress={() => void actions.loadDetail(row.id, "text")}
                            style={styles.load}>
                            <AppText
                                weight="semibold"
                                style={[styles.loadLabel, { color: theme.accent }]}>
                                {loading ? "Loading…" : "Load full message"}
                            </AppText>
                        </Pressable>
                    )
                ) : null}
            </View>
        );
    },
    (a, b) => sameAssistantRow(a.row, b.row),
);

const styles = StyleSheet.create({
    wrap: { paddingHorizontal: 16, paddingVertical: 6 },
    intermediateWrap: {
        marginLeft: 18,
        marginRight: 16,
        marginVertical: 2,
        paddingLeft: 12,
        paddingVertical: 2,
        borderLeftWidth: 2,
    },
    generated: { gap: 8, marginTop: 8 },
    note: { fontSize: TYPE.caption, fontStyle: "italic", marginTop: 4 },
    load: { minHeight: 44, justifyContent: "center" },
    loadLabel: { fontSize: TYPE.caption },
});
