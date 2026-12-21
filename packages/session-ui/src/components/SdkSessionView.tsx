import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
    SdkAgentType,
    SdkApprovalDecision,
    SdkItemDeltaField,
    SdkPendingApprovalRequest,
    SdkPendingRequest,
} from "@taskflow/shared";
import { makeSdkSessionKey, useSdkSessionStore } from "../store/sdk-session-store";
import { SdkMediaProvider } from "../media/MediaContext";
import type { ComposerAttachmentTarget } from "../media/composer-attachments";
import type {
    SdkComposerConfigOptions,
    SdkSessionHostCallbacks,
    SdkSessionMedia,
    SdkTransport,
} from "../types";
import { SdkComposer, type SdkConfigPatch } from "./SdkComposer";
import { SdkPendingApprovalCard } from "./SdkPendingApprovalCard";
import { SdkPendingUserInputCard } from "./SdkPendingUserInputCard";
import { SdkTimeline } from "./SdkTimeline";
import {
    deserializePlanItemRefs,
    matchPlanApprovalsToItems,
    serializePlanItemRefs,
} from "./plan-approval-link";
import { isSessionRunning } from "../timeline/turn-key";
import { cn } from "../utils/cn";

const EMPTY_PENDING_REQUESTS: SdkPendingRequest[] = [];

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
    className,
}: SdkSessionViewProps) {
    const sessionKey = makeSdkSessionKey(backendId, sessionId);
    const activeSessionKeyRef = useRef(sessionKey);
    const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
    const [actionError, setActionError] = useState<string | null>(null);
    const [respondingIds, setRespondingIds] = useState<ReadonlySet<string>>(() => new Set());

    if (prevSessionKey !== sessionKey) {
        setPrevSessionKey(sessionKey);
        setActionError(null);
        setRespondingIds(new Set());
    }

    useEffect(() => {
        activeSessionKeyRef.current = sessionKey;
    }, [sessionKey]);

    const connectionState = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.connectionState ?? "loading",
    );
    const draft = useSdkSessionStore((state) => state.draftsBySession[sessionKey] ?? "");
    const setDraft = useSdkSessionStore((state) => state.setDraft);
    const handleDraftChange = useCallback(
        (nextText: string) => setDraft(sessionKey, nextText),
        [setDraft, sessionKey],
    );
    const subscribeError = useSdkSessionStore((state) => state.sessions[sessionKey]?.error);
    const snapshotMeta = useSdkSessionStore((state) => state.sessions[sessionKey]?.snapshotMeta);
    const pendingRequests = useSdkSessionStore(
        (state) => state.sessions[sessionKey]?.pendingRequests ?? EMPTY_PENDING_REQUESTS,
    );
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
        async (text: string, attachments: string[]) => {
            const targetKey = sessionKey;
            const submittedRevision =
                useSdkSessionStore.getState().draftRevisionsBySession[targetKey] ?? 0;
            setActionError(null);
            try {
                await useSdkSessionStore
                    .getState()
                    .sendPrompt(transport, sessionId, text, attachments);
                useSdkSessionStore.getState().clearDraftIfRevision(targetKey, submittedRevision);
            } catch (err) {
                if (activeSessionKeyRef.current === targetKey) {
                    setActionError(err instanceof Error ? err.message : String(err));
                }
                throw err;
            }
        },
        [sessionKey, transport, sessionId],
    );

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

    const mediaOrigin = media?.origin;
    const attachmentTarget = useMemo<ComposerAttachmentTarget | undefined>(
        () =>
            mediaOrigin === undefined ? undefined : { transport, sessionId, origin: mediaOrigin },
        [transport, sessionId, mediaOrigin],
    );

    const isRunning = isSessionRunning(snapshotMeta);
    const isClosed = snapshotMeta?.state === "closed";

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
                data-sdk-chat-pane=""
                tabIndex={-1}
                className={cn(
                    "bg-card flex h-full min-h-0 min-w-0 flex-1 flex-col outline-none",
                    className,
                )}>
                <SdkTimeline
                    key={`timeline:${sessionKey}`}
                    sessionKey={sessionKey}
                    workspaceRoot={workspaceRoot}
                    hideWorkDetails={hideWorkDetails}
                    linkedPlanApprovals={linkedPlanApprovals}
                    respondingRequestIds={respondingIds}
                    onLoadOlderHistory={handleLoadOlderHistory}
                    onOpenFile={callbacks?.onOpenFile}
                    onOpenDiff={callbacks?.onOpenDiff}
                    onLoadDetail={handleLoadDetail}
                    onRespondPlanApproval={readOnly ? undefined : handleRespondApproval}
                />

                {snapshotMeta?.error ? (
                    <div
                        role="alert"
                        data-testid="sdk-session-error"
                        className="border-destructive/40 bg-destructive/10 text-destructive mx-3 mb-2 rounded-lg border px-3 py-2 text-xs break-words sm:mx-4">
                        {snapshotMeta.error}
                    </div>
                ) : null}

                {actionError ? (
                    <div
                        role="alert"
                        className="border-destructive/40 bg-destructive/10 text-destructive mx-3 mb-2 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs sm:mx-4">
                        <span className="min-w-0 break-words">{actionError}</span>
                        <button
                            type="button"
                            onClick={() => setActionError(null)}
                            className="shrink-0 font-medium underline">
                            Dismiss
                        </button>
                    </div>
                ) : null}

                {dockRequests.length > 0 ? (
                    <div
                        data-testid="sdk-pending-requests-dock"
                        className="border-border/70 bg-card/95 max-h-[45vh] overflow-y-auto border-t px-3 py-2.5 sm:px-4">
                        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5">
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
                        </div>
                    </div>
                ) : null}

                {readOnly ? null : (
                    <SdkComposer
                        key={`composer:${sessionKey}`}
                        isRunning={isRunning}
                        activeTurnId={snapshotMeta?.activeTurnId}
                        disabled={isClosed}
                        config={snapshotMeta?.config}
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
                        placeholder={isClosed ? "Session closed" : "Message the agent…"}
                        value={draft}
                        onValueChange={handleDraftChange}
                        clearDraftOnSend={false}
                        onSendPrompt={handleSendPrompt}
                        onInterrupt={handleInterrupt}
                        onSetConfig={handleSetConfig}
                    />
                )}
            </div>
        </SdkMediaProvider>
    );
});
