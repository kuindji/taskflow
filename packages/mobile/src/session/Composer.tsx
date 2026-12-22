import {
    ensureConfigOptionPresent,
    resolvePermissionFieldValue,
    sessionTurnKey,
    useSdkComposerConfigOptions,
    useSdkSessionStore,
    type AttachmentDraft,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    formatSdkContextUsage,
    isSdkSlashCommandPrompt,
    MEDIA_LIMITS,
    mixColors,
    type SdkPromptFollowUpMode,
} from "@taskflow/shared";
import { launchImageLibraryAsync } from "expo-image-picker";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ComponentRef,
    type ReactElement,
} from "react";
import {
    Dimensions,
    Keyboard,
    Platform,
    Pressable,
    StyleSheet,
    TextInput,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { prepareComposerImage } from "../lib/composer-images";
import {
    attachPhotos,
    canSendComposer,
    composerMode,
    errorMessage,
    sendComposer,
    type ComposerStopState,
} from "../lib/composer-state";
import { composerImageDeps } from "../native/composer-image-deps";
import { localFileHolds } from "../native/local-file-holds-store";
import { StatusDot } from "../sidebar/StatusDot";
import { FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { attachmentDrafts } from "./attachment-drafts-store";
import { ComposerAttachments } from "./media/ComposerAttachments";
import { SessionOptionsSheet, type MobileConfigPatch } from "./SessionOptionsSheet";
import { sessionUi, useSessionUi } from "./session-ui-store";

const MAX_LINES = 6;
const LINE_HEIGHT = 22;
const NO_DRAFTS: AttachmentDraft[] = [];
const noSubscription = () => () => {};
const notPreparing = () => false;

function useKeyboardVisible(): boolean {
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        // The iPad's own hide key can report another "show" whose frame is below the window.
        const show = Keyboard.addListener("keyboardWillShow", (event) =>
            setVisible(event.endCoordinates.screenY < Dimensions.get("window").height),
        );
        const hide = Keyboard.addListener("keyboardWillHide", () => setVisible(false));
        const hidden = Keyboard.addListener("keyboardDidHide", () => setVisible(false));
        return () => {
            show.remove();
            hide.remove();
            hidden.remove();
        };
    }, []);
    return visible;
}

/** Send beside the stop control (Interrupt → Force stop), the draft, and a session-options button. */
export function Composer(props: {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    projectId?: string;
    account?: string;
    onCloseSession?: (onConfirm?: () => void) => void;
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const keyboardVisible = useKeyboardVisible();
    const { sessionKey, sessionId, transport, projectId, account, onCloseSession } = props;
    const { backendId, media } = useConnection();
    const meta = useSdkSessionStore((s) => s.sessions[sessionKey]?.snapshotMeta);
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [optionsError, setOptionsError] = useState<string | null>(null);
    const [inputHeight, setInputHeight] = useState(0);
    const [inputReset, setInputReset] = useState<{ nonce: number; autoFocus: boolean }>({
        nonce: 0,
        autoFocus: false,
    });
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setOptionsOpen(false);
        setOptionsError(null);
        setInputHeight(0);
        setInputReset((prev) => (prev.autoFocus ? { ...prev, autoFocus: false } : prev));
    }
    // The interrupt names no turn, so the stop control waits until the subscription has caught up:
    // a remount while the desktop moved on could otherwise stop a newer turn than the one shown.
    const connectionReady = useSdkSessionStore(
        (s) => s.sessions[sessionKey]?.connectionState === "ready",
    );
    const synced = useSessionUi(sessionKey, (ui) => ui.synced);
    const subscriptionCurrent = connectionReady && synced;
    const draft = useSdkSessionStore((s) => s.draftsBySession[sessionKey] ?? "");
    const setDraft = useSdkSessionStore((s) => s.setDraft);
    const sending = useSessionUi(sessionKey, (ui) => ui.sending);
    const error = useSessionUi(sessionKey, (ui) => ui.composerError);
    const setError = (message: string | null) => sessionUi.setComposerError(sessionKey, message);
    const stop = useSessionUi(sessionKey, (ui) => ui.stop);
    const setStop = (
        change: ComposerStopState | ((current: ComposerStopState) => ComposerStopState),
    ) =>
        sessionUi.updateStop(sessionKey, (current) =>
            typeof change === "function" ? change(current) : change,
        );
    const [now, setNow] = useState(() => Date.now());
    const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
    const inputNonceRef = useRef(0);
    const activeSessionKeyRef = useRef(sessionKey);
    const attaching = useRef(false);

    useEffect(() => {
        activeSessionKeyRef.current = sessionKey;
    }, [sessionKey]);

    const turnKey = sessionTurnKey(meta);
    const contextLabel = formatSdkContextUsage(meta?.usage);
    // Dragging the feed also hides it, but a short chat on an iPad has little to drag.
    const showHideKeyboard = keyboardVisible && Platform.OS === "ios" && Platform.isPad;
    const mode = composerMode(turnKey, stop, now);
    const closed = meta?.state === "closed";

    const attachEnabled =
        meta?.imageInput === true && media?.attachmentsSupported === true && !closed;
    const mediaOrigin = media?.origin ?? null;
    const session = useMemo(
        () =>
            mediaOrigin === null
                ? null
                : attachmentDrafts.forSession(sessionKey, {
                      transport,
                      origin: mediaOrigin,
                      sessionId,
                  }),
        [sessionKey, transport, mediaOrigin, sessionId],
    );
    const drafts = useSyncExternalStore(
        session?.subscribe ?? noSubscription,
        session ? () => session.drafts.list() : () => NO_DRAFTS,
    );
    const preparing = useSyncExternalStore(
        session?.subscribe ?? noSubscription,
        session ? session.preparing : notPreparing,
    );

    // Re-render once a second only while waiting for Force stop to unlock.
    useEffect(() => {
        if (mode !== "interrupting") return undefined;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [mode]);

    const { configOptions, modelsLoading, modelsError, retryModels } = useSdkComposerConfigOptions({
        backendId,
        transport,
        agentType: meta?.agentType,
        currentModel: meta?.config?.model,
        projectId,
        account,
        enabled: optionsOpen && !closed,
    });

    const permissionField = configOptions?.permissionField ?? "permissionMode";
    const currentPermissionValue = resolvePermissionFieldValue(
        meta?.config,
        permissionField,
        configOptions?.permissionModes,
    );
    const modelOptions = ensureConfigOptionPresent(configOptions?.models, meta?.config?.model);
    const effortOptions = ensureConfigOptionPresent(configOptions?.efforts, meta?.config?.effort);
    const permissionOptions = ensureConfigOptionPresent(
        configOptions?.permissionModes,
        currentPermissionValue,
    );
    const hasOptions =
        modelOptions.length > 0 ||
        modelsLoading ||
        modelsError ||
        effortOptions.length > 0 ||
        permissionOptions.length > 0 ||
        onCloseSession !== undefined;

    const canSend = canSendComposer({ text: draft, drafts, preparing, sending, closed });
    const followUpBehavior = useMobileStore(
        (s) => s.settings?.chat?.followUpBehavior ?? DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    );
    const queueHeld = useSdkSessionStore((s) => s.sessions[sessionKey]?.queueHeld ?? false);
    const queuedCount = useSdkSessionStore(
        (s) => s.sessions[sessionKey]?.queuedPrompts?.length ?? 0,
    );
    const pendingRequestCount = useSdkSessionStore(
        (s) => s.sessions[sessionKey]?.pendingRequests.length ?? 0,
    );
    const showResume =
        !closed &&
        !sending &&
        turnKey === null &&
        queueHeld &&
        queuedCount > 0 &&
        draft.trim().length === 0 &&
        drafts.length === 0;

    const resume = async () => {
        if (closed || sessionUi.isSending(sessionKey)) return;
        sessionUi.setSending(sessionKey, true);
        setError(null);
        try {
            await useSdkSessionStore.getState().resumeQueue(transport, sessionId);
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            sessionUi.setSending(sessionKey, false);
        }
    };

    const send = async () => {
        // Live, not the render's value: two presses from one render must not both send.
        if (!canSend || sessionUi.isSending(sessionKey)) return;
        const store = useSdkSessionStore.getState();
        const liveText = store.draftsBySession[sessionKey] ?? "";
        const revision = store.draftRevisionsBySession[sessionKey] ?? 0;
        const liveSession = store.sessions[sessionKey];
        const canSteerNow =
            turnKey !== null &&
            liveSession?.snapshotMeta.activeSteering === true &&
            pendingRequestCount === 0 &&
            !queueHeld &&
            !isSdkSlashCommandPrompt(liveText);
        const mode: SdkPromptFollowUpMode | undefined =
            turnKey !== null
                ? followUpBehavior === "steer" && canSteerNow
                    ? "steer"
                    : "queue"
                : queueHeld && queuedCount > 0
                  ? "queue"
                  : undefined;
        sessionUi.setSending(sessionKey, true);
        setError(null);
        try {
            await sendComposer({
                text: liveText,
                readyIds: () => (session ? session.drafts.readyIds() : []),
                submit: (ids) => (session ? session.drafts.submit(ids) : () => {}),
                sendPrompt: async (text, ids) => {
                    await store.sendPrompt(transport, sessionId, text, ids, {
                        sessionKey,
                        ...(mode ? { mode } : {}),
                    });
                },
                onSent: (ids) => {
                    const currentStore = useSdkSessionStore.getState();
                    const shouldClear =
                        (currentStore.draftRevisionsBySession[sessionKey] ?? 0) === revision;
                    currentStore.clearDraftIfRevision(sessionKey, revision);
                    session?.drafts.clear(ids);
                    if (
                        shouldClear &&
                        liveText.length > 0 &&
                        activeSessionKeyRef.current === sessionKey
                    ) {
                        const wasFocused = inputRef.current?.isFocused() ?? false;
                        const nextNonce = inputNonceRef.current + 1;
                        inputNonceRef.current = nextNonce;
                        inputRef.current?.clear();
                        setInputHeight(0);
                        setInputReset({ nonce: nextNonce, autoFocus: wasFocused });
                    }
                },
            });
        } catch (failure) {
            setError(errorMessage(failure));
        } finally {
            sessionUi.setSending(sessionKey, false);
        }
    };

    /** Picks photos and adds each prepared one as a draft; failures are listed in the error. */
    const attach = async () => {
        if (!session) return;
        const messages = await attachPhotos({
            attaching,
            session,
            launch: () =>
                launchImageLibraryAsync({
                    mediaTypes: ["images"],
                    allowsMultipleSelection: true,
                    selectionLimit: Math.max(1, MEDIA_LIMITS.maxAttachments - drafts.length),
                    base64: false,
                    quality: 1,
                    shouldDownloadFromNetwork: true,
                }),
            prepare: (asset) => prepareComposerImage(asset, composerImageDeps),
            discard: (uri) => localFileHolds().discard(uri),
        });
        if (messages !== null) setError(messages.length > 0 ? messages.join("\n") : null);
    };

    const pressStop = async () => {
        if (turnKey === null) return;
        setError(null);
        if (mode === "interrupt") {
            setNow(Date.now());
            setStop({
                interruptedTurnKey: turnKey,
                interruptedAt: Date.now(),
                forceSentTurnKey: null,
            });
            try {
                await useSdkSessionStore.getState().interrupt(transport, sessionId, false);
            } catch (failure) {
                // Keep the stop state: a timed-out or refused soft interrupt is exactly when
                // Force stop must stay reachable for this turn.
                setError(errorMessage(failure));
            }
        } else if (mode === "force-stop") {
            setStop((s) => ({ ...s, forceSentTurnKey: turnKey }));
            try {
                await useSdkSessionStore.getState().interrupt(transport, sessionId, true);
            } catch (failure) {
                setStop((s) =>
                    s.forceSentTurnKey === turnKey ? { ...s, forceSentTurnKey: null } : s,
                );
                setError(errorMessage(failure));
            }
        }
    };

    const openOptions = () => {
        if (closed) return;
        Keyboard.dismiss();
        setOptionsError(null);
        setOptionsOpen(true);
    };

    const handleSetConfig = useCallback(
        (patch: MobileConfigPatch) => {
            setOptionsError(null);
            useSdkSessionStore
                .getState()
                .setConfig(transport, { sessionId, ...patch })
                .catch((failure: unknown) => setOptionsError(errorMessage(failure)));
        },
        [transport, sessionId],
    );

    const stopLabel =
        mode === "interrupt"
            ? "Stop"
            : mode === "interrupting" || mode === "stopping"
              ? "Stopping…"
              : mode === "force-stop"
                ? "Force stop"
                : null;
    const isStopping = mode === "interrupting" || mode === "stopping";
    const stopForeground = mode === "force-stop" ? theme.destructiveForeground : theme.warning;
    const currentPermissionLabel = currentPermissionValue
        ? (permissionOptions.find((option) => option.value === currentPermissionValue)?.label ??
          currentPermissionValue)
        : undefined;
    // Plan stops the agent from editing, so it stays visible on the closed button.
    const planActive = currentPermissionValue === "plan";
    const planPillFill = mixColors(theme.planAccent, theme.planTint, 0.16);
    const expandedCapsule =
        drafts.length > 0 ||
        (draft.length > 0 && (draft.includes("\n") || inputHeight > LINE_HEIGHT + 18));

    return (
        <View
            style={[
                styles.wrap,
                {
                    backgroundColor: theme.background,
                    paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 8),
                },
            ]}>
            {turnKey !== null || contextLabel || showHideKeyboard ? (
                <View style={styles.statusRow}>
                    {turnKey !== null ? (
                        <View style={styles.whisper} accessibilityLiveRegion="polite">
                            <StatusDot status={isStopping ? "attention" : "working"} size={7} />
                            <AppText
                                weight="medium"
                                style={[styles.whisperText, { color: theme.mutedForeground }]}>
                                {isStopping ? "Stopping…" : "Working…"}
                            </AppText>
                        </View>
                    ) : null}
                    <View style={styles.statusEnd}>
                        {contextLabel ? (
                            <AppText
                                accessibilityLabel={`Context size ${contextLabel}`}
                                style={[styles.contextText, { color: theme.mutedForeground }]}>
                                {contextLabel}
                            </AppText>
                        ) : null}
                        {showHideKeyboard ? (
                            <Pressable
                                accessibilityRole="button"
                                hitSlop={{ top: 14, bottom: 6, left: 12, right: 12 }}
                                onPress={() => Keyboard.dismiss()}
                                style={styles.hideKeyboard}>
                                <AppText
                                    weight="medium"
                                    style={[styles.whisperText, { color: theme.accent }]}>
                                    Hide keyboard
                                </AppText>
                                <PenIcon
                                    name="chevron"
                                    turn="down"
                                    color={theme.accent}
                                    size={12}
                                />
                            </Pressable>
                        ) : null}
                    </View>
                </View>
            ) : null}
            <View
                style={[
                    styles.capsule,
                    {
                        borderRadius: expandedCapsule ? 22 : RADIUS.pill,
                        backgroundColor: planActive ? theme.planTint : theme.card,
                        shadowColor: theme.isLight ? theme.foreground : theme.background,
                        shadowOpacity: theme.isLight ? 0.08 : 0.28,
                    },
                ]}>
                {drafts.length > 0 ? (
                    <View style={styles.attachmentsWrap}>
                        <ComposerAttachments
                            drafts={drafts}
                            locked={sending}
                            onRemove={(id) => session?.drafts.remove(id)}
                            onRetry={(id) => session?.drafts.retry(id)}
                        />
                    </View>
                ) : null}
                <View style={styles.boxRow}>
                    {hasOptions ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={
                                currentPermissionLabel
                                    ? `Session options, permissions: ${currentPermissionLabel}`
                                    : "Session options"
                            }
                            accessibilityState={{ disabled: closed }}
                            disabled={closed}
                            hitSlop={{ left: 11, right: 1 }}
                            onPress={openOptions}
                            style={[
                                styles.options,
                                !planActive && styles.optionsIconOnly,
                                closed && styles.dim,
                            ]}>
                            <View
                                style={[
                                    styles.optionsInner,
                                    planActive && {
                                        backgroundColor: planPillFill,
                                        borderRadius: RADIUS.pill,
                                        paddingHorizontal: 10,
                                    },
                                ]}>
                                <PenIcon
                                    name="settings"
                                    color={planActive ? theme.planAccent : theme.mutedForeground}
                                    size={18}
                                />
                                {planActive && currentPermissionLabel ? (
                                    <AppText
                                        weight="semibold"
                                        style={[styles.optionsLabel, { color: theme.planAccent }]}>
                                        {currentPermissionLabel}
                                    </AppText>
                                ) : null}
                            </View>
                        </Pressable>
                    ) : null}
                    {attachEnabled ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Attach photos"
                            hitSlop={{ left: 1, right: 4 }}
                            onPress={() => void attach()}
                            style={styles.attach}>
                            <PenIcon name="photo-add" color={theme.mutedForeground} size={18} />
                        </Pressable>
                    ) : null}
                    <TextInput
                        key={`${sessionKey}:${inputReset.nonce}`}
                        ref={inputRef}
                        accessibilityLabel="Message"
                        autoFocus={inputReset.autoFocus}
                        multiline
                        editable={!closed}
                        value={draft}
                        onChangeText={(text) => {
                            if (inputNonceRef.current !== inputReset.nonce) return;
                            setDraft(sessionKey, text);
                        }}
                        onContentSizeChange={(event) => {
                            const next = Math.round(event.nativeEvent.contentSize.height);
                            if (next !== inputHeight) setInputHeight(next);
                        }}
                        placeholder={
                            closed
                                ? "Session closed"
                                : turnKey
                                  ? "Queue a message"
                                  : "Message the agent…"
                        }
                        placeholderTextColor={theme.mutedForeground}
                        style={[
                            styles.input,
                            { color: theme.foreground, fontFamily: FONT_SANS.regular },
                        ]}
                    />
                    {stopLabel ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={stopLabel}
                            disabled={isStopping || !subscriptionCurrent}
                            hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }}
                            onPress={() => void pressStop()}
                            style={[
                                styles.stop,
                                {
                                    backgroundColor:
                                        mode === "force-stop"
                                            ? theme.destructive
                                            : theme.warningTint,
                                },
                                (isStopping || !subscriptionCurrent) && styles.dim,
                            ]}>
                            <PenIcon name="stop" color={stopForeground} size={13} />
                            <AppText
                                weight="semibold"
                                style={[styles.stopLabel, { color: stopForeground }]}>
                                {stopLabel}
                            </AppText>
                        </Pressable>
                    ) : null}
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={showResume ? "Resume queue" : "Send"}
                        accessibilityState={{ disabled: showResume ? false : !canSend }}
                        disabled={showResume ? false : !canSend}
                        onPress={() => void (showResume ? resume() : send())}
                        style={[styles.sendHit, !showResume && !canSend && styles.dim]}>
                        <View style={[styles.send, { backgroundColor: theme.accent }]}>
                            <PenIcon
                                name={showResume ? "restart" : "arrow"}
                                turn={showResume ? undefined : "up"}
                                color={theme.accentForeground}
                                size={17}
                            />
                        </View>
                    </Pressable>
                </View>
            </View>
            {error ? (
                <AppText
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </AppText>
            ) : null}
            {hasOptions ? (
                <SessionOptionsSheet
                    visible={optionsOpen}
                    disabled={closed}
                    config={meta?.config}
                    configOptions={configOptions}
                    modelsLoading={modelsLoading}
                    modelsError={modelsError}
                    error={optionsError}
                    onRetryModels={retryModels}
                    onSetConfig={handleSetConfig}
                    onCloseSession={
                        onCloseSession
                            ? () => onCloseSession(() => setOptionsOpen(false))
                            : undefined
                    }
                    onClose={() => setOptionsOpen(false)}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    wrap: { paddingHorizontal: 12, paddingTop: 6 },
    statusRow: {
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 10,
        marginBottom: 6,
    },
    whisper: { flexDirection: "row", alignItems: "center", gap: 6 },
    statusEnd: { flexDirection: "row", alignItems: "center", gap: 16, marginLeft: "auto" },
    contextText: { fontSize: 11, lineHeight: 16, fontVariant: ["tabular-nums"] },
    hideKeyboard: { flexDirection: "row", alignItems: "center", gap: 4 },
    whisperText: { fontSize: TYPE.xs, lineHeight: 16 },
    capsule: {
        paddingHorizontal: 4,
        paddingVertical: 4,
        shadowRadius: 10,
        shadowOffset: { width: 0, height: 3 },
    },
    attachmentsWrap: {
        paddingTop: 4,
        paddingHorizontal: 8,
    },
    boxRow: {
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 2,
    },
    options: {
        minHeight: 44,
        alignItems: "center",
        justifyContent: "center",
    },
    // The icons sit 32 pt apart; `hitSlop` gives back the tap width this takes.
    optionsIconOnly: { width: 30, marginLeft: 7 },
    optionsInner: {
        minHeight: 34,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
    },
    attach: {
        width: 30,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
    },
    optionsLabel: { fontSize: TYPE.caption },
    input: {
        flex: 1,
        minHeight: 44,
        maxHeight: MAX_LINES * LINE_HEIGHT,
        fontSize: TYPE.md,
        lineHeight: LINE_HEIGHT,
        paddingHorizontal: 4,
        paddingTop: 11,
        paddingBottom: 11,
    },
    stop: {
        minHeight: 36,
        marginBottom: 4,
        paddingHorizontal: 12,
        borderRadius: RADIUS.pill,
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
    },
    stopLabel: { fontSize: TYPE.caption },
    sendHit: {
        width: 44,
        height: 44,
        alignItems: "center",
        justifyContent: "center",
    },
    send: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
    },
    dim: { opacity: 0.5 },
    error: { fontSize: TYPE.caption, paddingTop: 6, paddingHorizontal: 8 },
});
