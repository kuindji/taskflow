export type {
    SdkComposerConfigOptions,
    SdkConfigOption,
    SdkSessionHostCallbacks,
    SdkSessionMeta,
    SdkTransport,
} from "./types";

export {
    SDK_ITEM_DETAIL_CHUNK_LIMIT,
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkConnectionState,
    type SdkSessionState,
    type SdkSessionStoreState,
    type SdkSubscribeOptions,
} from "./store/sdk-session-store";

export {
    githubHeadingSlug,
    handleMarkdownFragmentClick,
    normalizeMarkdownFragmentId,
    rehypeHeadingIds,
} from "./markdown/markdownFragments";
export { splitMarkdownBlocks } from "./markdown/markdownStreamBlocks";
export { SdkMarkdown, type SdkMarkdownProps } from "./markdown/SdkMarkdown";

export {
    WorkLogBlock,
    WorkLogButton,
    WorkLogDetails,
    WorkLogList,
    WorkLogRow,
} from "./components/WorkLog";
export { DiffStatLabel, type DiffStatLabelProps } from "./components/DiffStatLabel";
export { CommandOutputPanel, type CommandOutputPanelProps } from "./components/CommandOutputPanel";
export { FileReadResult, type FileReadResultProps } from "./components/FileReadResult";
export { FileSearchResults, type FileSearchResultsProps } from "./components/FileSearchResults";
export {
    SdkToolCallCard,
    type SdkToolCallCardProps,
    type SdkToolItem,
} from "./components/SdkToolCallCard";
export {
    SdkPendingApprovalCard,
    type SdkPendingApprovalCardProps,
} from "./components/SdkPendingApprovalCard";
export {
    SdkPendingUserInputCard,
    type SdkPendingUserInputCardProps,
} from "./components/SdkPendingUserInputCard";
export {
    SdkProposedPlanCard,
    type SdkProposedPlanCardProps,
} from "./components/SdkProposedPlanCard";
export { SdkTimeline, type SdkTimelineProps } from "./components/SdkTimeline";
export { SdkComposer, type SdkComposerProps, type SdkConfigPatch } from "./components/SdkComposer";
export { SdkSessionView, type SdkSessionViewProps } from "./components/SdkSessionView";
