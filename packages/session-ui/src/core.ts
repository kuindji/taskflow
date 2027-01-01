// DOM-free part of the session UI: the session store, its transport types and the timeline
// helpers. React Native imports this entry, so keep components, DOM libraries and styles out of it.
export type {
    SdkComposerConfigOptions,
    SdkConfigOption,
    SdkSessionHostCallbacks,
    SdkSessionMedia,
    SdkSessionMeta,
    SdkTransport,
} from "./types";

export {
    SDK_ITEM_DETAIL_CHUNK_LIMIT,
    draftTypedSince,
    makeSdkSessionKey,
    parseSdkSessionKey,
    useSdkSessionStore,
    type SdkConnectionState,
    type SdkSessionState,
    type SdkSessionStoreState,
    type SdkSentMessage,
    type SdkStoredDrafts,
    type SdkSubmittedDraft,
    type SdkSubscribeOptions,
} from "./store/sdk-session-store";

export { useChatImages } from "./media/use-chat-images";

export { useChatStarters } from "./store/use-chat-starters";

export { hasOwnMessage, recallableMessages } from "./store/recall";

export { createDraftSync, type DraftSync } from "./store/draft-sync";

export { caretAfterMerge, type DraftSyncRecord } from "./store/draft-merge";

export {
    changedKeys,
    isDraftSyncRecord,
    isUrgentToStore,
    isWorthStoring,
} from "./store/stored-draft";

export { createShownChats } from "./store/shown-chats";

export {
    outcomeOf,
    useArrivedDraft,
    useDraftNeedsOlderPage,
    useOlderPages,
    useQueueKnown,
} from "./store/lost-answer";

export {
    applySlashPick,
    buildSlashMenu,
    slashQuery,
    type SlashMenuRow,
} from "./commands/slash-menu";

export { useBroadcast } from "./broadcast/use-broadcast";

export { splitMarkdownBlocks } from "./markdown/markdownStreamBlocks";

export {
    FORCE_STOP_AFTER_MS,
    buildTimelineSegments,
    describeWorkItemPreview,
    findFoldedNoteIds,
    isItemActive,
    isWorkLogKind,
    shouldShowMinimalWorkingIndicator,
    summarizeWorkGroup,
    workGroupCountLabels,
    type TimelineSegment,
} from "./timeline/segments";

export { matchPlanApprovalsToItems, type PlanItemRef } from "./components/plan-approval-link";

export {
    buildSubmittedAnswer,
    resolveUserInputAnswers,
    showsFreeText,
    type QuestionDraft,
} from "./requests/user-input-answers";

export { DECISION_LABELS, splitApprovalOptions } from "./requests/approval-options";

export { detailMayClip } from "./requests/approval-detail";

export {
    approvalText,
    LISTED_APPROVAL_LINES,
    useApprovalAnswer,
    useSettledList,
} from "./requests/listed-approval";

export {
    initialPanelState,
    panelEntryId,
    panelFormKey,
    panelRequestHeading,
    panelRequestId,
    REQUEST_ICON_PATHS,
    requestsForPanel,
    withOpenRequest,
    withoutPanelEntry,
    withPanelRequests,
    type PanelRequest,
} from "./requests/request-panel";

export { REVEAL_CLOSE, REVEAL_OPEN } from "./utils/reveal-timing";

export {
    SECRET_ACCESS_LABEL,
    SECRET_ACCESS_NOTE,
    SECRET_UNCONFIRMED_TEXT,
    secretAnswerRow,
    secretCardKey,
    secretRequestOutcome,
    secretSaveReply,
    typedSecret,
    type SecretDraft,
} from "./requests/secret-requests";

export { useToday } from "./utils/use-today";

export { isSessionRunning, sessionTurnKey } from "./timeline/turn-key";

export { steerLabel } from "./timeline/steer-label";

export {
    createMediaUrlCache,
    type MediaUrlCache,
    type MediaUrlState,
} from "./media/media-url-cache";

export {
    canSendPrompt,
    createAttachmentDrafts,
    uploadErrorMessage,
    type AttachmentDraft,
    type UploadFn,
} from "./media/attachment-drafts";

export {
    ATTACHMENT_JPEG_QUALITY,
    attachmentFileName,
    downscaledSize,
} from "./media/downscale-size";

export {
    galleryAt,
    localMediaItem,
    markdownImageSources,
    mediaItemFromDestination,
    mediaItemFromFilePath,
    messageMediaItems,
    type MediaItem,
} from "./media/media-items";

export { collageCellFrame, fitImageBox, loneImageFrameSize } from "./media/lone-image-frame";

export {
    collectWorkGroupMedia,
    collectWorkGroupRenders,
    viewedImageItem,
    type WorkGroupMedia,
} from "./media/work-group-media";

export {
    SessionMediaContext,
    useMediaUrl,
    useSessionMedia,
    type SessionMedia,
} from "./media/media-context";

export { acquireMediaUrlCache } from "./media/shared-media-cache";

export { useMediaItemUrl } from "./media/media-item-url";

export { recoverHtmlRenderUrl, type FrozenHtmlRenderUrl } from "./html-render/recover-url";

export {
    ANTIGRAVITY_MODE_LABELS,
    CLAUDE_MODEL_OPTIONS,
    CLAUDE_PERMISSION_LABELS,
    CODEX_APPROVAL_LABELS,
    CODEX_SANDBOX_LABELS,
    KIMI_PERMISSION_LABELS,
    agentNeedsDynamicModels,
    buildComposerConfigOptions,
    buildPermissionConfigPatch,
    capitalizeLabel,
    ensureConfigOptionPresent,
    fetchAgentModels,
    getInstalledSdkAgents,
    resolvePermissionFieldValue,
    type BuildComposerConfigOpts,
    type FetchAgentModelsResult,
    type SdkPermissionField,
} from "./config/agent-options";

export {
    CHAT_NOTIFICATION_OPTIONS,
    chatNotificationsFromOption,
    chatNotificationsToOption,
} from "./config/chat-notifications";

export {
    clearAgentModelsCache,
    useSdkComposerConfigOptions,
    type UseSdkComposerConfigOptionsInput,
    type UseSdkComposerConfigOptionsResult,
} from "./config/use-composer-config-options";
