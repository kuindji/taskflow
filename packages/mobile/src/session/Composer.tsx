import {
    ensureConfigOptionPresent,
    resolvePermissionFieldValue,
    sessionTurnKey,
    useSdkComposerConfigOptions,
    useSdkSessionStore,
    type AttachmentDraft,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { launchImageLibraryAsync } from "expo-image-picker";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactElement,
} from "react";
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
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
import { useTheme } from "../theme/useTheme";
import { PaperclipIcon, SlidersIcon } from "../ui/Icons";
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
        const show = Keyboard.addListener("keyboardWillShow", () => setVisible(true));
        const hide = Keyboard.addListener("keyboardWillHide", () => setVisible(false));
        return () => {
            show.remove();
            hide.remove();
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
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const keyboardVisible = useKeyboardVisible();
    const { sessionKey, sessionId, transport, projectId, account } = props;
    const { backendId, media } = useConnection();
    const meta = useSdkSessionStore((s) => s.sessions[sessionKey]?.snapshotMeta);
    const [optionsOpen, setOptionsOpen] = useState(false);
    const [optionsError, setOptionsError] = useState<string | null>(null);
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setOptionsOpen(false);
        setOptionsError(null);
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
    const attaching = useRef(false);

    const turnKey = sessionTurnKey(meta);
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
        permissionOptions.length > 0;

    const canSend = canSendComposer({ text: draft, drafts, preparing, sending, closed });

    const send = async () => {
        // Live, not the render's value: two presses from one render must not both send.
        if (!canSend || sessionUi.isSending(sessionKey)) return;
        const store = useSdkSessionStore.getState();
        const revision = store.draftRevisionsBySession[sessionKey] ?? 0;
        sessionUi.setSending(sessionKey, true);
        setError(null);
        try {
            await sendComposer({
                text: draft,
                readyIds: () => (session ? session.drafts.readyIds() : []),
                submit: (ids) => (session ? session.drafts.submit(ids) : () => {}),
                sendPrompt: (text, ids) => store.sendPrompt(transport, sessionId, text, ids),
                onSent: (ids) => {
                    useSdkSessionStore.getState().clearDraftIfRevision(sessionKey, revision);
                    session?.drafts.clear(ids);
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
            ? "Interrupt"
            : mode === "interrupting"
              ? "Interrupting…"
              : mode === "force-stop"
                ? "Force stop"
                : mode === "stopping"
                  ? "Stopping…"
                  : null;
    const currentPermissionLabel = currentPermissionValue
        ? (permissionOptions.find((option) => option.value === currentPermissionValue)?.label ??
          currentPermissionValue)
        : undefined;
    // Plan stops the agent from editing, so it stays visible on the closed button.
    const planActive = currentPermissionValue === "plan";

    return (
        <View
            style={[
                styles.wrap,
                {
                    borderTopColor: theme.hairline,
                    backgroundColor: theme.background,
                    paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 8),
                },
            ]}>
            <ComposerAttachments
                drafts={drafts}
                locked={sending}
                onRemove={(id) => session?.drafts.remove(id)}
                onRetry={(id) => session?.drafts.retry(id)}
            />
            <View
                style={[
                    styles.box,
                    planActive
                        ? { backgroundColor: theme.planTint, borderColor: theme.planBorder }
                        : { backgroundColor: theme.card, borderColor: theme.hairline },
                ]}>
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
                        hitSlop={6}
                        onPress={openOptions}
                        style={[
                            styles.options,
                            planActive && {
                                backgroundColor: theme.planTint,
                                borderColor: theme.planBorder,
                                borderWidth: StyleSheet.hairlineWidth,
                                borderRadius: 16,
                                paddingHorizontal: 8,
                            },
                            closed && styles.dim,
                        ]}>
                        <SlidersIcon
                            color={planActive ? theme.planAccent : theme.mutedForeground}
                            fill={planActive ? theme.planTint : theme.card}
                        />
                        {planActive && currentPermissionLabel ? (
                            <Text style={[styles.optionsLabel, { color: theme.planAccent }]}>
                                {currentPermissionLabel}
                            </Text>
                        ) : null}
                    </Pressable>
                ) : null}
                {attachEnabled ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Attach photos"
                        hitSlop={6}
                        onPress={() => void attach()}
                        style={styles.attach}>
                        <PaperclipIcon color={theme.mutedForeground} />
                    </Pressable>
                ) : null}
                <TextInput
                    accessibilityLabel="Message"
                    multiline
                    editable={!closed}
                    value={draft}
                    onChangeText={(text) => setDraft(sessionKey, text)}
                    placeholder={
                        closed
                            ? "Session closed"
                            : turnKey
                              ? "Queue a message"
                              : "Message the agent…"
                    }
                    placeholderTextColor={theme.mutedForeground}
                    style={[styles.input, { color: theme.foreground }]}
                />
                {stopLabel ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={stopLabel}
                        disabled={
                            mode === "interrupting" || mode === "stopping" || !subscriptionCurrent
                        }
                        onPress={() => void pressStop()}
                        style={[
                            styles.stop,
                            mode === "force-stop"
                                ? {
                                      backgroundColor: theme.destructive,
                                      borderColor: theme.destructive,
                                  }
                                : {
                                      backgroundColor: theme.warningTint,
                                      borderColor: theme.warning,
                                  },
                            (mode === "interrupting" ||
                                mode === "stopping" ||
                                !subscriptionCurrent) &&
                                styles.dim,
                        ]}>
                        <Text
                            style={[
                                styles.stopLabel,
                                {
                                    color:
                                        mode === "force-stop"
                                            ? theme.destructiveForeground
                                            : theme.warning,
                                },
                            ]}>
                            {stopLabel}
                        </Text>
                    </Pressable>
                ) : null}
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Send"
                    accessibilityState={{ disabled: !canSend }}
                    disabled={!canSend}
                    onPress={() => void send()}
                    style={[
                        styles.send,
                        { backgroundColor: theme.accent },
                        !canSend && styles.dim,
                    ]}>
                    <Text style={[styles.sendGlyph, { color: theme.accentForeground }]}>↑</Text>
                </Pressable>
            </View>
            {error ? (
                <Text
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </Text>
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
                    onClose={() => setOptionsOpen(false)}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    wrap: { paddingHorizontal: 12, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
    options: {
        minHeight: 32,
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        marginLeft: -6,
        paddingHorizontal: 4,
    },
    attach: { minHeight: 32, justifyContent: "center", paddingHorizontal: 4 },
    optionsLabel: { fontSize: TYPE.caption, fontWeight: "600" },
    box: {
        flexDirection: "row",
        alignItems: "flex-end",
        gap: 8,
        paddingLeft: 14,
        paddingRight: 6,
        paddingVertical: 6,
        borderRadius: 22,
        borderWidth: StyleSheet.hairlineWidth,
    },
    input: {
        flex: 1,
        minHeight: 32,
        maxHeight: MAX_LINES * LINE_HEIGHT,
        fontSize: 16,
        lineHeight: LINE_HEIGHT,
        paddingTop: 5,
        paddingBottom: 5,
    },
    stop: {
        minHeight: 36,
        paddingHorizontal: 14,
        borderRadius: 18,
        borderWidth: 1,
        justifyContent: "center",
    },
    stopLabel: { fontSize: TYPE.caption, fontWeight: "700" },
    send: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
    },
    sendGlyph: { fontSize: 20, fontWeight: "700" },
    dim: { opacity: 0.5 },
    error: { fontSize: TYPE.caption, paddingTop: 6, paddingHorizontal: 6 },
});
