import { buildComposerConfigOptions } from "@taskflow/mobile-core";
import {
    sessionTurnKey,
    useSdkSessionStore,
    type AttachmentDraft,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { MEDIA_LIMITS } from "@taskflow/shared";
import { launchImageLibraryAsync } from "expo-image-picker";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
    ActionSheetIOS,
    Keyboard,
    Pressable,
    StyleSheet,
    Text,
    TextInput,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { prepareComposerImage } from "../lib/composer-images";
import {
    canSendComposer,
    composerMode,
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
import { sessionUi, useSessionUi } from "./session-ui-store";

const MAX_LINES = 6;
const LINE_HEIGHT = 22;
const NO_DRAFTS: AttachmentDraft[] = [];
const noSubscription = () => () => {};
const notPreparing = () => false;

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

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
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const keyboardVisible = useKeyboardVisible();
    const { sessionKey, sessionId, transport } = props;
    const meta = useSdkSessionStore((s) => s.sessions[sessionKey]?.snapshotMeta);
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

    const turnKey = sessionTurnKey(meta);
    const mode = composerMode(turnKey, stop, now);
    const closed = meta?.state === "closed";

    const { media } = useConnection();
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

    const permission = useMemo(() => {
        const options = buildComposerConfigOptions(meta?.agentType, []);
        if (!options?.permissionModes?.length) return null;
        const field = options.permissionField ?? "permissionMode";
        const current =
            field === "approvalPolicy"
                ? meta?.config?.approvalPolicy
                : field === "mode"
                  ? meta?.config?.mode
                  : meta?.config?.permissionMode;
        return { modes: options.permissionModes, field, current };
    }, [meta?.agentType, meta?.config]);

    const canSend = canSendComposer({ text: draft, drafts, preparing, sending, closed });

    const send = async () => {
        if (!canSend) return;
        const store = useSdkSessionStore.getState();
        const revision = store.draftRevisionsBySession[sessionKey] ?? 0;
        sessionUi.setSending(sessionKey, true);
        setError(null);
        try {
            await sendComposer({
                text: draft,
                readyIds: () => (session ? session.drafts.readyIds() : []),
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
        const messages: string[] = [];
        try {
            const result = await launchImageLibraryAsync({
                mediaTypes: ["images"],
                allowsMultipleSelection: true,
                selectionLimit: Math.max(1, MEDIA_LIMITS.maxAttachments - drafts.length),
                base64: false,
                quality: 1,
                shouldDownloadFromNetwork: true,
            });
            if (result.canceled) return;
            for (const asset of result.assets) {
                const done = session.beginPreparing();
                try {
                    const prepared = await prepareComposerImage(asset, composerImageDeps);
                    if ("error" in prepared) {
                        for (const uri of [...prepared.temporaries, asset.uri]) {
                            localFileHolds().discard(uri);
                        }
                        messages.push(`${asset.fileName || "Image"}: ${prepared.error}`);
                        continue;
                    }
                    const { uri, name, mimeType, sizeBytes, temporaries } = prepared;
                    // The original pick goes with the draft when a render replaced it.
                    const extra = uri === asset.uri ? temporaries : [...temporaries, asset.uri];
                    const added = session.addFile({ uri, name, mimeType, sizeBytes }, extra);
                    if ("error" in added) messages.push(`${name}: ${added.error}`);
                } finally {
                    done();
                }
            }
        } catch (failure) {
            messages.push(errorMessage(failure));
        }
        setError(messages.length > 0 ? messages.join("\n") : null);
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

    const pickPermission = () => {
        if (!permission) return;
        const labels = permission.modes.map((option) => option.label);
        ActionSheetIOS.showActionSheetWithOptions(
            {
                options: [...labels, "Cancel"],
                cancelButtonIndex: labels.length,
                title: "Permissions",
            },
            (index) => {
                const picked = permission.modes[index];
                if (!picked) return;
                useSdkSessionStore
                    .getState()
                    .setConfig(transport, { sessionId, [permission.field]: picked.value })
                    .catch((failure: unknown) => setError(errorMessage(failure)));
            },
        );
    };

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
    const currentLabel =
        permission?.modes.find((option) => option.value === permission.current)?.label ??
        permission?.current ??
        "Permissions";
    // Plan stops the agent from editing, so it stays visible on the closed button.
    const planActive = permission?.current === "plan";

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
                onRemove={(id) => session?.drafts.remove(id)}
                onRetry={(id) => session?.drafts.retry(id)}
            />
            <View
                style={[styles.box, { backgroundColor: theme.card, borderColor: theme.hairline }]}>
                {permission ? (
                    <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Session options, permissions: ${currentLabel}`}
                        hitSlop={6}
                        onPress={pickPermission}
                        style={styles.options}>
                        <SlidersIcon color={theme.mutedForeground} fill={theme.card} />
                        {planActive ? (
                            <Text style={[styles.optionsLabel, { color: theme.foreground }]}>
                                {currentLabel}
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
                                      backgroundColor: theme.background,
                                      borderColor: theme.hairline,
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
                                            : theme.foreground,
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
