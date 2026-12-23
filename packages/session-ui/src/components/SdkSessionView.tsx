import {
    memo,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import {
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    RequestRefusedError,
    SDK_TRANSCRIPT_GENERATION,
    type SdkAgentType,
    type SdkApprovalDecision,
    type SdkItemDeltaField,
    type SdkPendingApprovalRequest,
    type SdkPendingRequest,
    type SdkPromptFollowUpMode,
    type SdkQueuedPrompt,
    type SdkSecretRequestItem,
    type SdkUserMessageItem,
    type SecretRequestReply,
    formatBackgroundWork,
    formatSdkContextUsage,
} from "@taskflow/shared";
import {
    draftAfterSent,
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkOptimisticQueuedPrompt,
    type SdkSessionState,
    type SdkSubmitOutcome,
    type SdkSentMessage,
} from "../store/sdk-session-store";
import { SdkMediaProvider } from "../media/MediaContext";
import { openExternalUrl } from "../media/open-external-url";
import {
    DRAFT_IMAGE_SCOPE,
    queuedEditImageScope,
    type ComposerAttachmentTarget,
    type ComposerImageStore,
} from "../media/composer-attachments";
import type {
    SdkComposerConfigOptions,
    SdkSessionHostCallbacks,
    SdkSessionMedia,
    SdkTransport,
} from "../types";
import { SdkComposer, type SdkComposerSendOptions, type SdkConfigPatch } from "./SdkComposer";
import { SdkPendingApprovalCard } from "./SdkPendingApprovalCard";
import { SdkPendingUserInputCard } from "./SdkPendingUserInputCard";
import { SdkQueuedPrompts } from "./SdkQueuedPrompts";
import { SdkSecretRequestCard } from "./SdkSecretRequestCard";
import { SdkTimeline } from "./SdkTimeline";
import {
    deserializePlanItemRefs,
    matchPlanApprovalsToItems,
    serializePlanItemRefs,
} from "./plan-approval-link";
import { secretCardKey } from "../requests/secret-requests";
import { isSessionRunning } from "../timeline/turn-key";
import { cn } from "../utils/cn";

const CHANGED_ELSEWHERE =
    "This queued message was changed elsewhere. Saving replaces that change with yours.";
const EMPTY_PENDING_REQUESTS: SdkPendingRequest[] = [];
const EMPTY_SECRET_REQUESTS: SdkSecretRequestItem[] = [];
const EMPTY_QUEUED_PROMPTS: SdkQueuedPrompt[] = [];
const EMPTY_OPTIMISTIC_QUEUED: SdkOptimisticQueuedPrompt[] = [];

function isMacPlatform(): boolean {
    if (typeof navigator === "undefined") return false;
    return /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
}

function outcomeOf(error: unknown): SdkSubmitOutcome {
    return error instanceof RequestRefusedError ? "failed" : "unknown";
}

type MessageContent = Pick<SdkSentMessage, "text" | "attachmentIds">;

/** Whether these are the text and images that were sent. A transcript cuts a long text. */
function isSameMessage(
    {
        text,
        textTruncated,
        attachments = [],
    }: Pick<SdkUserMessageItem, "text" | "textTruncated" | "attachments">,
    sent: MessageContent,
): boolean {
    const isSameText = textTruncated
        ? text !== "" && sent.text.startsWith(text)
        : text === sent.text;
    return (
        isSameText &&
        attachments.length === sent.attachmentIds.length &&
        sent.attachmentIds.every((id) => attachments.some((a) => a.id === id))
    );
}

/**
 * Whether the chat shows this message as the owner's, after what was last there when it was sent.
 * A cut text that could as well be `unedited` doesn't tell which of the two went out.
 */
function isSaidAfter(
    session: SdkSessionState | undefined,
    sent: SdkSentMessage,
    unedited?: MessageContent,
): boolean {
    if (!session) return false;
    const { afterItemId } = sent;
    const { itemOrder, itemsById, hasMoreHistory } = session;
    const after = afterItemId ? itemOrder.indexOf(afterItemId) : -1;
    // Not on these pages: everything here is newer. In no page at all: nobody knows what is newer.
    if (afterItemId && after === -1 && !hasMoreHistory) return false;
    const newer = itemOrder.slice(after + 1);
    return newer.some((id) => {
        const item = itemsById[id];
        if (item?.kind !== "user_message" || !isSameMessage(item, sent)) return false;
        return !(item.textTruncated && unedited && isSameMessage(item, unedited));
    });
}

/** Whether this message, if it arrived, may be on a page that isn't loaded yet. */
function isOnOlderPage(session: SdkSessionState, sent: SdkSentMessage): boolean {
    const { afterItemId } = sent;
    return (
        session.hasMoreHistory &&
        // Without one, it was the chat's first message.
        !(afterItemId && afterItemId in session.itemsById) &&
        !isSaidAfter(session, sent)
    );
}

export interface SdkSessionViewProps {
    backendId: string;
    sessionId: string;
    transport: SdkTransport;
    agentType?: SdkAgentType;
    workspaceRoot?: string;
    callbacks?: SdkSessionHostCallbacks;
    configOptions?: SdkComposerConfigOptions;
    modelsLoading?: boolean;
    modelsError?: boolean;
    onRetryModels?: () => void;
    onOptionsOpenChange?: (open: boolean) => void;
    forceStopDelayMs?: number;
    interruptOnEscape?: boolean;
    /** Icon for the composer's session-options button. */
    composerOptionsIcon?: ReactNode;
    /**
     * Shows a non-live session's persisted transcript: no subscription, composer,
     * pending requests, or plan answers. Flip it off to go live in place.
     */
    readOnly?: boolean;
    /** The backend's media support; absent, minted media shows as unavailable. */
    media?: SdkSessionMedia;
    /** Hide thinking steps, tool calls, and commands; show only a minimal working indicator. */
    hideWorkDetails?: boolean;
    /** Default follow-up behavior when sending while an SDK turn is active. */
    followUpBehavior?: SdkPromptFollowUpMode;
    /** Keeps the session's unsent images. */
    composerImages?: ComposerImageStore;
    /** Something to know before sending, shown above the composer's input. */
    composerNotice?: string | null;
    /** Told of the composer's text input, so that the host can focus it. Must be stable. */
    onComposerInputChange?: (input: HTMLTextAreaElement | null) => void;
    className?: string;
}

export const SdkSessionView = memo(function SdkSessionView({
    backendId,
    sessionId,
    transport,
    agentType,
    workspaceRoot,
    callbacks,
    configOptions,
    modelsLoading,
    modelsError,
    onRetryModels,
    onOptionsOpenChange,
    forceStopDelayMs,
    interruptOnEscape,
    composerOptionsIcon,
    readOnly = false,
    media,
    hideWorkDetails = false,
    followUpBehavior = DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    composerImages,
    composerNotice,
    onComposerInputChange,
    className,
}: SdkSessionViewProps) {
    const sessionKey = makeSdkSessionKey(backendId, sessionId);
    const activeSessionKeyRef = useRef(sessionKey);
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    const [actionError, setActionError] = useState<string | null>(null);
    const [lostEditNotice, setLostEditNotice] = useState<string | null>(null);
    const [respondingIds, setRespondingIds] = useState<ReadonlySet<string>>(() => new Set());

    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setActionError(null);
        setLostEditNotice(null);
        setRespondingIds(new Set());
    }

    useEffect(() => {
        activeSessionKeyRef.current = sessionKey;
    }, [sessionKey]);

    const connectionState = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.connectionState ?? "loading",
    );
    const draft = useSdkSessionStore((state) => state.draftsBySession[sessionKey] ?? "");
    const queuedEdit = useSdkSessionStore((state) => state.queuedEditsBySession[sessionKey]);
    const setDraft = useSdkSessionStore((state) => state.setDraft);
    const updateQueuedEditText = useSdkSessionStore((state) => state.updateQueuedEditText);
    const handleComposerValueChange = useCallback(
        (nextText: string) => {
            if (useSdkSessionStore.getState().queuedEditsBySession[sessionKey]) {
                updateQueuedEditText(sessionKey, nextText);
            } else {
                setDraft(sessionKey, nextText);
            }
        },
        [setDraft, updateQueuedEditText, sessionKey],
    );
    const handleHeldPaths = useCallback(
        (paths: string) => useSdkSessionStore.getState().addPathsToDraft(sessionKey, paths),
        [sessionKey],
    );
    const subscribeError = useSdkSessionStore((state) => state.sessions[sessionKey]?.error);
    const snapshotMeta = useSdkSessionStore((state) => state.sessions[sessionKey]?.snapshotMeta);
    const pendingRequests = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.pendingRequests ?? EMPTY_PENDING_REQUESTS,
    );
    const openSecretRequests = useSdkSessionStore((state) =>
        readOnly
            ? EMPTY_SECRET_REQUESTS
            : (state.sessions[sessionKey]?.openSecretRequests ?? EMPTY_SECRET_REQUESTS),
    );
    const queuedPrompts = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.queuedPrompts ?? EMPTY_QUEUED_PROMPTS,
    );
    const queueHeld = useSdkSessionStore((state) => state.sessions[sessionKey]?.queueHeld ?? false);
    const optimisticQueuedPrompts = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.optimisticQueuedPrompts ?? EMPTY_OPTIMISTIC_QUEUED,
    );

    // Until the chat is live, its queue isn't known: a transcript has none.
    const queueKnown = useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        return (
            !readOnly &&
            session?.connectionState === "ready" &&
            session.syncing !== true &&
            session.generation !== SDK_TRANSCRIPT_GENERATION
        );
    });

    // A message whose answer was lost may have arrived so long ago that its page isn't loaded.
    const submitted = useSdkSessionStore((state) => state.submittedBySession[sessionKey]);
    const snapshotEpoch = useSdkSessionStore((state) => state.sessions[sessionKey]?.snapshotEpoch);
    const historyCursor = useSdkSessionStore((state) => state.sessions[sessionKey]?.historyCursor);
    const needsOlderPage = useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        if (!session || !queueKnown || session.historyFailed) return false;
        if (submitted?.answer === "unknown" && isOnOlderPage(session, submitted)) return true;
        const lostSave = queuedEdit?.saved;
        return (
            lostSave?.open === false &&
            !session.queuedPrompts.some(({ id }) => id === queuedEdit?.promptId) &&
            isOnOlderPage(session, lostSave)
        );
    });
    useEffect(() => {
        if (!needsOlderPage) return;
        useSdkSessionStore
            .getState()
            .loadOlderHistory(sessionKey, transport, sessionId)
            // The store knows that it failed.
            .catch(() => {});
    }, [needsOlderPage, historyCursor, snapshotEpoch, sessionKey, transport, sessionId]);

    // If the queued message being edited starts or is removed externally, exit edit mode
    // without touching the user's normal draft, and offer to copy any unsaved edits.
    useEffect(() => {
        // What our own save does to the row is no news.
        if (!queuedEdit || !queueKnown || queuedEdit.saved?.open) return;
        const row = queuedPrompts.find((p) => p.id === queuedEdit.promptId);
        const store = useSdkSessionStore.getState();
        const lostSave = queuedEdit.saved;
        const keepImages = () =>
            composerImages?.move(queuedEditImageScope(queuedEdit.promptId), DRAFT_IMAGE_SCOPE);
        if (row) {
            const changed = row.revision !== queuedEdit.promptRevision;
            if (lostSave && changed && isSameMessage(row, lostSave)) {
                // The save went through; only its answer was lost.
                composerImages?.remove(lostSave.imageIds);
                store.endEditSave(sessionKey, row.id, "taken");
                store.confirmRestoredEdit(sessionKey);
                // The new images among them were never in the edit's own list.
                const kept = queuedEdit.originalAttachmentIds.filter((id) =>
                    lostSave.attachmentIds.includes(id),
                );
                const isUnchanged =
                    queuedEdit.text.trim() === lostSave.text &&
                    kept.length === queuedEdit.existingAttachments.length;
                if (isUnchanged) {
                    // One that didn't fit wasn't sent; without the edit it would be deleted.
                    keepImages();
                    store.cancelQueuedEdit(sessionKey);
                } else store.reconcileQueuedEdit(sessionKey, row);
                return;
            }
            store.confirmRestoredEdit(sessionKey);
            if (!changed) return;
            // Otherwise every save would be refused.
            store.reconcileQueuedEdit(sessionKey, row);
            if (row.text !== queuedEdit.originalText) setActionError(CHANGED_ELSEWHERE);
            return;
        }
        if (
            lostSave &&
            isSaidAfter(store.sessions[sessionKey], lostSave, {
                text: queuedEdit.originalText,
                attachmentIds: queuedEdit.originalAttachmentIds,
            })
        ) {
            // The save went through and the message is out. What was typed since is kept.
            composerImages?.remove(lostSave.imageIds);
            store.endEditSave(sessionKey, queuedEdit.promptId, "taken");
            if (queuedEdit.text.trim() === lostSave.text) {
                keepImages();
                store.cancelQueuedEdit(sessionKey);
                return;
            }
        }
        if (needsOlderPage) return;
        // It went out while the app was closed; nobody saw it go.
        if (queuedEdit.restored) {
            keepImages();
            store.moveQueuedEditToDraft(sessionKey);
            return;
        }
        keepImages();
        store.cancelQueuedEdit(sessionKey);
        if (queuedEdit.text !== queuedEdit.originalText && queuedEdit.text.trim().length > 0) {
            setLostEditNotice(queuedEdit.text);
        }
    }, [queuedEdit, queuedPrompts, queueKnown, needsOlderPage, composerImages, sessionKey]);

    // A message whose answer was lost may have arrived: as a draft it would go out twice. One
    // that a restart cut off is in the queue.
    const submittedArrived = useSdkSessionStore((state) => {
        const session = state.sessions[sessionKey];
        if (!session || !submitted || submitted.answer === "open") return false;
        const { clientMessageId, answer } = submitted;
        if (session.queuedPrompts.some((p) => p.clientMessageId === clientMessageId)) return true;
        return answer === "unknown" && isSaidAfter(session, submitted);
    });
    useEffect(() => {
        if (!submitted || !submittedArrived || !queueKnown) return;
        const { clientMessageId, imageIds } = submitted;
        const store = useSdkSessionStore.getState();
        composerImages?.remove(imageIds);
        const rest = draftAfterSent(store.draftsBySession[sessionKey] ?? "", submitted);
        if (rest !== null) store.setDraft(sessionKey, rest);
        store.endSubmit(sessionKey, clientMessageId, "taken");
    }, [submitted, submittedArrived, queueKnown, composerImages, sessionKey]);
    const hasPlanApproval =
        !readOnly &&
        pendingRequests.some((req) => req.kind === "approval" && req.requestKind === "plan");
    const planItemRefsKey = useSdkSessionStore((state) => {
        if (!hasPlanApproval) return "";
        const session = state.sessions[sessionKey];
        if (!session) return "";
        return serializePlanItemRefs(session.itemOrder, session.itemsById);
    });

    useEffect(() => {
        if (readOnly) {
            void useSdkSessionStore
                .getState()
                .loadTranscript(backendId, sessionId, transport, { agentType });
            return undefined;
        }
        void useSdkSessionStore
            .getState()
            .subscribe(backendId, sessionId, transport, { agentType });
        return () => {
            useSdkSessionStore.getState().unsubscribe(sessionKey, transport, sessionId);
        };
    }, [backendId, sessionId, transport, agentType, sessionKey, readOnly]);

    const linkedPlanApprovals = useMemo(() => {
        if (!hasPlanApproval) return new Map<string, SdkPendingApprovalRequest>();
        return matchPlanApprovalsToItems(deserializePlanItemRefs(planItemRefsKey), pendingRequests);
    }, [hasPlanApproval, planItemRefsKey, pendingRequests]);

    const claimedPlanRequestIds = useMemo(() => {
        const ids = new Set<string>();
        for (const approval of linkedPlanApprovals.values()) {
            ids.add(approval.requestId);
        }
        return ids;
    }, [linkedPlanApprovals]);

    const dockRequests = useMemo(
        () =>
            readOnly
                ? EMPTY_PENDING_REQUESTS
                : pendingRequests.filter((req) => !claimedPlanRequestIds.has(req.requestId)),
        [readOnly, pendingRequests, claimedPlanRequestIds],
    );

    const handleRetry = useCallback(() => {
        setActionError(null);
        const store = useSdkSessionStore.getState();
        if (readOnly) {
            void store.loadTranscript(backendId, sessionId, transport, { agentType });
        } else {
            void store.subscribe(backendId, sessionId, transport, { agentType });
        }
    }, [backendId, sessionId, transport, agentType, readOnly]);

    const handleLoadOlderHistory = useCallback(() => {
        const targetKey = sessionKey;
        setActionError(null);
        void useSdkSessionStore
            .getState()
            .loadOlderHistory(targetKey, transport, sessionId)
            .catch((err: unknown) => {
                if (activeSessionKeyRef.current !== targetKey) return;
                setActionError(err instanceof Error ? err.message : String(err));
            });
    }, [sessionKey, transport, sessionId]);

    const handleLoadDetail = useCallback(
        (itemId: string, field: SdkItemDeltaField) => {
            const targetKey = sessionKey;
            setActionError(null);
            void useSdkSessionStore
                .getState()
                .loadItemDetail(targetKey, transport, sessionId, itemId, field)
                .catch((err: unknown) => {
                    if (activeSessionKeyRef.current !== targetKey) return;
                    setActionError(err instanceof Error ? err.message : String(err));
                });
        },
        [sessionKey, transport, sessionId],
    );

    const handleSendPrompt = useCallback(
        async (text: string, attachments: string[], options?: SdkComposerSendOptions) => {
            const targetKey = sessionKey;
            const store = useSdkSessionStore.getState();
            const activeEdit = store.queuedEditsBySession[targetKey];
            setActionError(null);
            if (activeEdit) {
                const { promptId, promptRevision, editRevision, existingAttachments } = activeEdit;
                let outcome: SdkSubmitOutcome = "taken";
                store.beginEditSave(targetKey, {
                    text,
                    imageIds: options?.imageIds ?? [],
                    attachmentIds: [...existingAttachments.map((a) => a.id), ...attachments],
                });
                try {
                    const res = await store.editQueuedPrompt(transport, {
                        sessionId,
                        promptId,
                        expectedRevision: promptRevision,
                        text,
                        keepAttachmentIds: existingAttachments.map((a) => a.id),
                        ...(attachments.length > 0 ? { attachments } : {}),
                        ...(options?.promote ? { promote: true } : {}),
                    });
                    // An image that didn't fit wasn't sent; without the edit it would be deleted.
                    const saved = useSdkSessionStore.getState().queuedEditsBySession[targetKey];
                    if (saved?.promptId === promptId && saved.editRevision === editRevision) {
                        composerImages?.remove(options?.imageIds ?? []);
                        composerImages?.move(queuedEditImageScope(promptId), DRAFT_IMAGE_SCOPE);
                    }
                    // Server confirmed this request committed the edit (even if follow-up promote failed).
                    useSdkSessionStore
                        .getState()
                        .clearQueuedEditIfMatch(targetKey, promptId, editRevision);
                    // If the user kept typing while this save was in flight (e.g. after a tab switch),
                    // rebase the surviving draft's promptRevision without overwriting their newer text.
                    const currentState = useSdkSessionStore.getState();
                    const remainingEdit = currentState.queuedEditsBySession[targetKey];
                    if (remainingEdit?.promptId === promptId) {
                        const livePrompt = currentState.sessions[targetKey]?.queuedPrompts.find(
                            (p) => p.id === promptId,
                        );
                        if (livePrompt) {
                            currentState.reconcileQueuedEdit(targetKey, livePrompt);
                        } else if (res?.committedRevision !== undefined) {
                            currentState.reconcileQueuedEdit(targetKey, {
                                id: promptId,
                                revision: res.committedRevision,
                                text,
                                createdAt: "",
                                attachments: existingAttachments.map((a) => ({ ...a })),
                            });
                        }
                    }
                    if (res?.promoteError && activeSessionKeyRef.current === targetKey) {
                        setActionError(res.promoteError);
                    }
                } catch (err) {
                    outcome = outcomeOf(err);
                    // The edit stays. The effect above ends it when its message is gone.
                    if (activeSessionKeyRef.current === targetKey) {
                        setActionError(err instanceof Error ? err.message : String(err));
                    }
                    throw err;
                } finally {
                    store.endEditSave(targetKey, promptId, outcome);
                }
                return;
            }

            const submittedRevision = store.draftRevisionsBySession[targetKey] ?? 0;
            const clientMessageId = store.beginSubmit(targetKey, {
                text,
                imageIds: options?.imageIds ?? [],
                attachmentIds: attachments,
            });
            try {
                await store.sendPrompt(transport, sessionId, text, attachments, {
                    sessionKey: targetKey,
                    clientMessageId,
                    ...(options?.mode ? { mode: options.mode } : {}),
                    ...(options?.previewImages ? { previewImages: options.previewImages } : {}),
                });
                store.clearDraftIfRevision(targetKey, submittedRevision);
                store.endSubmit(targetKey, clientMessageId, "taken");
            } catch (err) {
                store.endSubmit(targetKey, clientMessageId, outcomeOf(err));
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
                throw err;
            }
        },
        [sessionKey, transport, sessionId, composerImages],
    );

    const handleBeginQueuedEdit = useCallback(
        (prompt: SdkQueuedPrompt) => {
            const active = useSdkSessionStore.getState().queuedEditsBySession[sessionKey];
            if (active && active.promptId !== prompt.id) return;
            setActionError(null);
            setLostEditNotice(null);
            useSdkSessionStore.getState().beginQueuedEdit(sessionKey, prompt);
        },
        [sessionKey],
    );

    const handleCancelQueuedEdit = useCallback(() => {
        useSdkSessionStore.getState().cancelQueuedEdit(sessionKey);
    }, [sessionKey]);

    const handleRemoveEditingAttachment = useCallback(
        (attachmentId: string) => {
            useSdkSessionStore.getState().removeQueuedEditAttachment(sessionKey, attachmentId);
        },
        [sessionKey],
    );

    const handleRemoveQueued = useCallback(
        async (promptId: string) => {
            const targetKey = sessionKey;
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .removeQueuedPrompt(transport, sessionId, promptId);
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    const handleReorderQueued = useCallback(
        async (promptId: string, beforePromptId: string | null) => {
            const targetKey = sessionKey;
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .reorderQueuedPrompt(transport, sessionId, promptId, beforePromptId);
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    const handlePromoteQueued = useCallback(
        async (promptId: string) => {
            const targetKey = sessionKey;
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .promoteQueuedPrompt(transport, sessionId, promptId);
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    const handleResumeQueue = useCallback(async () => {
        const targetKey = sessionKey;
        setActionError(null);
        try {
            await useSdkSessionStore.getState().resumeQueue(transport, sessionId);
        } catch (err) {
            if (activeSessionKeyRef.current === targetKey) {
                setActionError(err instanceof Error ? err.message : String(err));
            }
            throw err;
        }
    }, [sessionKey, transport, sessionId]);

    const handlePromoteFirstQueued = useCallback(async () => {
        const first = useSdkSessionStore.getState().sessions[sessionKey]?.queuedPrompts[0];
        if (!first) return;
        await handlePromoteQueued(first.id);
    }, [sessionKey, handlePromoteQueued]);

    const handleInterrupt = useCallback(
        async (force?: boolean) => {
            const targetKey = sessionKey;
            setActionError(null);
            try {
                await useSdkSessionStore.getState().interrupt(transport, sessionId, force);
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    const handleRespondApproval = useCallback(
        async (requestId: string, decision: SdkApprovalDecision, feedback?: string) => {
            const targetKey = sessionKey;
            setActionError(null);
            setRespondingIds((prev) => new Set(prev).add(requestId));
            try {
                await useSdkSessionStore.getState().respondRequest(transport, {
                    sessionId,
                    requestId,
                    decision,
                    ...(feedback !== undefined ? { feedback } : {}),
                });
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (activeSessionKeyRef.current === targetKey) {
                    setRespondingIds((prev) => {
                        const next = new Set(prev);
                        next.delete(requestId);
                        return next;
                    });
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    const handleRespondUserInput = useCallback(
        async (requestId: string, answers: Record<string, string | string[]>) => {
            const targetKey = sessionKey;
            setActionError(null);
            setRespondingIds((prev) => new Set(prev).add(requestId));
            try {
                await useSdkSessionStore.getState().respondRequest(transport, {
                    sessionId,
                    requestId,
                    answers,
                });
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            } finally {
                if (activeSessionKeyRef.current === targetKey) {
                    setRespondingIds((prev) => {
                        const next = new Set(prev);
                        next.delete(requestId);
                        return next;
                    });
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    // Its card shows a failure itself, next to what was typed.
    const handleAnswerSecret = useCallback(
        (requestId: string, reply: SecretRequestReply) =>
            useSdkSessionStore
                .getState()
                .answerSecretRequest(transport, { sessionId, requestId, reply }),
        [transport, sessionId],
    );
    const handleOpenUrl = useCallback(
        (url: string) => openExternalUrl(callbacks ?? {}, url),
        [callbacks],
    );

    const handleSetConfig = useCallback(
        async (patch: SdkConfigPatch) => {
            const targetKey = sessionKey;
            setActionError(null);
            try {
                await useSdkSessionStore.getState().setConfig(transport, {
                    sessionId,
                    ...patch,
                });
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
            }
        },
        [sessionKey, transport, sessionId],
    );

    const commands = useSdkSessionStore((state) => state.commandsBySession[sessionKey]);
    const handleCommandsNeeded = useCallback(() => {
        void useSdkSessionStore.getState().loadCommands(sessionKey, transport, sessionId);
    }, [sessionKey, transport, sessionId]);

    const mediaOrigin = media?.origin;
    const attachmentTarget = useMemo<ComposerAttachmentTarget | undefined>(
        () =>
            mediaOrigin === undefined ? undefined : { transport, sessionId, origin: mediaOrigin },
        [transport, sessionId, mediaOrigin],
    );

    const isRunning = isSessionRunning(snapshotMeta);
    const isClosed = snapshotMeta?.state === "closed";
    const activeSteering = snapshotMeta?.activeSteering === true;
    const canSteer = isRunning && activeSteering && pendingRequests.length === 0 && !queueHeld;
    const hasQueuedRows = queuedPrompts.length > 0 || optimisticQueuedPrompts.length > 0;
    const isMac = isMacPlatform();
    const editingComposerProp = useMemo(
        () =>
            queuedEdit
                ? {
                      promptId: queuedEdit.promptId,
                      promptRevision: queuedEdit.promptRevision,
                      existingAttachments: queuedEdit.existingAttachments,
                  }
                : null,
        [queuedEdit],
    );
    const timelineFooter = hasQueuedRows ? (
        <SdkQueuedPrompts
            queuedPrompts={queuedPrompts}
            optimisticQueuedPrompts={optimisticQueuedPrompts}
            queueHeld={queueHeld}
            isRunning={isRunning}
            activeSteering={activeSteering}
            pendingRequestsCount={pendingRequests.length}
            editingPromptId={queuedEdit?.promptId ?? null}
            readOnly={readOnly}
            isMac={isMac}
            onEdit={handleBeginQueuedEdit}
            onCancelEdit={handleCancelQueuedEdit}
            onRemove={handleRemoveQueued}
            onReorder={handleReorderQueued}
            onSendNow={handlePromoteQueued}
        />
    ) : null;

    const [pane, setPane] = useState<HTMLDivElement | null>(null);
    const [floating, setFloating] = useState<HTMLDivElement | null>(null);
    // A CSS variable instead of state: the composer grows with every line typed.
    useLayoutEffect(() => {
        if (!pane || !floating || typeof ResizeObserver === "undefined") return undefined;
        const observer = new ResizeObserver(() => {
            // Not laid out (a hidden pane): the chat keeps its place.
            if (pane.getClientRects().length === 0) return;
            pane.style.setProperty("--sdk-floating-height", `${floating.offsetHeight}px`);
        });
        observer.observe(floating);
        return () => observer.disconnect();
    }, [pane, floating]);

    if (connectionState === "loading") {
        return (
            <div
                className={cn(
                    "bg-card text-muted-foreground flex h-full min-h-0 flex-1 items-center justify-center p-4 text-sm",
                    className,
                )}>
                {readOnly ? "Loading transcript…" : "Connecting to session…"}
            </div>
        );
    }

    if (connectionState === "error") {
        return (
            <div
                className={cn(
                    "bg-card flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center",
                    className,
                )}>
                <div className="text-destructive text-sm font-medium">
                    {readOnly ? "Failed to load transcript" : "Failed to connect to session"}
                </div>
                {subscribeError ? (
                    <div className="text-muted-foreground max-w-md text-xs break-words">
                        {subscribeError}
                    </div>
                ) : null}
                <button
                    type="button"
                    onClick={handleRetry}
                    className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium">
                    Retry
                </button>
            </div>
        );
    }

    return (
        <SdkMediaProvider
            sessionId={sessionId}
            transport={transport}
            media={media}
            host={callbacks}>
            {/* Focusable so a click in the timeline keeps focus in the pane: image pastes then
                reach the composer while it is blurred. */}
            <div
                ref={setPane}
                data-sdk-chat-pane=""
                tabIndex={-1}
                className={cn(
                    "bg-card relative flex h-full min-h-0 min-w-0 flex-1 flex-col outline-none",
                    className,
                )}>
                <SdkTimeline
                    key={`timeline:${sessionKey}`}
                    sessionKey={sessionKey}
                    workspaceRoot={workspaceRoot}
                    hideWorkDetails={hideWorkDetails}
                    readOnly={readOnly}
                    linkedPlanApprovals={linkedPlanApprovals}
                    respondingRequestIds={respondingIds}
                    onLoadOlderHistory={handleLoadOlderHistory}
                    onOpenFile={callbacks?.onOpenFile}
                    onOpenDiff={callbacks?.onOpenDiff}
                    onLoadDetail={handleLoadDetail}
                    onRespondPlanApproval={readOnly ? undefined : handleRespondApproval}
                    footer={timelineFooter}
                />

                {/* Floats over the chat, which keeps this height free at its end. */}
                <div
                    ref={setFloating}
                    data-testid="sdk-floating"
                    className="pointer-events-none absolute inset-x-0 bottom-0 z-10 mx-auto flex max-h-full w-full max-w-[50.75rem] flex-col gap-2 p-2 *:pointer-events-auto empty:hidden">
                    {lostEditNotice ? (
                        <div
                            role="status"
                            data-testid="sdk-lost-edit-notice"
                            className="border-border bg-secondary text-foreground flex shrink-0 flex-col gap-1.5 rounded-lg border px-3 py-2 text-xs">
                            <div className="flex items-center justify-between gap-2">
                                <span className="min-w-0 break-words">
                                    That queued message already started; your unsaved edits were not
                                    applied.
                                </span>
                                <div className="flex shrink-0 items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            void (async () => {
                                                if (navigator.clipboard?.writeText) {
                                                    try {
                                                        await navigator.clipboard.writeText(
                                                            lostEditNotice,
                                                        );
                                                        setLostEditNotice(null);
                                                        return;
                                                    } catch {
                                                        // Fall through and keep the text available below.
                                                    }
                                                }
                                                setActionError(
                                                    "Could not copy to clipboard. Copy your edited text manually from the notice.",
                                                );
                                            })();
                                        }}
                                        className="font-medium underline">
                                        Copy edited text
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setLostEditNotice(null)}
                                        className="text-muted-foreground font-medium underline">
                                        Dismiss
                                    </button>
                                </div>
                            </div>
                            <div
                                data-testid="sdk-lost-edit-text"
                                className="bg-card/80 text-muted-foreground max-h-20 overflow-y-auto rounded px-2 py-1 font-mono text-[11px] whitespace-pre-wrap select-text">
                                {lostEditNotice}
                            </div>
                        </div>
                    ) : null}

                    {snapshotMeta?.error ? (
                        <div
                            role="alert"
                            data-testid="sdk-session-error"
                            className="border-destructive/40 text-destructive shrink-0 rounded-lg border bg-[color-mix(in_srgb,var(--destructive)_10%,var(--card))] px-3 py-2 text-xs break-words">
                            {snapshotMeta.error}
                        </div>
                    ) : null}

                    {actionError ? (
                        <div
                            role="alert"
                            className="border-destructive/40 text-destructive flex shrink-0 items-center justify-between gap-2 rounded-lg border bg-[color-mix(in_srgb,var(--destructive)_10%,var(--card))] px-3 py-2 text-xs">
                            <span className="min-w-0 break-words">{actionError}</span>
                            <button
                                type="button"
                                onClick={() => setActionError(null)}
                                className="shrink-0 font-medium underline">
                                Dismiss
                            </button>
                        </div>
                    ) : null}

                    {dockRequests.length > 0 || openSecretRequests.length > 0 ? (
                        <div
                            data-testid="sdk-pending-requests-dock"
                            className="flex max-h-[60vh] min-h-0 flex-col overflow-y-auto overscroll-contain rounded-xl">
                            <div className="flex min-h-0 flex-col gap-2">
                                {dockRequests.map((req) =>
                                    req.kind === "approval" ? (
                                        <SdkPendingApprovalCard
                                            key={req.requestId}
                                            request={req}
                                            isResponding={respondingIds.has(req.requestId)}
                                            onRespond={handleRespondApproval}
                                        />
                                    ) : (
                                        <SdkPendingUserInputCard
                                            key={req.requestId}
                                            request={req}
                                            isResponding={respondingIds.has(req.requestId)}
                                            onSubmit={handleRespondUserInput}
                                        />
                                    ),
                                )}
                                {openSecretRequests.map((request) => (
                                    <SdkSecretRequestCard
                                        key={secretCardKey(request)}
                                        request={request}
                                        onAnswer={handleAnswerSecret}
                                        onOpenUrl={handleOpenUrl}
                                    />
                                ))}
                            </div>
                        </div>
                    ) : null}

                    {readOnly ? null : (
                        <SdkComposer
                            key={`composer:${sessionKey}`}
                            isRunning={isRunning}
                            activeTurnId={snapshotMeta?.activeTurnId}
                            disabled={isClosed}
                            submitting={
                                needsOlderPage ||
                                (queuedEdit ? queuedEdit.saved?.open : submitted?.answer === "open")
                            }
                            config={snapshotMeta?.config}
                            contextLabel={formatSdkContextUsage(snapshotMeta?.usage)}
                            configOptions={configOptions}
                            modelsLoading={modelsLoading}
                            modelsError={modelsError}
                            onRetryModels={onRetryModels}
                            onOptionsOpenChange={onOptionsOpenChange}
                            forceStopDelayMs={forceStopDelayMs}
                            interruptOnEscape={interruptOnEscape}
                            optionsIcon={composerOptionsIcon}
                            imageInput={snapshotMeta?.imageInput === true}
                            attachmentTarget={attachmentTarget}
                            imageStore={composerImages}
                            filePathText={callbacks?.filePathText}
                            onHeldPaths={handleHeldPaths}
                            onInputChange={onComposerInputChange}
                            waitingLabel={formatBackgroundWork(snapshotMeta?.backgroundWork)}
                            notice={composerNotice}
                            commands={commands}
                            onCommandsNeeded={handleCommandsNeeded}
                            placeholder={
                                isClosed
                                    ? "Session closed"
                                    : queuedEdit
                                      ? "Edit queued message…"
                                      : "Message the agent…"
                            }
                            value={queuedEdit ? queuedEdit.text : draft}
                            onValueChange={handleComposerValueChange}
                            clearDraftOnSend={false}
                            followUpBehavior={followUpBehavior}
                            canSteer={canSteer}
                            queueHeld={queueHeld}
                            hasQueuedPrompts={queuedPrompts.length > 0}
                            editingQueued={editingComposerProp}
                            onRemoveEditingAttachment={handleRemoveEditingAttachment}
                            onCancelEditingQueued={handleCancelQueuedEdit}
                            onResumeQueue={handleResumeQueue}
                            onPromoteFirstQueued={handlePromoteFirstQueued}
                            onSendPrompt={handleSendPrompt}
                            onInterrupt={handleInterrupt}
                            onSetConfig={handleSetConfig}
                            className="shrink-0"
                        />
                    )}
                </div>
            </div>
        </SdkMediaProvider>
    );
});
