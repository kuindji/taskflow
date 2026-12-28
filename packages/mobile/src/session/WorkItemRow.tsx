import { mixColors, type SdkToolCallItem } from "@taskflow/shared";
import {
    messageMediaItems,
    useSdkSessionStore,
    useSessionMedia,
    viewedImageItem,
} from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TYPE } from "../ui/type";
import { ThemedMarkdown } from "./AssistantText";
import { CommandOutput } from "./CommandOutput";
import { ChatImage } from "./media/ChatImage";
import { useSessionActions } from "./SessionContexts";

const TODO_LABELS = { completed: "done", in_progress: "doing", pending: "todo" } as const;

/** A work-log thumbnail's square frame. */
const THUMBNAIL = { width: 96, height: 96 };

/** The frame an image will fill once its read completes; nothing is fetched meanwhile. */
export function PendingImageFrame(props: {
    frame: { width: number; height: number };
    label: string;
}): ReactElement {
    const theme = useTheme();
    return (
        <View
            accessible
            accessibilityLabel={`Reading ${props.label}`}
            style={[styles.pending, props.frame, { backgroundColor: theme.card }]}
        />
    );
}

/** A completed read of an image path shows it; a running one holds its frame. */
function ViewedImage(props: { path: string; pending: boolean }): ReactElement | null {
    const item = useMemo(() => viewedImageItem(props.path), [props.path]);
    if (!item) return null;
    return (
        <View style={styles.media}>
            {props.pending ? (
                <PendingImageFrame frame={THUMBNAIL} label={item.name} />
            ) : (
                <ChatImage item={item} frame={THUMBNAIL} />
            )}
        </View>
    );
}

/** A tool result's images, as thumbnails. */
function OutputImages(props: {
    itemId: string;
    images: NonNullable<SdkToolCallItem["outputImages"]>;
}): ReactElement {
    const { itemId, images } = props;
    const items = useMemo(
        () => messageMediaItems({ outputImages: [{ itemId, images }] }),
        [itemId, images],
    );
    return (
        <View style={[styles.media, styles.thumbnails]}>
            {items.map((item) => (
                <ChatImage key={item.key} item={item} frame={THUMBNAIL} />
            ))}
        </View>
    );
}

/** One line of the work log, read from the store by id so a streaming item re-renders alone. */
export const WorkItemRow = memo(function WorkItemRow(props: {
    itemId: string;
}): ReactElement | null {
    const theme = useTheme();
    const { sessionKey } = useSessionActions();
    const openFile = useSessionMedia()?.host.onOpenFile;
    const item = useSdkSessionStore((state) => state.sessions[sessionKey]?.itemsById[props.itemId]);
    if (!item) return null;

    const line = (
        kind: string,
        text: string,
        accent: string,
        suffix?: string,
        onPress?: () => void,
    ) => (
        <View style={styles.line}>
            <View style={[styles.badge, { backgroundColor: mixColors(accent, theme.card, 0.14) }]}>
                <AppText mono weight="semibold" style={[styles.kind, { color: accent }]}>
                    {kind}
                </AppText>
            </View>
            <AppText
                mono
                selectable={!onPress}
                onPress={onPress}
                accessibilityRole={onPress ? "link" : undefined}
                style={[styles.code, { color: onPress ? theme.accent : theme.cardForeground }]}>
                {text}
            </AppText>
            {suffix ? (
                <AppText style={[styles.suffix, { color: theme.mutedForeground }]}>
                    {suffix}
                </AppText>
            ) : null}
        </View>
    );

    switch (item.kind) {
        case "assistant_message":
            return (
                <View style={styles.note}>
                    <ThemedMarkdown markdown={item.text} streaming={item.streaming} muted />
                </View>
            );
        case "command_execution": {
            const exit =
                item.status === "running"
                    ? "running"
                    : item.exitCode === undefined || item.exitCode === null
                      ? item.status === "failed"
                          ? "failed"
                          : undefined
                      : `exit ${item.exitCode}`;
            return (
                <View>
                    {line("run", `$ ${item.command}`, theme.ansiYellow, exit)}
                    <CommandOutput
                        itemId={item.id}
                        output={item.output}
                        status={item.status}
                        outputTruncated={item.outputTruncated === true}
                    />
                </View>
            );
        }
        case "file_change":
            return line(
                item.operation,
                item.path,
                item.operation === "delete" ? theme.ansiRed : theme.ansiGreen,
                undefined,
                item.operation === "delete" || !openFile ? undefined : () => openFile(item.path),
            );
        case "file_read":
            return (
                <View>
                    {line(
                        "read",
                        item.path,
                        theme.ansiCyan,
                        undefined,
                        openFile ? () => openFile(item.path, item.startLine) : undefined,
                    )}
                    {item.status === "failed" ? null : (
                        <ViewedImage path={item.path} pending={item.status === "running"} />
                    )}
                </View>
            );
        case "file_search":
            return line("search", item.pattern ?? item.query, theme.ansiBlue);
        case "tool_call":
            return (
                <View>
                    {line(
                        "tool",
                        item.inputSummary
                            ? `${item.toolName}: ${item.inputSummary}`
                            : item.toolName,
                        theme.ansiMagenta,
                    )}
                    {item.outputImages?.length ? (
                        <OutputImages itemId={item.id} images={item.outputImages} />
                    ) : null}
                </View>
            );
        case "todo_list":
            return (
                <View>
                    {item.items.map((entry, index) => (
                        <View key={entry.id ?? index}>
                            {line(
                                TODO_LABELS[entry.status],
                                entry.text,
                                entry.status === "completed"
                                    ? theme.ansiGreen
                                    : entry.status === "in_progress"
                                      ? theme.accent
                                      : theme.mutedForeground,
                            )}
                        </View>
                    ))}
                </View>
            );
        default:
            return null;
    }
});

const styles = StyleSheet.create({
    line: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 5 },
    note: { paddingVertical: 5 },
    badge: {
        minWidth: 48,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 6,
        alignItems: "center",
    },
    kind: { fontSize: 11 },
    code: { flex: 1, minWidth: 0, fontSize: 12.5 },
    suffix: { fontSize: TYPE.caption },
    media: { paddingLeft: 56, paddingBottom: 6 },
    thumbnails: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    pending: { borderRadius: 10 },
});
