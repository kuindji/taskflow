import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { memo, type ReactElement } from "react";
import { StyleSheet, Text, View } from "react-native";

import { FONT_CODE } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { TYPE } from "../ui/type";
import { CommandOutput } from "./CommandOutput";
import { useSessionActions } from "./SessionContexts";

const TODO_LABELS = { completed: "done", in_progress: "doing", pending: "todo" } as const;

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
            <Text numberOfLines={2} style={[styles.code, { color: theme.foreground }]}>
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
            return line("read", item.path);
        case "file_search":
            return line("search", item.pattern ?? item.query);
        case "tool_call":
            return line(
                "tool",
                item.inputSummary ? `${item.toolName}: ${item.inputSummary}` : item.toolName,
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
        case "reasoning":
            return line("think", item.streaming ? "Thinking…" : "Thought process");
        default:
            return null;
    }
});

const styles = StyleSheet.create({
    line: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 5 },
    kind: { width: 46, fontSize: TYPE.caption },
    code: { flex: 1, minWidth: 0, fontFamily: FONT_CODE, fontSize: 12.5 },
    suffix: { fontSize: TYPE.caption },
});
