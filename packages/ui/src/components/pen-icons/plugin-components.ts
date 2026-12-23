// The components pen-icons/vite (and, under bun test, the preload) serves for PLUGIN_ICONS, by Taskflow name.
import type { PenIcon } from "pen-icons/types/react";
import LucideArchive from "pen-icons/react/lucide/archive";
import LucideArrowRight from "pen-icons/react/lucide/arrow-right";
import LucideArrowDownToLine from "pen-icons/react/lucide/arrow-down-to-line";
import LucideArrowUpFromLine from "pen-icons/react/lucide/arrow-up-from-line";
import LucideMessageCircleWarning from "pen-icons/react/lucide/message-circle-warning";
import LucideBell from "pen-icons/react/lucide/bell";
import LucideCaseSensitive from "pen-icons/react/lucide/case-sensitive";
import LucideMessageCircle from "pen-icons/react/lucide/message-circle";
import LucideCheck from "pen-icons/react/lucide/check";
import LucideChevronRight from "pen-icons/react/lucide/chevron-right";
import LucideX from "pen-icons/react/lucide/x";
import LucideColumns2 from "pen-icons/react/lucide/columns-2";
import LucideCopy from "pen-icons/react/lucide/copy";
import LucideCalendarClock from "pen-icons/react/lucide/calendar-clock";
import LucideTrash from "pen-icons/react/lucide/trash";
import LucideDiff from "pen-icons/react/lucide/diff";
import LucideDownload from "pen-icons/react/lucide/download";
import LucidePencil from "pen-icons/react/lucide/pencil";
import LucideZap from "pen-icons/react/lucide/zap";
import LucideExternalLink from "pen-icons/react/lucide/external-link";
import LucideEye from "pen-icons/react/lucide/eye";
import LucideFileCode from "pen-icons/react/lucide/file-code";
import LucideFilePlus from "pen-icons/react/lucide/file-plus";
import LucideFileText from "pen-icons/react/lucide/file-text";
import LucideFunnel from "pen-icons/react/lucide/funnel";
import LucideFolderOpen from "pen-icons/react/lucide/folder-open";
import LucideFolderPlus from "pen-icons/react/lucide/folder-plus";
import LucideFolderTree from "pen-icons/react/lucide/folder-tree";
import LucideGauge from "pen-icons/react/lucide/gauge";
import LucideGitBranch from "pen-icons/react/lucide/git-branch";
import LucideGitCommitHorizontal from "pen-icons/react/lucide/git-commit-horizontal";
import LucideGitFork from "pen-icons/react/lucide/git-fork";
import LucideGlobe from "pen-icons/react/lucide/globe";
import LucideCircleQuestionMark from "pen-icons/react/lucide/circle-question-mark";
import LucideHistory from "pen-icons/react/lucide/history";
import LucideInfo from "pen-icons/react/lucide/info";
import LucideMaximize2 from "pen-icons/react/lucide/maximize-2";
import LucideMinus from "pen-icons/react/lucide/minus";
import LucideMonitor from "pen-icons/react/lucide/monitor";
import LucideEllipsis from "pen-icons/react/lucide/ellipsis";
import LucideNotebookText from "pen-icons/react/lucide/notebook-text";
import LucidePalette from "pen-icons/react/lucide/palette";
import LucidePanelRight from "pen-icons/react/lucide/panel-right";
import CustomPinOff from "pen-icons/react/custom/pin-off";
import LucidePin from "pen-icons/react/lucide/pin";
import LucidePlus from "pen-icons/react/lucide/plus";
import LucideGitPullRequestCreateArrow from "pen-icons/react/lucide/git-pull-request-create-arrow";
import LucideRegex from "pen-icons/react/lucide/regex";
import LucideRepeat from "pen-icons/react/lucide/repeat";
import LucideReplace from "pen-icons/react/lucide/replace";
import LucideReplaceAll from "pen-icons/react/lucide/replace-all";
import LucideRotateCcw from "pen-icons/react/lucide/rotate-ccw";
import LucideSearch from "pen-icons/react/lucide/search";
import LucideServer from "pen-icons/react/lucide/server";
import LucideServerOff from "pen-icons/react/lucide/server-off";
import LucideSettings from "pen-icons/react/lucide/settings";
import LucideSkipForward from "pen-icons/react/lucide/skip-forward";
import LucideLoaderCircle from "pen-icons/react/lucide/loader-circle";
import LucideSquare from "pen-icons/react/lucide/square";
import LucideSquareTerminal from "pen-icons/react/lucide/square-terminal";
import LucideArchiveRestore from "pen-icons/react/lucide/archive-restore";
import LucideUndo from "pen-icons/react/lucide/undo";
import LucideTriangleAlert from "pen-icons/react/lucide/triangle-alert";
import LucideWholeWord from "pen-icons/react/lucide/whole-word";
import LucideWifiOff from "pen-icons/react/lucide/wifi-off";
import LucideWorkflow from "pen-icons/react/lucide/workflow";
import type { PLUGIN_ICONS } from "./plugin-icons";

export const PLUGIN_COMPONENTS: Readonly<Record<keyof typeof PLUGIN_ICONS, PenIcon>> = {
    archive: LucideArchive,
    arrow: LucideArrowRight,
    "arrow-down-to-line": LucideArrowDownToLine,
    "arrow-up-from-line": LucideArrowUpFromLine,
    attention: LucideMessageCircleWarning,
    bell: LucideBell,
    "case-sensitive": LucideCaseSensitive,
    chats: LucideMessageCircle,
    check: LucideCheck,
    chevron: LucideChevronRight,
    close: LucideX,
    columns: LucideColumns2,
    copy: LucideCopy,
    "date-time": LucideCalendarClock,
    delete: LucideTrash,
    diff: LucideDiff,
    download: LucideDownload,
    edit: LucidePencil,
    event: LucideZap,
    "external-link": LucideExternalLink,
    eye: LucideEye,
    "file-code": LucideFileCode,
    "file-plus": LucideFilePlus,
    "file-text": LucideFileText,
    filter: LucideFunnel,
    "folder-open": LucideFolderOpen,
    "folder-plus": LucideFolderPlus,
    "folder-tree": LucideFolderTree,
    gauge: LucideGauge,
    "git-branch": LucideGitBranch,
    "git-commit": LucideGitCommitHorizontal,
    "git-fork": LucideGitFork,
    globe: LucideGlobe,
    help: LucideCircleQuestionMark,
    history: LucideHistory,
    info: LucideInfo,
    maximize: LucideMaximize2,
    minus: LucideMinus,
    monitor: LucideMonitor,
    more: LucideEllipsis,
    notes: LucideNotebookText,
    palette: LucidePalette,
    "panel-right": LucidePanelRight,
    "pin-off": CustomPinOff,
    "pin-on": LucidePin,
    plus: LucidePlus,
    "pull-request": LucideGitPullRequestCreateArrow,
    regex: LucideRegex,
    repeat: LucideRepeat,
    replace: LucideReplace,
    "replace-all": LucideReplaceAll,
    reset: LucideRotateCcw,
    search: LucideSearch,
    server: LucideServer,
    "server-off": LucideServerOff,
    settings: LucideSettings,
    skip: LucideSkipForward,
    spinner: LucideLoaderCircle,
    stop: LucideSquare,
    terminal: LucideSquareTerminal,
    unarchive: LucideArchiveRestore,
    undo: LucideUndo,
    warning: LucideTriangleAlert,
    "whole-word": LucideWholeWord,
    "wifi-off": LucideWifiOff,
    workflow: LucideWorkflow,
};
