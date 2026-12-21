// Ported from t3code (MIT): apps/mobile/src/features/threads/HtmlRenderWebView.tsx at 6e8a3394 (HtmlRenderRow).
import type { SdkHtmlRender } from "@taskflow/shared";
import { memo, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { sameHtmlRenderRow, type FeedRow } from "../../lib/feed-rows";
import { useTheme } from "../../theme/useTheme";
import { ExpandIcon } from "../../ui/Icons";
import { TYPE } from "../../ui/type";
import {
    HTML_RENDER_HEADER_HEIGHT,
    HTML_RENDER_ROW_BOTTOM_MARGIN,
    HTML_RENDER_ROW_HORIZONTAL_PADDING,
} from "./html-render-metrics";
import { HtmlRenderView } from "./HtmlRenderView";

/** Feed row for a completed `html_render` tool call: header with title + expand button, then inline WebView. */
export const HtmlRenderRow = memo(
    function HtmlRenderRow(props: {
        row: Extract<FeedRow, { kind: "html-render" }>;
        width: number;
        onExpand: (render: SdkHtmlRender) => void;
    }): ReactElement {
        const theme = useTheme();
        const { render } = props.row;

        return (
            <View style={styles.row}>
                <View style={styles.header}>
                    <Text
                        numberOfLines={1}
                        style={[styles.title, { color: theme.mutedForeground }]}>
                        {render.title}
                    </Text>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Expand ${render.title}`}
                        hitSlop={8}
                        onPress={() => props.onExpand(render)}
                        style={[
                            styles.expandButton,
                            { backgroundColor: theme.card, borderColor: theme.hairline },
                        ]}>
                        <ExpandIcon color={theme.foreground} size={13} />
                    </Pressable>
                </View>
                <HtmlRenderView render={render} nested width={props.width} />
            </View>
        );
    },
    (a, b) => sameHtmlRenderRow(a.row, b.row) && a.width === b.width && a.onExpand === b.onExpand,
);

const styles = StyleSheet.create({
    row: {
        paddingHorizontal: HTML_RENDER_ROW_HORIZONTAL_PADDING,
        marginBottom: HTML_RENDER_ROW_BOTTOM_MARGIN,
    },
    header: {
        height: HTML_RENDER_HEADER_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
    },
    title: { flex: 1, minWidth: 0, fontSize: TYPE.caption, fontWeight: "500" },
    expandButton: {
        width: 28,
        height: 28,
        borderRadius: 14,
        borderWidth: StyleSheet.hairlineWidth,
        alignItems: "center",
        justifyContent: "center",
    },
});
