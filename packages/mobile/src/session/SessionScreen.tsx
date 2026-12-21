import { useMobileStore } from "@taskflow/mobile-core";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { MSG, supportsSdkMode, type SdkAgentType } from "@taskflow/shared";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { useSocketStatus } from "../connection/useSocketStatus";
import { findSessionContext } from "../lib/session-lookup";
import { resolveSessionView, sessionErrorText, shouldReloadTranscript } from "../lib/session-view";
import { isChatCurrent } from "../lib/session-visit";
import type { PillModel } from "../lib/sidebar-model";
import { sessionHold } from "../lib/subscription-plan";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Button } from "../ui/Button";
import { BottomGradientSkirt } from "../ui/Chrome";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { ChatFeed } from "./ChatFeed";
import { CliSessionCard } from "./CliSessionCard";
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

function Banner(props: {
    text: string;
    tone: "error" | "info";
    onDismiss?: () => void;
    onRetry?: () => void;
}): ReactElement {
    const theme = useTheme();
    const textColor = props.tone === "error" ? theme.destructiveTintForeground : theme.foreground;
    return (
        <View
            accessibilityRole="alert"
            style={[
                styles.banner,
                {
                    backgroundColor:
                        props.tone === "error" ? theme.destructiveTint : theme.infoTint,
                },
            ]}>
            <AppText style={[styles.bannerText, { color: textColor }]}>{props.text}</AppText>
            {props.onRetry ? (
                <Button size="sm" variant="subtle" label="Try again" onPress={props.onRetry} />
            ) : null}
            {props.onDismiss ? (
                <Button size="sm" label="Dismiss" variant="ghost" onPress={props.onDismiss} />
            ) : null}
        </View>
    );
}

/** The live chat or read-only transcript of one SDK session, with its banners and composer. */
function SessionConversation(props: {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    projectId?: string;
    account?: string;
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
    const { actions, submit, actionError, dismissActionError, registerScroll } =
        useSessionController(sessionKey, sessionId, transport, readOnly);
    const sdk = useSdkSessionStore((s) => s.sessions[sessionKey]);
    const error = sessionErrorText(sdk);
    const requestSubmit = useMemo(
        () => ({ submit, pending: sdk?.pendingRequests ?? [] }),
        [submit, sdk?.pendingRequests],
    );

    return (
        <MediaProvider sessionId={sessionId} transport={transport}>
            <SessionActionsContext.Provider value={actions}>
                <RequestSubmitContext.Provider value={requestSubmit}>
                    <KeyboardAvoider>
                        <ChatFeed
                            sessionKey={sessionKey}
                            sessionId={sessionId}
                            transport={transport}
                            focusRequestId={props.focusRequestId}
                            topInset={props.topInset}
                            topInsetReady={props.topInsetReady}
                            registerScroll={registerScroll}
                        />
                        <View
                            style={[styles.bottomDock, { backgroundColor: theme.background }]}>
                            <BottomGradientSkirt />
                            {error ? (
                                <Banner
                                    tone="error"
                                    text={error}
                                    onRetry={
                                        sdk?.connectionState === "error"
                                            ? props.onRetry
                                            : undefined
                                    }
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
                                    projectId={props.projectId}
                                    account={props.account}
                                />
                            )}
                        </View>
                    </KeyboardAvoider>
                </RequestSubmitContext.Provider>
            </SessionActionsContext.Provider>
        </MediaProvider>
    );
}

/**
 * Routes one session to its view: chat, interrupted transcript, starting, CLI card or gone. Used by
 * the stack route and by the iPad pane; the subscription is shared through the app's hold registry.
 */
export function SessionScreen(props: {
    sessionId: string;
    focusRequestId?: string | null;
    /** The iPhone route pops back when the session ends; the iPad pane omits it. */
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
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const status = useMobileStore((s) => s.sessionStatuses[sessionId] ?? "idle");
    const refreshTasks = useMobileStore((s) => s.refreshTasks);
    const sessionKey = backendId ? makeSdkSessionKey(backendId, sessionId) : null;
    const sdk = useSdkSessionStore((s) => (sessionKey ? s.sessions[sessionKey] : undefined));

    const context = useMemo(
        () => findSessionContext(projects, tasks, sessionId),
        [projects, tasks, sessionId],
    );
    const ref = context?.ref;
    const sessionAccount =
        ref?.agentOptions?.type === "claude" || ref?.agentOptions?.type === "codex"
            ? ref.agentOptions.account
            : undefined;
    const view = resolveSessionView(ref, status, sdk);
    const synced = useSessionUi(sessionKey ?? "", (ui) => ui.synced);
    const holdKind = sessionHold(view).kind;
    const agentType: SdkAgentType | undefined =
        ref && supportsSdkMode(ref.type) ? ref.type : undefined;
    const machineLabel = "machine" in state ? state.machine.label : "this machine";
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
            connectionState: sdk?.connectionState,
            synced,
        }),
        sessionKey,
    });

    const transcriptFailed = shouldReloadTranscript(view, sdk);
    useEffect(() => {
        if (!transcriptFailed || !transport?.onReconnect) return undefined;
        return transport.onReconnect(reloadTranscript);
    }, [transcriptFailed, transport, reloadTranscript]);

    const resume = async () => {
        if (!transport || resuming) return;
        setResuming(true);
        setResumeError(null);
        try {
            await transport.sendRequest(MSG.SESSION_RESUME, { sessionId });
            await refreshTasks(transport);
        } catch (error) {
            setResumeError(errorMessage(error));
        } finally {
            setResuming(false);
        }
    };

    const close = () => {
        if (!transport) return;
        Alert.alert(
            `Close ${ref?.label ?? "this session"}?`,
            "The transcript is removed from this machine.",
            [
                { text: "Cancel", style: "cancel" },
                {
                    text: "Close session",
                    style: "destructive",
                    onPress: () => {
                        setResumeError(null);
                        transport
                            .sendRequest(MSG.SESSION_CLOSE, { sessionId })
                            .then(() => refreshTasks(transport))
                            .catch((error: unknown) => setResumeError(errorMessage(error)));
                    },
                },
            ],
        );
    };

    if (!initialLoaded || !transport || !sessionKey || (view === "gone" && !seen && !graceOver)) {
        return <StartingView text="Loading…" topInset={topInset} />;
    }

    let body: ReactElement;
    switch (view) {
        case "gone":
            body = <SessionGone onGone={props.onGone} topInset={topInset} />;
            break;
        case "cli": {
            const pill: PillModel = {
                sessionId,
                type: ref?.type ?? "shell",
                label: ref?.label ?? "",
                mode: "cli",
                state: ref?.state ?? "live",
                status,
                pending: 0,
                pendingKind: null,
            };
            body = (
                <CliSessionCard
                    pill={pill}
                    machineLabel={machineLabel}
                    workspaceTitle={context?.workspaceTitle ?? ""}
                    topInset={topInset}
                />
            );
            break;
        }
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
                                label={ref?.label ?? "This session"}
                                resumeAvailable={Boolean(ref?.nativeSessionId)}
                                resuming={resuming}
                                error={resumeError}
                                onResume={() => void resume()}
                                onClose={close}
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
                    projectId={context?.projectId}
                    account={sessionAccount}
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
    bottomDock: { position: "relative", zIndex: 2 },
    banner: {
        marginHorizontal: 12,
        marginBottom: 8,
        padding: 12,
        borderRadius: RADIUS.md,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
    },
    bannerText: { flex: 1, fontSize: TYPE.caption, lineHeight: 18 },
});
