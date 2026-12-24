import { LegendList } from "@legendapp/list/react-native";
import { deleteClosedChat, useMobileStore, type ClosedChatOwner } from "@taskflow/mobile-core";
import { useToday } from "@taskflow/session-ui/core";
import {
    CHATS_EMPTY,
    CLOSED_CHATS_OUTDATED,
    chatHistory,
    closedTime,
    groupChats,
    isOpenChat,
    type ClosedChat,
    type HistoryChat,
    type OpenChat,
    type SessionRef,
} from "@taskflow/shared";
import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import {
    ActivityIndicator,
    Alert,
    Pressable,
    RefreshControl,
    StyleSheet,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { errorMessage } from "../lib/composer-state";
import { TERMINALS_OUTDATED } from "../lib/session-view";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { PenIcon } from "../ui/PenIcon";
import { agentPenIconName } from "../ui/pen-icon-names";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { restoreChat, useIsRestoring } from "./restore-chat";
import { useClosedChats } from "./useClosedChats";

type ListItem =
    { kind: "day"; key: string; title: string } | { kind: "chat"; key: string; chat: HistoryChat };

const NO_CHATS: ClosedChat[] = [];
const NO_SESSIONS: SessionRef[] = [];

/** What a row says under its name, besides the time. */
function rowNote(chat: HistoryChat, canOpen: boolean): string | null {
    if (!canOpen) return TERMINALS_OUTDATED;
    if (isOpenChat(chat) || chat.restorable) return null;
    return chat.reason ? `Can't be restored. ${chat.reason}` : "Can't be restored";
}

function ChatRow(props: {
    chat: HistoryChat;
    /** False for a terminal on a machine that has none for this app. */
    canOpen: boolean;
    /** Why the last try to restore it failed. */
    error: string | undefined;
    onPress: () => void;
    /** Only a closed chat can be deleted. */
    onDelete: (() => void) | undefined;
}): ReactElement {
    const theme = useTheme();
    const { chat, canOpen } = props;
    const isOpen = isOpenChat(chat);
    // The restore of a chat that is open already still waits for its agent to start.
    const restoring = useIsRestoring(chat.id) && !isOpen;
    const note = rowNote(chat, canOpen);
    const time = isOpen ? "open" : `closed ${closedTime(chat)}`;
    const disabled = !canOpen || restoring;

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={[`${chat.type} ${chat.label}`, time, note]
                .filter(Boolean)
                .join(", ")}
            accessibilityHint={
                disabled ? undefined : isOpen ? "Shows the chat" : "Restores the chat"
            }
            accessibilityState={{ disabled, busy: restoring }}
            accessibilityActions={
                disabled || !props.onDelete ? undefined : [{ name: "delete", label: "Delete" }]
            }
            onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === "delete") props.onDelete?.();
            }}
            disabled={disabled}
            onPress={props.onPress}
            onLongPress={props.onDelete}
            style={({ pressed }) => [
                styles.row,
                { backgroundColor: theme.card },
                !canOpen && styles.closedOff,
                pressed && styles.pressed,
            ]}>
            <View style={styles.icon}>
                {restoring ? (
                    <ActivityIndicator size="small" color={theme.mutedForeground} />
                ) : (
                    <PenIcon
                        name={agentPenIconName(chat.type)}
                        color={theme.cardForeground}
                        size={16}
                    />
                )}
            </View>
            <View style={styles.text}>
                <AppText
                    weight="medium"
                    numberOfLines={2}
                    style={[styles.label, { color: theme.cardForeground }]}>
                    {chat.label}
                </AppText>
                <AppText style={[styles.meta, { color: theme.mutedForeground }]}>{time}</AppText>
                {note ? (
                    <AppText style={[styles.meta, { color: theme.mutedForeground }]}>
                        {note}
                    </AppText>
                ) : null}
                {props.error !== undefined && !restoring ? (
                    <AppText
                        accessibilityRole="alert"
                        style={[styles.meta, { color: theme.destructive }]}>
                        {props.error}
                    </AppText>
                ) : null}
            </View>
        </Pressable>
    );
}

/**
 * The chats of a task or project: the open ones, then the closed ones by day, newest first. A tap
 * shows an open one and restores a closed one. The host puts its own header over the top
 * `topInset` points.
 */
export function ChatList(props: {
    owner: ClosedChatOwner;
    /** 0 until the header is measured. */
    topInset: number;
    /**
     * The tapped chat is open. `restored`: it was closed until now. Then this is also called when
     * the list has gone since, but not when another chat was tapped after it.
     */
    onOpenChat: (sessionId: string, restored: boolean) => void;
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const { transport, backendId, terminalsSupported } = useConnection();
    const { state, refreshError, online, refresh } = useClosedChats(props.owner);
    const { owner, onOpenChat } = props;
    const sessions = useMobileStore(
        (s) =>
            ("taskId" in owner
                ? s.tasks.find((task) => task.id === owner.taskId)
                : s.projects.find((project) => project.id === owner.projectId)
            )?.sessions ?? NO_SESSIONS,
    );
    const lastTapped = useRef<string | null>(null);
    const [pulled, setPulled] = useState(false);
    /** By chat and closing time: a chat closed again starts without its old error. */
    const [errors, setErrors] = useState<Record<string, string>>({});

    const closed = state.kind === "ready" ? state.chats : NO_CHATS;
    const today = useToday();
    const items = useMemo(
        () =>
            groupChats(chatHistory(sessions, closed), today).flatMap<ListItem>(
                ({ title, chats: day }) => [
                    { kind: "day", key: `day:${title}`, title },
                    ...day.map((chat): ListItem => ({ kind: "chat", key: chat.id, chat })),
                ],
            ),
        [sessions, closed, today],
    );

    const handleRestore = useCallback(
        async (chat: ClosedChat) => {
            if (!transport || !backendId) return;
            lastTapped.current = chat.id;
            const key = errorKey(chat);
            setErrors(({ [key]: _, ...rest }) => rest);
            try {
                const isOpen = await restoreChat({
                    transport,
                    backendId,
                    sessionId: chat.id,
                    terminalColors: theme.terminal,
                });
                if (isOpen && lastTapped.current === chat.id) onOpenChat(chat.id, true);
            } catch (error) {
                setErrors((prev) => ({ ...prev, [key]: errorMessage(error) }));
            }
        },
        [transport, backendId, theme, onOpenChat],
    );

    const handleOpen = useCallback(
        (chat: OpenChat) => {
            lastTapped.current = chat.id;
            onOpenChat(chat.id, false);
        },
        [onOpenChat],
    );

    const handleDelete = useCallback(
        (chat: ClosedChat) => {
            if (!transport) return;
            const remove = async () => {
                try {
                    await deleteClosedChat(transport, chat.id);
                    await refresh();
                } catch (error) {
                    Alert.alert("Couldn't delete the chat", errorMessage(error));
                }
            };
            Alert.alert(
                `Delete "${chat.label}"?`,
                "The conversation is removed from Taskflow and can't be restored.",
                [
                    { text: "Cancel", style: "cancel" },
                    { text: "Delete", style: "destructive", onPress: () => void remove() },
                ],
            );
        },
        [transport, refresh],
    );

    const handlePull = useCallback(async () => {
        setPulled(true);
        await refresh();
        setPulled(false);
    }, [refresh]);

    const renderItem = useCallback(
        ({ item }: { item: ListItem }): ReactElement => {
            if (item.kind === "day") {
                return (
                    <AppText
                        accessibilityRole="header"
                        weight="semibold"
                        style={[styles.day, { color: theme.mutedForeground }]}>
                        {item.title}
                    </AppText>
                );
            }
            const { chat } = item;
            const canOpen = chat.mode === "sdk" || terminalsSupported;
            return isOpenChat(chat) ? (
                <ChatRow
                    chat={chat}
                    canOpen={canOpen}
                    error={undefined}
                    onPress={() => handleOpen(chat)}
                    onDelete={undefined}
                />
            ) : (
                <ChatRow
                    chat={chat}
                    canOpen={canOpen}
                    error={errors[errorKey(chat)]}
                    onPress={() => void handleRestore(chat)}
                    onDelete={() => handleDelete(chat)}
                />
            );
        },
        [theme, errors, terminalsSupported, handleOpen, handleRestore, handleDelete],
    );

    const rowState = useMemo(() => ({ errors, terminalsSupported }), [errors, terminalsSupported]);

    const failure = state.kind === "error" ? state.message : refreshError;
    const note =
        state.kind === "outdated"
            ? CLOSED_CHATS_OUTDATED
            : state.kind === "loading"
              ? online
                  ? "Loading…"
                  : "This machine is offline."
              : state.kind === "ready"
                ? CHATS_EMPTY
                : null;
    const noteText =
        note === null ? null : (
            <AppText style={[styles.note, { color: theme.mutedForeground }]}>{note}</AppText>
        );

    // Padding that grows later would leave the list scrolled down by it, with its first rows hidden.
    if (props.topInset === 0) return <View style={styles.list} />;

    return (
        <LegendList
            data={items}
            extraData={rowState}
            keyExtractor={(item) => item.key}
            renderItem={renderItem}
            keyboardShouldPersistTaps="handled"
            estimatedItemSize={64}
            style={styles.list}
            contentContainerStyle={{
                paddingHorizontal: SPACING.md,
                paddingTop: props.topInset + 8,
                paddingBottom: insets.bottom + SPACING.xl,
            }}
            scrollIndicatorInsets={{ top: props.topInset }}
            refreshControl={
                <RefreshControl
                    refreshing={pulled}
                    onRefresh={() => void handlePull()}
                    tintColor={theme.mutedForeground}
                    progressViewOffset={props.topInset}
                />
            }
            ListHeaderComponent={
                failure === null ? null : (
                    <View
                        accessibilityRole="alert"
                        style={[styles.failure, { backgroundColor: theme.destructiveTint }]}>
                        <AppText
                            weight="medium"
                            style={[
                                styles.failureText,
                                { color: theme.destructiveTintForeground },
                            ]}>
                            Closed chats could not be loaded: {failure}
                        </AppText>
                        <Button
                            variant="subtle"
                            size="sm"
                            icon="restart"
                            label="Try again"
                            disabled={!online}
                            onPress={() => void refresh()}
                            style={styles.retry}
                        />
                    </View>
                )
            }
            ListEmptyComponent={noteText}
            ListFooterComponent={state.kind === "outdated" && items.length > 0 ? noteText : null}
        />
    );
}

function errorKey(chat: ClosedChat): string {
    return `${chat.id} ${chat.closedAt}`;
}

const styles = StyleSheet.create({
    list: { flex: 1 },
    day: {
        fontSize: TYPE.caption,
        lineHeight: 18,
        paddingHorizontal: SPACING.xs,
        paddingTop: 10,
        paddingBottom: 6,
    },
    row: {
        flexDirection: "row",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 11,
        marginBottom: 8,
        borderRadius: RADIUS.md,
    },
    closedOff: { opacity: 0.5 },
    pressed: { opacity: 0.7 },
    icon: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
    text: { flex: 1, minWidth: 0, gap: 1 },
    label: { fontSize: TYPE.second, lineHeight: 20 },
    meta: { fontSize: TYPE.xs, lineHeight: 17 },
    failure: { padding: 14, marginBottom: 8, borderRadius: RADIUS.md, gap: 10 },
    failureText: { fontSize: TYPE.sm, lineHeight: 20 },
    retry: { alignSelf: "flex-start" },
    note: { marginTop: 40, fontSize: TYPE.second, lineHeight: 22, textAlign: "center" },
});
