import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useMobileStore } from "@taskflow/mobile-core";
import { htmlRenderFrameHeight, type SdkHtmlRender } from "@taskflow/shared";
import {
    isSessionRunning,
    secretCardKey,
    useSdkSessionStore,
    useSessionMedia,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import {
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactElement,
} from "react";
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";

import { buildFeedRows, rowIndexForRequest, type FeedRow } from "../lib/feed-rows";
import { requestToFocus } from "../lib/session-nav";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { TextButton } from "../ui/Button";
import { BOTTOM_DOCK_OVERLAP, BOTTOM_SKIRT_HEIGHT } from "../ui/Chrome";
import { resolveGlassFallback, useGlassState } from "../ui/glass-surface-model";
import { GlassSurface } from "../ui/GlassSurface";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { ApprovalCard } from "./ApprovalCard";
import { AssistantText } from "./AssistantText";
import { fullscreenHtmlRender } from "./html-render/fullscreen-render-store";
import {
    HTML_RENDER_ROW_HORIZONTAL_PADDING,
    htmlRenderRowHeight,
} from "./html-render/html-render-metrics";
import { HtmlRenderRow } from "./html-render/HtmlRenderRow";
import { PlanCard } from "./PlanCard";
import { QuestionCard } from "./QuestionCard";
import { QueuedRow } from "./QueuedRow";
import { SecretRequestCard } from "./SecretRequestCard";
import { SecretRequestRow } from "./SecretRequestRow";
import { SessionActionsContext } from "./SessionContexts";
import { UserTurn } from "./UserTurn";
import { sessionUi } from "./session-ui-store";
import { ToolImagesGroup, WorkGroup } from "./WorkGroup";

const AT_END_SLACK_PX = 120;

function renderRow(
    row: FeedRow,
    theme: ReturnType<typeof useTheme>,
    contentWidth: number,
    onExpandHtmlRender: (render: SdkHtmlRender) => void,
): ReactElement {
    switch (row.kind) {
        case "user":
            return <UserTurn row={row} />;
        case "assistant":
            return <AssistantText row={row} />;
        case "work":
            return <WorkGroup row={row} />;
        case "working":
            return (
                <View style={styles.working} accessibilityRole="progressbar">
                    <ActivityIndicator size="small" color={theme.accent} />
                    <AppText style={[styles.workingText, { color: theme.mutedForeground }]}>
                        Working…
                    </AppText>
                </View>
            );
        case "tool-images":
            return <ToolImagesGroup row={row} />;
        case "html-render":
            return <HtmlRenderRow row={row} width={contentWidth} onExpand={onExpandHtmlRender} />;
        case "plan":
            return <PlanCard itemId={row.itemId} approval={row.approval} />;
        case "approval":
            return <ApprovalCard request={row.request} />;
        case "question":
            return <QuestionCard request={row.request} />;
        case "secret":
            return <SecretRequestCard key={secretCardKey(row.request)} request={row.request} />;
        case "secret-row":
            return <SecretRequestRow label={row.label} text={row.text} />;
        case "queued":
            return <QueuedRow row={row} />;
        case "error":
            return (
                <View style={[styles.error, { backgroundColor: theme.destructiveTint }]}>
                    <AppText style={[styles.errorText, { color: theme.destructiveTintForeground }]}>
                        {row.message}
                    </AppText>
                </View>
            );
    }
}

/** The chat: a virtualized list over `buildFeedRows` that follows the end while rows arrive. */
export function ChatFeed(props: {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    /** An open request to scroll to once, e.g. from an alert. */
    focusRequestId: string | null;
    /** Clearance below a floating header (defaults to 0). */
    topInset?: number;
    /** Gates one-shot alert focus until the floating header height is measured (defaults to true). */
    topInsetReady?: boolean;
    registerScroll: (scroll: ((requestId: string, offsetY: number) => void) | null) => void;
}): ReactElement {
    const theme = useTheme();
    const { reduceTransparency } = useGlassState();
    const jumpPalette = resolveGlassFallback(theme, reduceTransparency, "control");
    const topInset = props.topInset ?? 0;
    const topInsetReady = props.topInsetReady ?? true;
    const topInsetRef = useRef(topInset);
    useEffect(() => {
        topInsetRef.current = topInset;
    }, [topInset]);
    const { width: windowWidth } = useWindowDimensions();
    const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
    const contentWidth = Math.max(
        0,
        (layoutWidth ?? windowWidth) - HTML_RENDER_ROW_HORIZONTAL_PADDING * 2,
    );
    const sessionMedia = useSessionMedia();
    const readOnly = useContext(SessionActionsContext)?.readOnly ?? false;
    const htmlRenderSupported = sessionMedia?.htmlRenderSupported ?? false;
    const hideWorkDetails = useMobileStore((s) => s.settings?.chat?.hideWorkDetails ?? false);
    const { sessionKey, sessionId, transport } = props;
    const state = useSdkSessionStore((s) => s.sessions[sessionKey]);
    const working = isSessionRunning(state?.snapshotMeta);
    const listRef = useRef<LegendListRef | null>(null);
    const [atEnd, setAtEnd] = useState(true);
    const [historyFailed, setHistoryFailed] = useState(false);
    const handleExpandHtmlRender = useCallback(
        (render: SdkHtmlRender) =>
            fullscreenHtmlRender.open({ sessionKey, sessionId, transport, render }),
        [sessionKey, sessionId, transport],
    );
    const focusedRef = useRef<string | null>(null);

    const rows = useMemo(
        () =>
            state
                ? buildFeedRows(state, working, {
                      htmlRenderSupported,
                      hideWorkDetails,
                      readOnly,
                  })
                : [],
        [state, working, htmlRenderSupported, hideWorkDetails, readOnly],
    );
    const rowsRef = useRef(rows);
    useEffect(() => {
        rowsRef.current = rows;
    }, [rows]);

    const { registerScroll } = props;
    useEffect(() => {
        registerScroll((requestId, offsetY) => {
            const index = rowIndexForRequest(rowsRef.current, requestId);
            if (index >= 0) {
                const inset = topInsetRef.current;
                void listRef.current?.scrollToIndex({
                    index,
                    animated: true,
                    viewPosition: 0,
                    viewOffset: inset > 0 ? inset + 8 - offsetY : -offsetY,
                });
            }
        });
        return () => registerScroll(null);
    }, [registerScroll]);

    const pending = state?.pendingRequests;
    const openSecrets = state?.openSecretRequests;
    useEffect(() => {
        if (!topInsetReady) return;
        const target = requestToFocus(props.focusRequestId, [
            ...(pending ?? []).map((request) => request.requestId),
            ...(openSecrets ?? []).map((request) => request.id),
        ]);
        if (target === null || focusedRef.current === target) return;
        const index = rowIndexForRequest(rows, target);
        if (index < 0) return;
        focusedRef.current = target;
        void listRef.current?.scrollToIndex({
            index,
            animated: true,
            viewPosition: 0,
            viewOffset: topInset > 0 ? topInset + 8 : 0,
        });
    }, [props.focusRequestId, pending, openSecrets, rows, topInset, topInsetReady]);

    // Drop the answers typed into requests that are no longer pending.
    useEffect(() => {
        if (pending) {
            sessionUi.prune(
                sessionKey,
                pending.map((request) => request.requestId),
            );
        }
    }, [sessionKey, pending]);
    useEffect(() => {
        if (openSecrets) sessionUi.pruneSecrets(sessionKey, openSecrets.map(secretCardKey));
    }, [sessionKey, openSecrets]);

    const loadOlder = useCallback(() => {
        const current = useSdkSessionStore.getState().sessions[sessionKey];
        if (!current?.hasMoreHistory || current.loadingHistory) return;
        setHistoryFailed(false);
        void useSdkSessionStore
            .getState()
            .loadOlderHistory(sessionKey, transport, sessionId)
            .catch(() => setHistoryFailed(true));
    }, [sessionKey, transport, sessionId]);

    const jumpToLatest = () => {
        void listRef.current?.scrollToEnd({ animated: true });
    };

    return (
        <View
            // Never smaller than the header over it: the dock below must not grow under that.
            style={[styles.fill, { minHeight: topInset + BOTTOM_DOCK_OVERLAP }]}
            onLayout={(event) => {
                const nextWidth = event.nativeEvent.layout.width;
                if (nextWidth > 0 && nextWidth !== layoutWidth) setLayoutWidth(nextWidth);
            }}>
            <LegendList
                ref={listRef}
                data={rows}
                extraData={contentWidth}
                keyExtractor={(row) => row.id}
                getItemType={(row) => row.kind}
                getFixedItemSize={(row) =>
                    row.kind === "html-render"
                        ? htmlRenderRowHeight(htmlRenderFrameHeight(row.render, contentWidth))
                        : undefined
                }
                renderItem={({ item }) =>
                    renderRow(item, theme, contentWidth, handleExpandHtmlRender)
                }
                estimatedItemSize={90}
                initialScrollAtEnd
                maintainScrollAtEnd
                maintainScrollAtEndThreshold={0.2}
                maintainVisibleContentPosition
                onStartReached={loadOlder}
                onStartReachedThreshold={0.5}
                onScroll={(event) => {
                    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
                    const distance =
                        contentSize.height - contentOffset.y - layoutMeasurement.height;
                    setAtEnd(distance <= AT_END_SLACK_PX);
                }}
                scrollEventThrottle={64}
                keyboardDismissMode="interactive"
                keyboardShouldPersistTaps="handled"
                ListHeaderComponent={
                    state?.loadingHistory ? (
                        <ActivityIndicator style={styles.loading} color={theme.mutedForeground} />
                    ) : historyFailed && state?.hasMoreHistory ? (
                        <View style={styles.historyFailed}>
                            <AppText style={[styles.errorText, { color: theme.mutedForeground }]}>
                                Couldn't load older messages.
                            </AppText>
                            <TextButton label="Try again" onPress={loadOlder} />
                        </View>
                    ) : null
                }
                contentContainerStyle={[
                    styles.content,
                    topInset > 0 && { paddingTop: topInset + 8 },
                ]}
                scrollIndicatorInsets={{ top: topInset, bottom: BOTTOM_DOCK_OVERLAP }}
            />
            {atEnd ? null : (
                <View pointerEvents="box-none" style={styles.jumpWrap}>
                    <GlassSurface style={styles.jumpGlass}>
                        <Pressable
                            accessibilityRole="button"
                            onPress={jumpToLatest}
                            style={({ pressed }) => [styles.jump, pressed && styles.jumpPressed]}>
                            <AppText
                                weight="semibold"
                                style={[styles.jumpLabel, { color: jumpPalette.foregroundColor }]}>
                                Jump to latest
                            </AppText>
                        </Pressable>
                    </GlassSurface>
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    content: { paddingTop: 8, paddingBottom: BOTTOM_SKIRT_HEIGHT + 12 },
    loading: { padding: 12 },
    historyFailed: { alignItems: "center", padding: 12, gap: 4 },
    error: { marginHorizontal: 16, marginVertical: 6, padding: 14, borderRadius: RADIUS.md },
    errorText: { fontSize: TYPE.second, lineHeight: 21 },
    working: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginHorizontal: 16,
        marginVertical: 8,
    },
    workingText: { fontSize: TYPE.caption },
    jumpWrap: {
        position: "absolute",
        left: 0,
        right: 0,
        bottom: BOTTOM_SKIRT_HEIGHT + 10,
        alignItems: "center",
    },
    jumpGlass: {
        borderRadius: RADIUS.pill,
    },
    jump: {
        minHeight: 36,
        paddingHorizontal: 16,
        borderRadius: RADIUS.pill,
        justifyContent: "center",
        alignItems: "center",
    },
    jumpPressed: {
        opacity: 0.65,
    },
    jumpLabel: { fontSize: TYPE.caption },
});
