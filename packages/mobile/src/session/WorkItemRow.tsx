import type { SdkToolCallItem } from "@taskflow/shared";
import { messageMediaItems, useSdkSessionStore, viewedImageItem } from "@taskflow/session-ui/core";
import { memo, useMemo, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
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
    const item = useSdkSessionStore((state) => state.sessions[sessionKey]?.itemsById[props.itemId]);
    if (!item) return null;

    const line = (kind: string, text: string, suffix?: string) => (
        <View style={styles.line}>
            <Text style={[styles.kind, { color: theme.mutedForeground }]}>{kind}</Text>
            <Text selectable style={[styles.code, { color: theme.foreground }]}>
                {text}
            </Text>
            {suffix ? (
                <Text style={[styles.suffix, { color: theme.mutedForeground }]}>{suffix}</Text>
            ) : null}
        </View>
    );

    switch (item.kind) {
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
                    {line("run", `$ ${item.command}`, exit)}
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
            return line(item.operation, item.path);
        case "file_read":
            return (
                <View>
                    {line("read", item.path)}
                    {item.status === "failed" ? null : (
                        <ViewedImage path={item.path} pending={item.status === "running"} />
                    )}
                </View>
            );
        case "file_search":
            return line("search", item.pattern ?? item.query);
        case "tool_call":
            return (
                <View>
                    {line(
                        "tool",
                        item.inputSummary
                            ? `${item.toolName}: ${item.inputSummary}`
                            : item.toolName,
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
                            {line(TODO_LABELS[entry.status], entry.text)}
                        </View>
                    ))}
                </View>
            );
        default:
            return null;
    }
});

const styles = StyleSheet.create({
    line: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 5 },
    kind: { width: 46, fontSize: TYPE.caption },
    code: { flex: 1, minWidth: 0, fontFamily: FONT_CODE, fontSize: 12.5 },
    suffix: { fontSize: TYPE.caption },
    media: { paddingLeft: 54, paddingBottom: 6 },
    thumbnails: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
    pending: { borderRadius: 10 },
});
