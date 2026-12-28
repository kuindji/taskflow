import {
    applySlashPick,
    buildSlashMenu,
    caretAfterMerge,
    draftTypedSince,
    hasOwnMessage,
    outcomeOf,
    recallableMessages,
    sessionTurnKey,
    slashQuery,
    useArrivedDraft,
    useChatStarters,
    useDraftNeedsOlderPage,
    useOlderPages,
    useQueueKnown,
    useSdkSessionStore,
    type AttachmentDraft,
    type SdkSentMessage,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { useMobileStore } from "@taskflow/mobile-core";
import {
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    formatBackgroundWork,
    formatSdkContextUsage,
    isSdkSlashCommandPrompt,
    MEDIA_LIMITS,
    mixColors,
    type SdkPromptFollowUpMode,
} from "@taskflow/shared";
import { launchImageLibraryAsync } from "expo-image-picker";
import {
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ComponentRef,
    type ReactElement,
} from "react";
import {
    Animated,
    Easing,
    Keyboard,
    Platform,
    Pressable,
    StyleSheet,
    TextInput,
    useWindowDimensions,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useConnection } from "../connection/useConnection";
import { prepareComposerImage } from "../lib/composer-images";
import { attachPhotos, canSendComposer, errorMessage, sendComposer } from "../lib/composer-state";
import { composerImageDeps } from "../native/composer-image-deps";
import { localFileHolds } from "../native/local-file-holds-store";
import { useReduceMotion } from "../native/use-reduce-motion";
import { useKeyboardVisible } from "../native/use-keyboard-visible";
import { StatusDot } from "../sidebar/StatusDot";
import { FONT_SANS } from "../theme/ThemeProvider";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { PenIcon } from "../ui/PenIcon";
import { Reveal } from "../ui/Reveal";
import { RADIUS } from "../ui/tokens";
import { TYPE } from "../ui/type";
import { attachmentDrafts } from "./attachment-drafts-store";
import { AvailableHeightContext } from "./available-height";
import { ComposerAttachments } from "./media/ComposerAttachments";
import { RecallList } from "./RecallList";
import { RequestPanel, usePanelRequests } from "./RequestPanel";
import { sessionUi, useSessionUi } from "./session-ui-store";
import { SlashMenu } from "./SlashMenu";
import { useSessionStopMode } from "./use-session-stop-mode";

const MAX_LINES = 6;
const LINE_HEIGHT = 22;
const MAX_INPUT_HEIGHT = MAX_LINES * LINE_HEIGHT;
/** Most of the chat the request panel takes. */
const PANEL_SHARE = 0.6;
const MIN_PANEL_ROOM = 160;
const MIN_CAPSULE_HEIGHT = LINE_HEIGHT + 30;
const ROLL_MS = 260;
const ATTACH_WIDTH = 34;
const NO_DRAFTS: AttachmentDraft[] = [];
const noSubscription = () => () => {};
const notPreparing = () => false;

/** Requests from the agent, message draft, optional photo picker, and send/resume button. Session options, stop, and close live in the header `…` menu. */
export function Composer(props: {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    /** An open request to show once, e.g. from an alert. */
    focusRequestId: string | null;
    /** What a floating header covers of the chat. */
    topInset: number;
}): ReactElement {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const keyboardVisible = useKeyboardVisible();
    const { sessionKey, sessionId, transport } = props;
    const { media } = useConnection();
    const meta = useSdkSessionStore((s) => s.sessions[sessionKey]?.snapshotMeta);
    const [inputHeight, setInputHeight] = useState(0);
    const [inputReset, setInputReset] = useState<{ nonce: number; autoFocus: boolean }>({
        nonce: 0,
        autoFocus: false,
    });
    const inputKey = `${sessionKey}:${inputReset.nonce}`;
    /** The key of the input that has the focus: a replaced one can still report its blur. */
    const [focusedInput, setFocusedInput] = useState<string | null>(null);
    /** The last reported caret, with the text it was in. */
    const [slashCaret, setSlashCaret] = useState<{ text: string; caret: number } | null>(null);
    const [slashDismissed, setSlashDismissed] = useState(false);
    /** The capsule keeps its open shape until the list of earlier messages has closed. */
    const [recallShown, setRecallShown] = useState(false);
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setInputHeight(0);
        setInputReset((prev) => (prev.autoFocus ? { ...prev, autoFocus: false } : prev));
        setFocusedInput(null);
        setSlashCaret(null);
        setSlashDismissed(false);
        setRecallShown(false);
    }
    const draft = useSdkSessionStore((s) => s.draftsBySession[sessionKey] ?? "");
    const setDraft = useSdkSessionStore((s) => s.setDraft);
    const sending = useSessionUi(sessionKey, (ui) => ui.sending);
    const error = useSessionUi(sessionKey, (ui) => ui.composerError);
    const setError = (message: string | null) => sessionUi.setComposerError(sessionKey, message);
    const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
    const inputNonceRef = useRef(0);
    const activeSessionKeyRef = useRef(sessionKey);
    /** What the input holds by the owner's typing or by an earlier render. */
    const inputTextRef = useRef({ sessionKey, text: draft });
    const selectionRef = useRef({ start: draft.length, end: draft.length });
    /** Texts that came from elsewhere, e.g. from another device. */
    const [arrivals, setArrivals] = useState(0);
    const attaching = useRef(false);

    useEffect(() => {
        activeSessionKeyRef.current = sessionKey;
    }, [sessionKey]);

    const turnKey = sessionTurnKey(meta);
    const contextLabel = formatSdkContextUsage(meta?.usage);
    const waitingLabel = turnKey === null ? formatBackgroundWork(meta?.backgroundWork) : null;
    // Dragging the feed also hides it, but a short chat on an iPad has little to drag.
    const showHideKeyboard = keyboardVisible && Platform.OS === "ios" && Platform.isPad;
    const mode = useSessionStopMode(sessionKey, turnKey);
    const closed = meta?.state === "closed";

    const trackCaret = (text: string, selection: { start: number; end: number }) => {
        selectionRef.current = selection;
        // A selection has no caret; 0 keeps the menu closed.
        const caret = selection.start === selection.end ? selection.end : 0;
        // Only a draft that starts with a slash can open the menu.
        setSlashCaret(text.startsWith("/") ? { text, caret } : null);
    };
    if (slashDismissed && !draft.startsWith("/")) setSlashDismissed(false);
    const slashWord =
        focusedInput === inputKey && !slashDismissed && !closed && !sending
            ? slashQuery(draft, slashCaret?.text === draft ? slashCaret.caret : draft.length)
            : null;
    const slashWanted = slashWord !== null;
    useEffect(() => {
        if (!slashWanted) return;
        void useSdkSessionStore.getState().loadCommands(sessionKey, transport, sessionId);
    }, [slashWanted, sessionKey, transport, sessionId]);
    const commands = useSdkSessionStore((s) => s.commandsBySession[sessionKey]);
    const slashRows = useMemo(
        () =>
            slashWord === null || !commands || commands.status === "failed"
                ? []
                : buildSlashMenu(commands.commands, slashWord),
        [commands, slashWord],
    );
    const slashLoading =
        slashWanted && commands?.status === "loading" && commands.commands.length === 0;

    /** Where a pick puts the caret, once the input shows the picked text. */
    const pickedCaretRef = useRef<{ text: string; caret: number } | null>(null);
    const recall = useSessionUi(sessionKey, (ui) => ui.recall);
    // Left open, it would still be open on the way back.
    useEffect(() => () => sessionUi.setRecall(sessionKey, null), [sessionKey]);
    if (recall && !recallShown) setRecallShown(true);
    const reduceMotion = useReduceMotion();
    /** 0 to 1 while a picked message rolls down into the input. */
    const [roll] = useState(() => new Animated.Value(1));
    const pickRecalled = (text: string) => {
        sessionUi.setRecall(sessionKey, null);
        if (
            activeSessionKeyRef.current !== sessionKey ||
            useSdkSessionStore.getState().draftsBySession[sessionKey]
        )
            return;
        // The keyboard stays as it is: the message may go out unchanged.
        if (inputRef.current?.isFocused()) pickedCaretRef.current = { text, caret: text.length };
        setSlashDismissed(true);
        setDraft(sessionKey, text);
        if (reduceMotion) return;
        roll.setValue(0);
        Animated.timing(roll, {
            toValue: 1,
            duration: ROLL_MS,
            easing: Easing.bezier(0.22, 1, 0.36, 1),
            useNativeDriver: true,
        }).start();
    };
    const pickSlashCommand = useCallback(
        (name: string) => {
            const live = useSdkSessionStore.getState().draftsBySession[sessionKey] ?? "";
            const picked = applySlashPick(live, name);
            pickedCaretRef.current = picked;
            setSlashCaret(picked);
            setDraft(sessionKey, picked.text);
        },
        [sessionKey, setDraft],
    );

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

    /** iOS can put sent text back into the same input, so the next message gets a new one. */
    const resetInput = useCallback(() => {
        const wasFocused = inputRef.current?.isFocused() ?? false;
        const nextNonce = inputNonceRef.current + 1;
        const { draftsBySession } = useSdkSessionStore.getState();
        const text = draftsBySession[sessionKey] ?? "";
        inputTextRef.current = { sessionKey, text };
        selectionRef.current = { start: text.length, end: text.length };
        inputNonceRef.current = nextNonce;
        inputRef.current?.clear();
        setInputHeight(0);
        setInputReset({ nonce: nextNonce, autoFocus: wasFocused });
    }, [sessionKey]);

    // Changed here or on another device, and not by typing.
    useLayoutEffect(() => {
        const shown = inputTextRef.current;
        inputTextRef.current = { sessionKey, text: draft };
        if (shown.sessionKey !== sessionKey) {
            selectionRef.current = { start: draft.length, end: draft.length };
            return;
        }
        if (draft === shown.text) return;
        if (draft === "") {
            resetInput();
            return;
        }
        setArrivals((count) => count + 1);
        const input = inputRef.current;
        // iOS keeps the caret's distance from the end, so a text put below would take it along.
        if (!input?.isFocused() || pickedCaretRef.current) return;
        const start = caretAfterMerge(shown.text, draft, selectionRef.current.start);
        const end = caretAfterMerge(shown.text, draft, selectionRef.current.end);
        selectionRef.current = { start, end };
        input.setSelection(start, end);
    }, [draft, sessionKey, resetInput]);

    useLayoutEffect(() => {
        const picked = pickedCaretRef.current;
        if (!picked || draft !== picked.text) return;
        pickedCaretRef.current = null;
        inputRef.current?.setSelection(picked.caret, picked.caret);
    });

    // A message whose answer was lost may have arrived: as a draft it would go out twice.
    const queueKnown = useQueueKnown(sessionKey);
    const starters = useChatStarters(sessionKey, sessionId, transport, queueKnown);
    useOlderPages(useDraftNeedsOlderPage(sessionKey, queueKnown), sessionKey, sessionId, transport);
    const forgetArrived = useCallback(
        ({ attachmentIds }: SdkSentMessage) => {
            session?.drafts.clear(attachmentIds);
            sessionUi.setComposerError(sessionKey, null);
        },
        [session, sessionKey],
    );
    useArrivedDraft(sessionKey, queueKnown, forgetArrived);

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

    const chatHasMessage = useSdkSessionStore((s) => hasOwnMessage(s.sessions[sessionKey]));
    /** With nothing to send, the send button offers earlier messages. */
    const showRecall =
        !closed &&
        !sending &&
        !preparing &&
        !showResume &&
        draft === "" &&
        drafts.length === 0 &&
        (chatHasMessage || starters !== undefined);
    useEffect(() => {
        if (!showRecall) sessionUi.setRecall(sessionKey, null);
    }, [showRecall, sessionKey]);
    const toggleRecall = () => {
        const { sessions } = useSdkSessionStore.getState();
        sessionUi.setRecall(
            sessionKey,
            recall ? null : recallableMessages(sessions[sessionKey], starters),
        );
    };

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
        // Closed for good: a refused send must not bring the menu back over its error.
        setSlashDismissed(true);
        try {
            await sendComposer({
                text: liveText,
                readyIds: () => (session ? session.drafts.readyIds() : []),
                submit: (ids) => (session ? session.drafts.submit(ids) : () => {}),
                sendPrompt: async (text, ids) => {
                    const clientMessageId = store.beginSubmit(sessionKey, {
                        text,
                        imageIds: [],
                        attachmentIds: ids,
                    });
                    try {
                        await store.sendPrompt(transport, sessionId, text, ids, {
                            sessionKey,
                            clientMessageId,
                            ...(mode ? { mode } : {}),
                        });
                        store.endSubmit(sessionKey, clientMessageId, "taken");
                    } catch (failure) {
                        store.endSubmit(sessionKey, clientMessageId, outcomeOf(failure));
                        throw failure;
                    }
                },
                onSent: (ids) => {
                    session?.drafts.clear(ids);
                    const { draftsBySession } = useSdkSessionStore.getState();
                    const rest = draftTypedSince(draftsBySession[sessionKey] ?? "", liveText);
                    if (rest === null) return;
                    store.setDraft(sessionKey, rest);
                    if (activeSessionKeyRef.current === sessionKey) resetInput();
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

    const slashOpen = slashWord !== null && (slashLoading || slashRows.length > 0);
    const requests = usePanelRequests(sessionKey);
    const [capsuleHeight, setCapsuleHeight] = useState(MIN_CAPSULE_HEIGHT);
    const windowHeight = useWindowDimensions().height;
    const available = useContext(AvailableHeightContext) ?? {
        full: windowHeight,
        free: windowHeight,
    };
    const bottomPad = keyboardVisible ? 8 : Math.max(insets.bottom, 8);
    const dockRoom = available.free - props.topInset - 2 * styles.wrap.paddingTop - bottomPad;
    const panelRoom = Math.max(
        MIN_PANEL_ROOM,
        Math.min(available.full * PANEL_SHARE, dockRoom - capsuleHeight),
    );

    const isStopping = mode === "interrupting" || mode === "stopping";
    // Plan stops the agent from editing, so keep a clear visual signal on the composer.
    const planActive = meta?.config?.permissionMode === "plan" || meta?.config?.mode === "plan";
    const planPillFill = mixColors(theme.planAccent, theme.planTint, 0.16);
    const expandedCapsule =
        recallShown ||
        drafts.length > 0 ||
        (draft.length > 0 && (draft.includes("\n") || inputHeight > LINE_HEIGHT + 18));

    return (
        <View style={[styles.wrap, { paddingBottom: bottomPad }]}>
            {/* An open request says more than the status, but an iPad's keyboard needs its button. */}
            <Reveal open={requests.length === 0 || showHideKeyboard}>
                {turnKey !== null ||
                waitingLabel ||
                planActive ||
                contextLabel ||
                showHideKeyboard ? (
                    <View style={styles.statusRow}>
                        {turnKey !== null || waitingLabel ? (
                            <View style={styles.whisper} accessibilityLiveRegion="polite">
                                <StatusDot status={isStopping ? "attention" : "working"} size={7} />
                                <AppText
                                    weight="medium"
                                    style={[styles.whisperText, { color: theme.mutedForeground }]}>
                                    {waitingLabel ?? (isStopping ? "Stopping…" : "Working…")}
                                </AppText>
                            </View>
                        ) : null}
                        {planActive ? (
                            <View style={[styles.planBadge, { backgroundColor: planPillFill }]}>
                                <AppText
                                    weight="semibold"
                                    style={[styles.planBadgeLabel, { color: theme.planAccent }]}>
                                    Plan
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
            </Reveal>
            {slashOpen ? (
                // Keyed by the query, so each new list starts at its best match.
                <SlashMenu
                    key={slashWord}
                    rows={slashRows}
                    loading={slashLoading}
                    onPick={pickSlashCommand}
                />
            ) : null}
            <RequestPanel
                key={sessionKey}
                sessionKey={sessionKey}
                requests={requests}
                covered={slashOpen}
                room={panelRoom}
                focusRequestId={props.focusRequestId}
            />
            <View
                onLayout={(event) => setCapsuleHeight(event.nativeEvent.layout.height)}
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
                <RecallList
                    key={sessionKey}
                    messages={recall}
                    // Only opens over an empty input.
                    room={dockRoom - MIN_CAPSULE_HEIGHT}
                    textStart={
                        attachEnabled
                            ? styles.attach.marginLeft +
                              ATTACH_WIDTH +
                              styles.boxRow.gap +
                              styles.input.paddingHorizontal
                            : styles.inputLeadingPad.paddingLeft
                    }
                    onPick={pickRecalled}
                    onClosed={() => setRecallShown(false)}
                />
                <View style={styles.boxRow}>
                    {attachEnabled ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="Attach photos"
                            hitSlop={{ left: 8, right: 4 }}
                            onPress={() => void attach()}
                            style={styles.attach}>
                            <PenIcon name="photo-add" color={theme.mutedForeground} size={18} />
                        </Pressable>
                    ) : null}
                    <Animated.View
                        style={[
                            styles.inputWrap,
                            {
                                opacity: roll,
                                transform: [
                                    {
                                        translateY: roll.interpolate({
                                            inputRange: [0, 1],
                                            outputRange: [-14, 0],
                                        }),
                                    },
                                ],
                            },
                        ]}>
                        <TextInput
                            key={inputKey}
                            ref={inputRef}
                            accessibilityLabel="Message"
                            autoFocus={inputReset.autoFocus}
                            multiline
                            editable={!closed}
                            value={draft}
                            onChange={({ nativeEvent: { text, selection } }) => {
                                if (inputNonceRef.current !== inputReset.nonce) return;
                                inputTextRef.current = { sessionKey, text };
                                setDraft(sessionKey, text);
                                // An edit that leaves the caret's offset in place sends no other event.
                                if (selection) trackCaret(text, selection);
                            }}
                            onSelectionChange={({ nativeEvent: { selection } }) => {
                                if (inputNonceRef.current !== inputReset.nonce) return;
                                // iOS reports a new text before its caret, so this is the caret's text.
                                const { draftsBySession } = useSdkSessionStore.getState();
                                trackCaret(draftsBySession[sessionKey] ?? "", selection);
                            }}
                            onFocus={() => setFocusedInput(inputKey)}
                            onBlur={() =>
                                setFocusedInput((prev) => (prev === inputKey ? null : prev))
                            }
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
                                !attachEnabled && styles.inputLeadingPad,
                                { color: theme.foreground, fontFamily: FONT_SANS.regular },
                                // React Native measures a text that isn't typed one change too late. A
                                // difference that no pixel shows makes it measure again.
                                { maxHeight: MAX_INPUT_HEIGHT + (arrivals % 2) / 100 },
                            ]}
                        />
                    </Animated.View>
                    {showRecall ? (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={
                                recall ? "Close previous messages" : "Previous messages"
                            }
                            onPress={toggleRecall}
                            style={styles.sendHit}>
                            <View
                                style={[
                                    styles.send,
                                    styles.recall,
                                    { borderColor: theme.mutedForeground },
                                ]}>
                                <PenIcon
                                    name="arrow"
                                    turn={recall ? "down" : "up"}
                                    color={theme.mutedForeground}
                                    size={17}
                                />
                            </View>
                        </Pressable>
                    ) : (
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
                    )}
                </View>
            </View>
            {error ? (
                <AppText
                    accessibilityRole="alert"
                    style={[styles.error, { color: theme.destructive }]}>
                    {error}
                </AppText>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    // What doesn't fit goes over the top, never under the keyboard.
    wrap: {
        flexShrink: 1,
        justifyContent: "flex-end",
        paddingHorizontal: 12,
        paddingTop: 6,
    },
    statusRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        marginBottom: 6,
    },
    whisper: { flexDirection: "row", alignItems: "center", gap: 6 },
    planBadge: {
        paddingHorizontal: 8,
        paddingVertical: 1,
        borderRadius: RADIUS.pill,
    },
    planBadgeLabel: { fontSize: 11, lineHeight: 15 },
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
    attach: {
        width: ATTACH_WIDTH,
        height: 44,
        marginLeft: 4,
        alignItems: "center",
        justifyContent: "center",
    },
    inputWrap: { flex: 1 },
    input: {
        minHeight: 44,
        fontSize: TYPE.md,
        lineHeight: LINE_HEIGHT,
        paddingHorizontal: 4,
        paddingTop: 11,
        paddingBottom: 11,
    },
    inputLeadingPad: {
        paddingLeft: 14,
    },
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
    /** An outline, so that it doesn't pass for a send button. */
    recall: { borderWidth: 1.5, opacity: 0.7 },
    dim: { opacity: 0.5 },
    error: { fontSize: TYPE.caption, paddingTop: 6, paddingHorizontal: 8 },
});
