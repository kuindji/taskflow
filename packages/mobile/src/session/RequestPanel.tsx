import {
    initialPanelState,
    panelEntryId,
    panelFormKey,
    panelRequestHeading,
    panelRequestId,
    REQUEST_ICON_PATHS,
    secretCardKey,
    useSdkSessionStore,
    withOpenRequest,
    withoutPanelEntry,
    withPanelRequests,
    type PanelRequest,
} from "@taskflow/session-ui/core";
import {
    useCallback,
    useEffect,
    useEffectEvent,
    useMemo,
    useRef,
    useState,
    type ReactElement,
} from "react";
import { Animated, Keyboard, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { parse, SvgAst } from "react-native-svg";
import { useShallow } from "zustand/react/shallow";

import { buildPanelRequests } from "../lib/feed-rows";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { Reveal, useRevealProgress } from "../ui/Reveal";
import { TYPE } from "../ui/type";
import { ApprovalForm } from "./ApprovalForm";
import { QuestionForm } from "./QuestionForm";
import {
    REQUEST_SIDE,
    RequestFormContext,
    useRequestColors,
    type RequestFormHost,
} from "./RequestForm";
import { SecretRequestForm } from "./SecretRequestForm";
import { useRequestSubmit } from "./SessionContexts";
import { sessionUi, useSessionUi } from "./session-ui-store";

const HEADER_HEIGHT = 46;
/** How far the panel reaches under the composer's capsule. */
const TUCK = 28;
const NO_REQUESTS: PanelRequest[] = [];

/** What the agent of a live chat waits for, oldest first. Keeps its identity while that is the same. */
export function usePanelRequests(sessionKey: string): PanelRequest[] {
    return useSdkSessionStore(
        useShallow((store) => {
            const state = store.sessions[sessionKey];
            return state ? buildPanelRequests(state) : NO_REQUESTS;
        }),
    );
}

/**
 * What the agent waits for, coming out from behind the composer's capsule: one request open, the
 * others as a line each. Mounted without requests too, so that it can tell which ones arrive.
 */
export function RequestPanel({
    sessionKey,
    requests,
    covered,
    room,
    focusRequestId,
}: {
    sessionKey: string;
    requests: PanelRequest[];
    /** The composer's own menu is in its place. */
    covered: boolean;
    room: number;
    /** A request to open once, e.g. from an alert. */
    focusRequestId: string | null;
}): ReactElement | null {
    const theme = useTheme();
    const colors = useRequestColors();
    const [state, setState] = useState(() => initialPanelState(requests));
    if (state.requests !== requests) setState(withPanelRequests(state, requests));
    const { entries, openId } = state;

    const [focusedId, setFocusedId] = useState<string | null>(null);
    if (
        focusRequestId !== null &&
        focusRequestId !== focusedId &&
        requests.some((request) => panelRequestId(request) === focusRequestId)
    ) {
        setFocusedId(focusRequestId);
        setState((current) => withOpenRequest(current, focusRequestId));
    }

    const [behind, setBehind] = useState(false);
    if (!covered && behind) setBehind(false);

    // Drop the answers typed into requests that are no longer pending, once they are out of sight.
    const pending = useSdkSessionStore((store) => store.sessions[sessionKey]?.pendingRequests);
    useEffect(() => {
        if (!pending) return;
        sessionUi.prune(sessionKey, [
            ...pending.map((request) => request.requestId),
            ...entries.map(panelEntryId),
        ]);
    }, [sessionKey, pending, entries]);

    /** The request whose field has the keyboard. */
    const typingRef = useRef<string | null>(null);
    useEffect(() => {
        // Another request opened: what is typed must not go to the one that is out of sight.
        if (typingRef.current !== null && typingRef.current !== openId) Keyboard.dismiss();
    }, [openId]);
    useEffect(() => {
        const isThere = requests.some((request) => panelRequestId(request) === typingRef.current);
        if (!isThere) typingRef.current = null;
    }, [requests]);

    const toggle = (id: string) =>
        setState((current) => ({ ...current, openId: current.openId === id ? null : id }));
    /** Opens a request whose answer failed, unless the owner is typing in another one. */
    const showFailed = (id: string) => {
        if (typingRef.current !== null && typingRef.current !== id) return;
        setState((current) => withOpenRequest(current, id));
    };
    const setTyping = useCallback((id: string, typing: boolean) => {
        if (typing) typingRef.current = id;
        else if (typingRef.current === id) typingRef.current = null;
    }, []);

    if (entries.length === 0) return null;
    const formRoom = room - entries.length * HEADER_HEIGHT;
    return (
        <View style={styles.wrap}>
            <Reveal open={!covered} onClosed={() => setBehind(true)}>
                <View
                    style={[
                        styles.panel,
                        { backgroundColor: theme.requestPanel, borderColor: colors.line },
                    ]}>
                    <ScrollView
                        alwaysBounceVertical={false}
                        keyboardShouldPersistTaps="handled"
                        style={[styles.scroll, { maxHeight: room }]}>
                        {entries.map((entry, index) => {
                            const id = panelEntryId(entry);
                            return (
                                <Reveal
                                    key={id}
                                    open={entry.leaving === null}
                                    appear={entry.arrived}
                                    onClosed={() =>
                                        setState((current) => withoutPanelEntry(current, id))
                                    }>
                                    {index > 0 ? (
                                        <View
                                            style={[
                                                styles.divider,
                                                { backgroundColor: colors.line },
                                            ]}
                                        />
                                    ) : null}
                                    <PanelRow
                                        sessionKey={sessionKey}
                                        request={entry.request}
                                        open={entry.leaving ? entry.leaving.open : openId === id}
                                        room={formRoom}
                                        onToggle={() => toggle(id)}
                                        onFailed={() => showFailed(id)}
                                        onTyping={setTyping}
                                    />
                                </Reveal>
                            );
                        })}
                    </ScrollView>
                </View>
            </Reveal>
            {behind ? null : (
                <View
                    style={[
                        styles.tuck,
                        { backgroundColor: theme.requestPanel, borderColor: colors.line },
                    ]}
                />
            )}
        </View>
    );
}

function PanelRow({
    sessionKey,
    request,
    open,
    room,
    onToggle,
    onFailed,
    onTyping,
}: {
    sessionKey: string;
    request: PanelRequest;
    open: boolean;
    room: number;
    onToggle: () => void;
    onFailed: () => void;
    onTyping: (id: string, typing: boolean) => void;
}): ReactElement {
    const colors = useRequestColors();
    const theme = useTheme();
    const id = panelRequestId(request);
    const { submit } = useRequestSubmit();
    const secretError = useSessionUi(sessionKey, (ui) =>
        request.kind === "secret_request" ? ui.secrets[secretCardKey(request)]?.error : null,
    );
    const error = secretError ?? submit.errors[id] ?? null;
    const reportFailure = useEffectEvent(onFailed);
    useEffect(() => {
        if (error !== null) reportFailure();
    }, [error]);

    const progress = useRevealProgress(open);
    const turn = useMemo(
        () => progress.interpolate({ inputRange: [0, 1], outputRange: ["180deg", "0deg"] }),
        [progress],
    );
    const fade = useMemo(
        () => progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
        [progress],
    );
    const host = useMemo<RequestFormHost>(
        () => ({ room, onTyping: (typing) => onTyping(id, typing) }),
        [room, id, onTyping],
    );
    const { title, summary } = panelRequestHeading(request);
    return (
        <>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={open ? title : `${title}, ${error ?? summary}`}
                accessibilityState={{ expanded: open }}
                onPress={onToggle}
                style={({ pressed }) => [
                    styles.header,
                    pressed && { backgroundColor: colors.pressed },
                ]}>
                <RequestIcon kind={request.kind} />
                <AppText
                    weight="semibold"
                    // An open request has no other place for a long title.
                    numberOfLines={open ? 4 : 1}
                    style={[styles.title, { color: colors.text }]}>
                    {title}
                </AppText>
                <Animated.View style={[styles.summary, { opacity: fade }]}>
                    <AppText
                        numberOfLines={1}
                        style={[
                            styles.summaryText,
                            { color: error ? theme.destructive : colors.muted },
                        ]}>
                        {error ?? summary}
                    </AppText>
                </Animated.View>
                <Animated.View style={{ transform: [{ rotate: turn }] }}>
                    <PenIcon name="chevron" turn="down" color={colors.muted} size={13} />
                </Animated.View>
            </Pressable>
            <Reveal open={open}>
                <RequestFormContext.Provider value={host}>
                    <PanelForm key={panelFormKey(request)} request={request} />
                </RequestFormContext.Provider>
            </Reveal>
        </>
    );
}

function PanelForm({ request }: { request: PanelRequest }): ReactElement {
    switch (request.kind) {
        case "approval":
            return <ApprovalForm request={request} />;
        case "user_input":
            return <QuestionForm request={request} />;
        case "secret_request":
            return <SecretRequestForm request={request} />;
    }
}

const ICON_SIZE = 17;

function RequestIcon({ kind }: { kind: PanelRequest["kind"] }): ReactElement {
    const { accent } = useTheme();
    const ast = useMemo(
        () =>
            parse(
                `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="${REQUEST_ICON_PATHS[kind]}"/></svg>`,
            ),
        [kind],
    );
    return (
        <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
            <SvgAst ast={ast} override={{ color: accent, width: ICON_SIZE, height: ICON_SIZE }} />
        </View>
    );
}

const styles = StyleSheet.create({
    // In from the capsule's round ends, so that it meets a straight edge.
    wrap: { marginHorizontal: 12 },
    panel: {
        overflow: "hidden",
        borderWidth: 1,
        borderBottomWidth: 0,
        borderTopLeftRadius: 18,
        borderTopRightRadius: 18,
    },
    tuck: {
        position: "absolute",
        top: "100%",
        left: 0,
        right: 0,
        height: TUCK,
        borderLeftWidth: 1,
        borderRightWidth: 1,
    },
    scroll: { flexGrow: 0 },
    divider: { height: 1 },
    header: {
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        minHeight: HEADER_HEIGHT,
        paddingHorizontal: REQUEST_SIDE,
        paddingVertical: 8,
    },
    title: { flexShrink: 1, fontSize: TYPE.second, lineHeight: 20 },
    summary: { flex: 1, minWidth: 0 },
    summaryText: { fontSize: TYPE.second, lineHeight: 20 },
});
