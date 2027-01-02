import { closedChatOwner, useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import {
    MSG,
    supportsSdkMode,
    type SdkAgentType,
    type SdkPendingRequest,
    type SessionResumePayload,
} from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { useSocketStatus } from "../connection/useSocketStatus";
import { useSessionContext } from "../lib/use-session-context";
import { useIsRestoring } from "../chats/restore-chat";
import { resolveSessionView, sessionErrorText } from "../lib/session-view";
import { isChatCurrent } from "../lib/session-visit";
import { sessionHold } from "../lib/subscription-plan";
import { ChatBackground } from "../native/chat-background";
import { SavedTerminal } from "../terminal/SavedTerminal";
import { TerminalScreen } from "../terminal/TerminalScreen";
import { useTheme } from "../theme/useTheme";
import { BottomDock } from "../ui/Chrome";
import { Banner } from "./Banner";
import { ChatFeed } from "./ChatFeed";
import { confirmAndCloseSession } from "./close-session";
import { Composer } from "./Composer";
import { KeyboardAvoider } from "./KeyboardAvoider";
import { MediaProvider } from "./media/MediaProvider";
import { sessionHolds } from "./hold";
import { RequestSubmitContext, SessionActionsContext } from "./SessionContexts";
import { SessionGone } from "./SessionGone";
import { sessionUi, useSessionUi } from "./session-ui-store";
import { StartingView } from "./StartingView";
import { TranscriptBar, TranscriptLoadFailed } from "./TranscriptView";
import { useSessionController } from "./useSessionController";
import { useChatLeft } from "./use-chat-left";
import { useKeptTerminal } from "./use-kept-terminal";
import { useSessionVisit } from "./use-session-visit";

const NEW_SESSION_GRACE_MS = 3000;

const latestSubscribe = new Map<string, number>();

/** Subscribes and flags the session as syncing until the first snapshot has landed. */
function subscribeLive(
    backendId: string,
    sessionId: string,
    transport: SdkTransport,
    agentType: SdkAgentType | undefined,
): void {
    const key = makeSdkSessionKey(backendId, sessionId);
    const token = (latestSubscribe.get(key) ?? 0) + 1;
    latestSubscribe.set(key, token);
    sessionUi.setSynced(key, false);
    // The hold resubscribes on reconnect itself (through here, so the sync flag stays honest):
    // the store must not resync on its own as well, or the backend is asked twice.
    void useSdkSessionStore
        .getState()
        .subscribe(backendId, sessionId, transport, { agentType, resyncOnReconnect: false })
        .finally(() => {
            // A newer subscribe replaced this one: only the latest may mark the session synced.
            if (latestSubscribe.get(key) === token) sessionUi.setSynced(key, true);
        });
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

const EMPTY_PENDING_REQUESTS: SdkPendingRequest[] = [];

/** The live chat or read-only transcript of one SDK session, with its banners and composer. */
function SessionConversation(props: {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    readOnly: boolean;
    focusRequestId: string | null;
    reconnecting: boolean;
    topInset: number;
    topInsetReady: boolean;
    /** Subscribes again after the first subscription failed. */
    onRetry?: () => void;
    footer?: ReactElement;
}): ReactElement {
    const theme = useTheme();
    const { sessionKey, sessionId, transport, readOnly } = props;
    const { actions, submit, actionError, dismissActionError } = useSessionController(
        sessionKey,
        sessionId,
        transport,
        readOnly,
    );
    const error = useSdkSessionStore((s) => sessionErrorText(s.sessions[sessionKey]));
    const connectionError = useSdkSessionStore(
        (s) => s.sessions[sessionKey]?.connectionState === "error",
    );
    const pendingRequests = useSdkSessionStore(
        (s) => s.sessions[sessionKey]?.pendingRequests ?? EMPTY_PENDING_REQUESTS,
    );
    const requestSubmit = useMemo(
        () => ({ submit, pending: pendingRequests }),
        [submit, pendingRequests],
    );

    return (
        <MediaProvider sessionId={sessionId} transport={transport}>
            <SessionActionsContext.Provider value={actions}>
                <RequestSubmitContext.Provider value={requestSubmit}>
                    <ChatBackground
                        canvasColor={theme.background}
                        tileColor={theme.accent}
                        tileOpacity={theme.chatTileOpacity}
                        style={styles.fill}>
                        <KeyboardAvoider>
                            <ChatFeed
                                sessionKey={sessionKey}
                                sessionId={sessionId}
                                transport={transport}
                                focusRequestId={props.focusRequestId}
                                topInset={props.topInset}
                                topInsetReady={props.topInsetReady}
                            />
                            <BottomDock style={styles.bottomDock}>
                                {error ? (
                                    <Banner
                                        tone="error"
                                        text={error}
                                        onRetry={connectionError ? props.onRetry : undefined}
                                    />
                                ) : null}
                                {actionError ? (
                                    <Banner
                                        tone="error"
                                        text={actionError}
                                        onDismiss={dismissActionError}
                                    />
                                ) : null}
                                {props.reconnecting ? (
                                    <Banner tone="info" text="Reconnecting…" />
                                ) : null}
                                {readOnly ? (
                                    props.footer
                                ) : (
                                    <Composer
                                        sessionKey={sessionKey}
                                        sessionId={sessionId}
                                        transport={transport}
                                        focusRequestId={props.focusRequestId}
                                        topInset={props.topInset}
                                    />
                                )}
                            </BottomDock>
                        </KeyboardAvoider>
                    </ChatBackground>
                </RequestSubmitContext.Provider>
            </SessionActionsContext.Provider>
        </MediaProvider>
    );
}

/**
 * Routes one session to its view: chat, interrupted transcript, terminal, its saved output, starting
 * or gone. Used by the stack route and by the iPad pane; the subscription is shared through the
 * app's hold registry.
 */
export function SessionScreen(props: {
    sessionId: string;
    focusRequestId?: string | null;
    /** Nothing is left to show: the iPhone route pops back, the iPad pane shows another tab. */
    onGone?: () => void;
    /** A sheet covers the session, so the owner can't see it (no visits are sent). */
    obscured?: boolean;
    /** Measured top clearance below a floating header (iPad workspace header or floating NavBar). */
    topInset?: number;
    /** Gates one-shot request focus until the floating header height is measured. */
    topInsetReady?: boolean;
}): ReactElement {
    const theme = useTheme();
    const { sessionId } = props;
    const topInset = props.topInset ?? 0;
    const topInsetReady = props.topInsetReady ?? true;
    const { backendId, transport, state } = useConnection();
    const initialLoaded = useMobileStore((s) => s.initialLoaded);
    const status = useMobileStore((s) => s.sessionStatuses[sessionId] ?? "idle");
    const refreshTasks = useMobileStore((s) => s.refreshTasks);
    const sessionKey = backendId ? makeSdkSessionKey(backendId, sessionId) : null;
    const sdkConnectionState = useSdkSessionStore((s) =>
        sessionKey ? s.sessions[sessionKey]?.connectionState : undefined,
    );
    const context = useSessionContext(sessionId);
    const ref = context?.ref;
    const resolvedView = useSdkSessionStore((s) =>
        resolveSessionView(ref, status, sessionKey ? s.sessions[sessionKey] : undefined),
    );
    const { view, run, onEnded } = useKeptTerminal(resolvedView);
    const synced = useSessionUi(sessionKey ?? "", (ui) => ui.synced);
    // A terminal that is starting has no chat to subscribe to.
    const holdKind = ref?.mode === "sdk" ? sessionHold(view).kind : "none";
    const agentType: SdkAgentType | undefined =
        ref && supportsSdkMode(ref.type) ? ref.type : undefined;
    const socketStatus = useSocketStatus();
    const reconnecting =
        state.kind === "unreachable" ||
        state.kind === "connecting" ||
        socketStatus === "reconnecting" ||
        socketStatus === "connecting";

    // A session just created can reach the task list a moment after its launch reply.
    const [graceOver, setGraceOver] = useState(false);
    const [seen, setSeen] = useState(false);
    useEffect(() => {
        if (ref) setSeen(true);
    }, [ref]);
    useEffect(() => {
        const timer = setTimeout(() => setGraceOver(true), NEW_SESSION_GRACE_MS);
        return () => clearTimeout(timer);
    }, []);

    const [resuming, setResuming] = useState(false);
    // A restored chat is in its task's list before its agent runs.
    const restoring = useIsRestoring(sessionId);
    const [resumeError, setResumeError] = useState<string | null>(null);

    // One hold per session key, shared by every mounted view of it.
    useEffect(() => {
        if (!transport || !backendId || !sessionKey || holdKind === "none") return undefined;
        const store = useSdkSessionStore.getState();
        if (holdKind === "live") {
            // One reconnect handler per hold, however many views show the session. It keeps the
            // stop control disabled until the cached turn is current again.
            let offReconnect: (() => void) | undefined;
            return sessionHolds.acquire(
                sessionKey,
                "live",
                () => {
                    subscribeLive(backendId, sessionId, transport, agentType);
                    offReconnect = transport.onReconnect?.(() =>
                        subscribeLive(backendId, sessionId, transport, agentType),
                    );
                },
                () => {
                    offReconnect?.();
                    store.unsubscribe(sessionKey, transport, sessionId);
                },
            );
        }
        return sessionHolds.acquire(
            sessionKey,
            "transcript",
            () => void store.loadTranscript(backendId, sessionId, transport, { agentType }),
            () => undefined,
        );
    }, [transport, backendId, sessionKey, sessionId, holdKind, agentType]);

    const retrySubscribe = useCallback(() => {
        if (!transport || !backendId) return;
        subscribeLive(backendId, sessionId, transport, agentType);
    }, [transport, backendId, sessionId, agentType]);

    const reloadTranscript = useCallback(() => {
        if (!transport || !backendId) return;
        void useSdkSessionStore
            .getState()
            .loadTranscript(backendId, sessionId, transport, { agentType });
    }, [transport, backendId, sessionId, agentType]);

    useSessionVisit({
        transport,
        sessionId,
        mode: ref?.mode === "sdk" ? "sdk" : "cli",
        state: ref?.state ?? "live",
        obscured: props.obscured ?? false,
        chatReady: isChatCurrent({
            initialLoaded,
            view,
            connectionState: sdkConnectionState,
            synced,
        }),
        sessionKey,
    });

    useChatLeft(ref?.mode === "sdk" ? sessionKey : null);

    const transcriptFailed = view === "transcript" && sdkConnectionState === "error";
    useEffect(() => {
        if (!transcriptFailed || !transport?.onReconnect) return undefined;
        return transport.onReconnect(reloadTranscript);
    }, [transcriptFailed, transport, reloadTranscript]);

    const resume = async (launch?: Omit<SessionResumePayload, "sessionId">) => {
        if (!transport || resuming) return;
        setResuming(true);
        setResumeError(null);
        try {
            await transport.sendRequest(MSG.SESSION_RESUME, { sessionId, ...launch });
            await refreshTasks(transport);
        } catch (error) {
            setResumeError(errorMessage(error));
        } finally {
            setResuming(false);
        }
    };

    const close = (onConfirm?: () => void) => {
        if (!transport || !ref) return;
        setResumeError(null);
        confirmAndCloseSession({
            transport,
            session: ref,
            restorable: context !== null && closedChatOwner(context.owner) !== null,
            refreshTasks,
            onConfirm,
            onClosed: props.onGone,
            onError:
                view === "transcript" || view === "saved-terminal" ? setResumeError : undefined,
        });
    };

    if (!initialLoaded || !transport || !sessionKey || (view === "gone" && !seen && !graceOver)) {
        return <StartingView text="Loading…" topInset={topInset} />;
    }

    let body: ReactElement;
    switch (view) {
        case "gone":
            body = <SessionGone onGone={props.onGone} topInset={topInset} />;
            break;
        case "terminal":
            body = (
                <TerminalScreen
                    key={run}
                    sessionId={sessionId}
                    transport={transport}
                    obscured={props.obscured ?? false}
                    topInset={topInset}
                    topInsetReady={topInsetReady}
                    onEnded={onEnded}
                />
            );
            break;
        case "saved-terminal":
            body = context ? (
                <SavedTerminal
                    session={context.ref}
                    owner={context.owner}
                    transport={transport}
                    topInset={topInset}
                    topInsetReady={topInsetReady}
                    resuming={resuming || restoring}
                    error={resumeError}
                    onResume={(launch) => void resume(launch)}
                    onClose={() => close()}
                />
            ) : (
                <View style={styles.fill} />
            );
            break;
        case "starting":
            body = (
                <StartingView text={`Starting ${ref?.type ?? "session"}…`} topInset={topInset} />
            );
            break;
        case "transcript":
            body = (
                <View style={styles.fill}>
                    {transcriptFailed ? (
                        <View style={topInset > 0 ? { paddingTop: topInset } : undefined}>
                            <TranscriptLoadFailed onRetry={reloadTranscript} />
                        </View>
                    ) : null}
                    <SessionConversation
                        sessionKey={sessionKey}
                        sessionId={sessionId}
                        transport={transport}
                        readOnly
                        focusRequestId={null}
                        reconnecting={reconnecting}
                        topInset={transcriptFailed ? 0 : topInset}
                        topInsetReady={transcriptFailed ? true : topInsetReady}
                        footer={
                            <TranscriptBar
                                sessionKey={sessionKey}
                                label={ref?.label ?? "This session"}
                                resumeAvailable={Boolean(ref?.nativeSessionId)}
                                reason={ref?.restoreError}
                                resuming={resuming || restoring}
                                error={resumeError}
                                onResume={() => void resume()}
                                onClose={() => close()}
                            />
                        }
                    />
                </View>
            );
            break;
        case "chat":
            body = (
                <SessionConversation
                    sessionKey={sessionKey}
                    sessionId={sessionId}
                    transport={transport}
                    readOnly={false}
                    focusRequestId={props.focusRequestId ?? null}
                    reconnecting={reconnecting}
                    topInset={topInset}
                    topInsetReady={topInsetReady}
                    onRetry={retrySubscribe}
                />
            );
            break;
    }

    return (
        <View key={sessionKey} style={[styles.fill, { backgroundColor: theme.background }]}>
            {body}
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    // Shrinks to the room below a floating header, so the composer's `/` menu gives way there.
    // Without a menu, what doesn't fit goes over the top, never under the keyboard.
    bottomDock: { flexShrink: 1, justifyContent: "flex-end" },
});
