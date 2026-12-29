import type { MarkdownWidth } from "./types/settings";
import type { EditorInfo } from "./types/system";

/**
 * Bumped only when a protocol change is NOT backward compatible. A client
 * refuses to attach to a backend reporting a different value, so a bump breaks
 * cross-machine attachment until both sides update. Do not bump for additive
 * changes.
 */
export const PROTOCOL_VERSION = 3;
/**
 * The subset of the protocol the phone app uses. Bump `MOBILE_PROTOCOL_VERSION` when that
 * subset changes; raise `MOBILE_PROTOCOL_MIN_SUPPORTED` only when older apps stop working.
 */
export const MOBILE_PROTOCOL_VERSION = 1;
export const MOBILE_PROTOCOL_MIN_SUPPORTED = 1;
// Task deletion waits for worktree cleanup.
export const TASK_DELETE_TIMEOUT_MS = 300_000;
/** Credentials are invalid, revoked, or expired: the client must pair again. */
export const WS_CLOSE_UNAUTHORIZED = 4401;
/** Access is temporarily unavailable (restart, Tailscale off): credentials stay valid. */
export const WS_CLOSE_SERVICE_RESTART = 1012;
export const DEFAULT_TAILSCALE_SERVE_PORT = 443;
/**
 * Set to "1" by the desktop app on the backend it spawns. Only such a backend
 * may change its data folder: it exits with BACKEND_RESTART_EXIT_CODE and the
 * app relaunches, so every store reopens on the new folder.
 */
export const BACKEND_RESTARTABLE_ENV = "TASKFLOW_RESTARTABLE";
export const BACKEND_RESTART_EXIT_CODE = 75;
/** Most commits one `GIT_LOG` read returns; larger limits are clamped. */
export const GIT_LOG_MAX_LIMIT = 500;

/** LAN discovery. TTL 1 keeps announcements on the local subnet. */
export const DISCOVERY_GROUP = "239.255.42.98";
export const DISCOVERY_PORT = 47654;
export const DISCOVERY_TTL = 1;
export const ANNOUNCE_INTERVAL_MS = 5_000;
export const DISCOVERY_STALE_AFTER_MS = 15_000;
/** How often multicast memberships are reconciled against the machine's
 *  interfaces: cheap polling instead of per-platform link-state watching. */
export const MEMBERSHIP_REFRESH_MS = 30_000;
/** Datagrams larger than this are rejected without parsing. */
export const DISCOVERY_MAX_DATAGRAM_BYTES = 1_024;
/**
 * Longest `network.displayName` that may reach a beacon.
 *
 * Without a bound this field is the one piece of an announcement a user can
 * make arbitrarily long, and `parseDatagram` drops anything over
 * `DISCOVERY_MAX_DATAGRAM_BYTES` **before** parsing — so a pasted paragraph in
 * Settings → "Name on the network" does not produce an error anywhere. The
 * backend keeps serving, keeps announcing, and simply stops being parseable:
 * the machine vanishes from every other client's menu with nothing logged on
 * either side.
 *
 * 64 is well past any real machine name and leaves the rest of the payload —
 * hostname, instance id, backend uid, app version, os, port — several hundred
 * bytes of room inside a 1 KiB datagram.
 */
export const DISCOVERY_MAX_DISPLAY_NAME = 64;
/**
 * Most backends one listener tracks at once. The LAN is untrusted: without a
 * bound, a burst of announcements under distinct hostnames grows the table
 * until entries go stale, and every datagram copies the whole table into
 * `onChange`. Newcomers past the cap are ignored; known entries keep refreshing.
 */
export const DISCOVERY_MAX_BACKENDS = 64;

/** Chat media limits. See docs/superpowers/plans/2026-12-18-chat-media/00-design.md → Limits. */
export const MEDIA_LIMITS = {
    urlTtlMs: 3_600_000,
    urlRefreshMs: 1_800_000,
    uploadTtlMs: 600_000,
    maxOutputImages: 8,
    maxImageBytes: 10 * 1024 * 1024,
    maxAttachments: 10,
    maxAttachmentBytes: 3.75 * 1024 * 1024,
    maxAttachmentBytesPerMessage: 20 * 1024 * 1024,
    pendingSweepMs: 86_400_000,
    maxToolImageBytesPerItem: 32 * 1024 * 1024,
    maxPendingPerSession: 20,
    maxPendingBytesPerSession: 100 * 1024 * 1024,
    storeBudgetBytes: 1024 * 1024 * 1024,
} as const;

/** Image types every agent accepts in a prompt. */
export const SENDABLE_IMAGE_MIME_TYPES = [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
] as const;

// WebSocket message types
export const MSG = {
    // Projects
    PROJECT_LIST: "project:list",
    PROJECT_ADD: "project:add",
    PROJECT_REMOVE: "project:remove",
    PROJECT_UPDATE: "project:update",
    PROJECT_FORK: "project:fork",
    PROJECT_CREATED: "project:created",
    PROJECT_REMOVED: "project:removed",
    PROJECT_UPDATED: "project:updated",
    PROJECT_REORDER: "project:reorder",
    PROJECT_REORDERED: "project:reordered",

    // Tasks
    TASK_LIST: "task:list",
    TASK_CREATE: "task:create",
    TASK_UPDATE: "task:update",
    TASK_CREATED: "task:created",
    TASK_UPDATED: "task:updated",
    TASK_ARCHIVE: "task:archive",
    TASK_UNARCHIVE: "task:unarchive",
    TASK_LIST_ARCHIVED: "task:list-archived",
    TASK_DELETE: "task:delete",
    TASK_DELETED: "task:deleted",
    TASK_LOG_LIST: "task:log-list",
    TASK_LOG_ADDED: "task:log-added",
    TASK_DISABLE_FAILED_WORKTREE: "task:disable-failed-worktree",

    // Attributes
    ATTR_CREATE: "attr:create",
    ATTR_UPDATE: "attr:update",
    ATTR_DELETE: "attr:delete",

    // Sessions
    SESSION_CREATE: "session:create",
    SESSION_RESUME: "session:resume",
    SESSION_CLOSE: "session:close",
    SESSION_RENAME: "session:rename",
    SESSION_SET_NOTIFICATIONS: "session:set-notifications",
    SESSION_MOVE: "session:move",
    SESSION_INPUT: "session:input",
    SESSION_STATUS: "session:status",
    SESSION_EXITED: "session:exited",
    SHELLS_LIST: "shells:list",
    SCRIPTS_LIST: "scripts:list",
    RUNTIMES_LIST: "runtimes:list",
    AGENTS_LIST: "agents:list",
    AGENT_COMMANDS_LIST: "agent-commands:list",
    CODEX_MODELS: "codex:models",
    OPENCODE_MODELS: "opencode:models",
    PI_MODELS: "pi:models",
    KIMI_MODELS: "kimi:models",
    ANTIGRAVITY_MODELS: "antigravity:models",

    // Terminal
    TERMINAL_OUTPUT: "terminal:output",
    TERMINAL_RESYNC: "terminal:resync",
    TERMINAL_RESIZE: "terminal:resize",
    TERMINAL_ATTACH: "terminal:attach",
    TERMINAL_DETACH: "terminal:detach",
    TERMINAL_GRID: "terminal:grid",
    SESSION_HISTORY: "session:history",
    SESSION_SNAPSHOT: "session:snapshot",

    // SDK Sessions
    SDK_SESSION_SUBSCRIBE: "sdk-session:subscribe",
    SDK_SESSION_UNSUBSCRIBE: "sdk-session:unsubscribe",
    SDK_SESSION_RESYNC: "sdk-session:resync",
    SDK_SESSION_HISTORY_PAGE: "sdk-session:history-page",
    /** Read-only persisted transcript of a non-live (interrupted) SDK session. */
    SDK_SESSION_TRANSCRIPT: "sdk-session:transcript",
    SDK_SESSION_PROMPT: "sdk-session:prompt",
    SDK_SESSION_INTERRUPT: "sdk-session:interrupt",
    /** The client is showing the session: mark its unseen outcome seen. */
    SDK_SESSION_VISIT: "sdk-session:visit",
    SDK_SESSION_RESPOND_REQUEST: "sdk-session:respond-request",
    SDK_SESSION_ANSWER_SECRET: "sdk-session:answer-secret",
    SDK_SESSION_SET_CONFIG: "sdk-session:set-config",
    SDK_SESSION_ITEM_DETAIL: "sdk-session:item-detail",
    SDK_SESSION_FILE_PREVIEW: "sdk-session:file-preview",
    /** The commands and skills a live session's agent can run right now. */
    SDK_SESSION_STARTERS: "sdk-session:starters",
    SDK_SESSION_COMMANDS: "sdk-session:commands",
    SDK_SESSION_EVENT: "sdk-session:event",
    SDK_SESSION_QUEUE_CHANGED: "sdk-session:queue-changed",
    SDK_SESSION_QUEUE_EDIT: "sdk-session:queue-edit",
    SDK_SESSION_QUEUE_REMOVE: "sdk-session:queue-remove",
    SDK_SESSION_QUEUE_REORDER: "sdk-session:queue-reorder",
    SDK_SESSION_QUEUE_RESUME: "sdk-session:queue-resume",
    SDK_SESSION_QUEUE_PROMOTE: "sdk-session:queue-promote",
    SDK_PENDING_REQUESTS_CHANGED: "sdk-session:pending-requests-changed",
    /** How many chats a broadcast would reach now. */
    SDK_BROADCAST_TARGETS: "sdk-session:broadcast-targets",
    /** One message of the owner to every running chat they can see. */
    SDK_BROADCAST: "sdk-session:broadcast",

    // Closed chats (the history of a task or project)
    CLOSED_CHAT_LIST: "closed-chat:list",
    CLOSED_CHAT_RESTORE: "closed-chat:restore",
    CLOSED_CHAT_DELETE: "closed-chat:delete",
    CLOSED_CHATS_CHANGED: "closed-chat:changed",

    // Unsent chat text, kept by the backend
    CHAT_DRAFT_LIST: "chat-draft:list",
    CHAT_DRAFT_SAVE: "chat-draft:save",
    /** The owner left the chat with this text in it. */
    CHAT_DRAFT_LEAVE: "chat-draft:leave",
    CHAT_DRAFT_CHANGED: "chat-draft:changed",

    // Chat media (session-scoped: `sessionId` at the top of the payload)
    MEDIA_URL_CREATE: "media:url-create",
    ATTACHMENT_UPLOAD_CREATE: "media:attachment-upload-create",
    ATTACHMENT_DISCARD: "media:attachment-discard",
    SDK_PENDING_REQUESTS_LIST: "sdk-session:pending-requests-list",

    // Files
    FILE_TREE: "file:tree",
    FILE_LIST_DIR: "file:list-dir",
    FILE_READ: "file:read",
    FILE_WRITE: "file:write",
    /** Creates an empty file; refuses a name that is taken, where FILE_WRITE would overwrite it. */
    FILE_CREATE: "file:create",
    FILE_CHANGED: "file:changed",
    FILE_WATCH: "file:watch",
    FILE_UNWATCH: "file:unwatch",
    FILE_STAT: "file:stat",
    FILE_RENAME: "file:rename",
    FILE_DELETE_FILE: "file:delete",
    FILE_MKDIR: "file:mkdir",
    FILE_OPEN_EXTERNAL: "file:open-external",

    // Wiki
    WIKI_INDEX: "wiki:index",
    WIKI_INDEX_CHANGED: "wiki:index-changed",
    WIKI_OBSIDIAN_STATE: "wiki:obsidian-state",
    FILE_REVEAL: "file:reveal",

    // TypeScript resolution
    TS_RESOLVE_TSCONFIG: "ts:resolve-tsconfig",
    TS_RESOLVE_IMPORT: "ts:resolve-import",

    // Search
    SEARCH_QUERY: "search:query",
    SEARCH_CANCEL: "search:cancel",
    SEARCH_REPLACE: "search:replace",
    SEARCH_REPLACE_ALL: "search:replace-all",

    // Git
    GIT_STATUS: "git:status",
    GIT_DIFF: "git:diff",
    GIT_DIFF_FILE: "git:diff-file",
    GIT_DIFF_FILE_CONTENT: "git:diff-file-content",
    GIT_REVERT_FILE: "git:revert-file",
    GIT_STAGE: "git:stage",
    GIT_UNSTAGE: "git:unstage",
    GIT_WORKTREE_CREATE: "git:worktree-create",
    GIT_REPO_REFS: "git:repo-refs",
    GIT_REPO_REFS_CHANGED: "git:repo-refs-changed",
    GIT_BRANCHES: "git:branches",
    GIT_BRANCH_STATES: "git:branch-states",
    GIT_BRANCH_DELETE_PREVIEW: "git:branch-delete-preview",
    GIT_BRANCH_DELETE: "git:branch-delete",
    GIT_COMMIT: "git:commit",
    GIT_PULL: "git:pull",
    GIT_FETCH: "git:fetch",
    GIT_PUSH: "git:push",
    GIT_GENERATE_COMMIT_MSG: "git:generate-commit-msg",
    GIT_CREATE_PR: "git:create-pr",
    GIT_CHECK_PR: "git:check-pr",
    GIT_LOG: "git:log",
    GIT_COMMIT_FILES: "git:commit-files",
    GIT_COMMIT_DIFF_FILE: "git:commit-diff-file",
    GIT_CHANGE_STATS: "git:change-stats",

    // Flow definitions
    FLOW_DEFINITIONS_LIST: "flow:definitions-list",
    FLOW_ACTIONS_LIST: "flow:actions-list",
    FLOW_DEFINITION_SAVE: "flow:definition-save",
    FLOW_ACTION_SAVE: "flow:action-save",
    FLOW_DEFINITION_DELETE: "flow:definition-delete",
    FLOW_ACTION_DELETE: "flow:action-delete",

    // Built-in actions
    BUILTIN_ACTIONS_LIST: "builtin-action:list",
    BUILTIN_ACTION_SAVE: "builtin-action:save",
    BUILTIN_ACTION_RESET: "builtin-action:reset",

    // Flow execution
    FLOW_START: "flow:start",
    FLOW_STOP: "flow:stop",
    FLOW_PAUSE: "flow:pause",
    FLOW_RESUME: "flow:resume",
    FLOW_SKIP_ACTION: "flow:skip-action",
    FLOW_JUMP_TO_ACTION: "flow:jump-to-action",
    FLOW_RUN_GET: "flow:run-get",
    FLOW_RUNS_LIST: "flow:runs-list",
    FLOW_RUN_UPDATED: "flow:run-updated",

    // Schedules
    SCHEDULE_LIST: "schedule:list",
    SCHEDULE_CREATE: "schedule:create",
    SCHEDULE_UPDATE: "schedule:update",
    SCHEDULE_DELETE: "schedule:delete",
    SCHEDULE_TRIGGER: "schedule:trigger",
    SCHEDULE_UPDATED: "schedule:updated",
    SCHEDULE_DELETED: "schedule:deleted",

    // Browser
    BROWSER_TABS_LIST: "browser:tabs:list",
    BROWSER_TAB_OPEN: "browser:tab:open",
    BROWSER_TAB_CLOSE: "browser:tab:close",

    // Simulators
    SIM_TABS_LIST: "sim:tabs:list",
    SIM_TAB_CLOSE: "sim:tab:close",

    // Settings
    SETTINGS_GET: "settings:get",
    SETTINGS_UPDATE: "settings:update",
    SETTINGS_UPDATED: "settings:updated",
    SETTINGS_GET_DATA_DIR: "settings:get-data-dir",
    SETTINGS_UPDATE_DATA_DIR: "settings:update-data-dir",

    // Themes
    THEMES_LIST: "theme:list",
    THEME_IMPORT_SCAN: "theme:import-scan",
    THEME_IMPORT: "theme:import",
    THEME_IMPORT_FILE: "theme:import-file",

    THEME_DELETE: "theme:delete",

    // Notifications
    NOTIFICATION_LIST: "notification:list",
    NOTIFICATION_CREATED: "notification:created",
    NOTIFICATION_UPDATED: "notification:updated",
    NOTIFICATION_DELETED: "notification:deleted",

    // Dev servers
    DEV_SERVER_LIST: "devserver:list",
    DEV_SERVER_STOP: "devserver:stop",

    // Agent CLI updates
    PROVIDER_UPDATES_LIST: "provider-updates:list",
    PROVIDER_UPDATE: "provider-updates:update",
    CLAUDE_SDK_INFO: "claude:sdk-info",

    // Usage limits
    USAGE_LIMITS_GET: "usage-limits:get",

    // Master workspace
    MASTER_SESSIONS_LIST: "master:sessions-list",

    // Remote Agent
    REMOTE_AGENT_START: "remote-agent:start",
    REMOTE_AGENT_STOP: "remote-agent:stop",
    REMOTE_AGENT_STATUS: "remote-agent:status",
    REMOTE_AGENT_STATUS_CHANGED: "remote-agent:status-changed",

    // Connectivity
    CONNECTIVITY_STATUS: "connectivity:status",
    CONNECTIVITY_RECHECK: "connectivity:recheck",
    CONNECTIVITY_STATUS_CHANGED: "connectivity:status-changed",

    // Mobile access & pairing
    MOBILE_STATUS: "mobile:status",
    MOBILE_STATUS_CHANGED: "mobile:status-changed",
    MOBILE_PAIR_CREATE: "mobile:pair-create",
    MOBILE_DEVICES_LIST: "mobile:devices-list",
    MOBILE_DEVICE_REVOKE: "mobile:device-revoke",
    MOBILE_DEVICES_REVOKE_ALL: "mobile:devices-revoke-all",
    MOBILE_PUSH_REGISTER: "mobile:push-register",
    PUSH_KEY_STATUS: "push-key:status",
    PUSH_KEY_SET: "push-key:set",
    PUSH_KEY_REMOVE: "push-key:remove",
    PUSH_TEST: "push-key:test",

    // System
    SYSTEM_INFO: "system:info",
    SYSTEM_CLIENTS: "system:clients",
} as const;

export const DEFAULT_THEME_ID = "baby-sleep";

export const DEFAULT_GENERAL_FONT_FAMILY = '"CaskaydiaCove Nerd Font Mono", monospace';
export const DEFAULT_GENERAL_FONT_SIZE = 13;

/** The SDK chat starts in the workspace font, at the 14px its body text always had. */
export const DEFAULT_CHAT_FONT_FAMILY = DEFAULT_GENERAL_FONT_FAMILY;
export const DEFAULT_CHAT_FONT_SIZE = 14;
export const DEFAULT_CHAT_HIDE_WORK_DETAILS = false;
export const DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR = "steer" as const;
/** Maximum queued follow-up prompts per SDK session. */
export const SDK_MAX_QUEUED_PROMPTS = 20;
/** Maximum serialized byte size of queued prompts per SDK session (fits inside live & snapshot budgets). */
export const SDK_MAX_QUEUE_BYTES = 128 * 1024;

export const DEFAULT_TERMINAL_FONT_FAMILY =
    '"CaskaydiaCove Nerd Font Mono", "SFMono-Regular", Menlo, Monaco, Consolas, "Liberation Mono", monospace';
export const DEFAULT_TERMINAL_FONT_SIZE = 18;
export const DEFAULT_TERMINAL_SHELL = "system";

/** Terminal editors Taskflow knows how to launch. A TUI runs them on its own
 *  machine, so it checks its own PATH against this list. */
export const INTERNAL_EDITORS: readonly EditorInfo[] = [
    { id: "nvim", name: "Neovim", command: "nvim", type: "internal", lineFlag: "+{line}" },
    { id: "vim", name: "Vim", command: "vim", type: "internal", lineFlag: "+{line}" },
    { id: "nano", name: "Nano", command: "nano", type: "internal", lineFlag: "+{line}" },
    { id: "vi", name: "Vi", command: "vi", type: "internal", lineFlag: "+{line}" },
    { id: "helix", name: "Helix", command: "hx", type: "internal", lineFlag: "{file}:{line}" },
    { id: "micro", name: "Micro", command: "micro", type: "internal", lineFlag: "+{line}" },
    {
        id: "emacs",
        name: "Emacs",
        command: "emacs",
        type: "internal",
        lineFlag: "+{line}",
        extraArgs: ["-nw"],
    },
];

export const DEFAULT_EDITOR_FONT_FAMILY =
    '"JetBrainsMono Nerd Font", "JetBrains Mono", Menlo, Monaco, monospace';
export const DEFAULT_EDITOR_FONT_SIZE = 18;
export const DEFAULT_EDITOR_WORD_WRAP = true;

export const DEFAULT_EDITOR_MARKDOWN_WIDTH: MarkdownWidth = "medium";

export const ALL_MARKDOWN_WIDTHS: readonly MarkdownWidth[] = ["narrow", "medium", "wide", "full"];

export const MARKDOWN_WIDTH_LABELS: Record<MarkdownWidth, string> = {
    narrow: "Narrow",
    medium: "Medium",
    wide: "Wide",
    full: "Full width",
};

/**
 * Reading measure for markdown prose. 74ch is the default: at 88ch the long
 * bullets in real wiki content start orphaning two or three words onto a
 * second line, which is the specific failure this caps.
 */
export function markdownWidthCss(width: MarkdownWidth): string {
    switch (width) {
        case "narrow":
            return "62ch";
        case "medium":
            return "74ch";
        case "wide":
            return "88ch";
        case "full":
            return "none";
    }
}

/** Shared scrollback line count — must match between frontend xterm and backend headless xterm. */
export const TERMINAL_SCROLLBACK = 50_000;

// NOTE: Config paths (CONFIG_DIR, PROJECTS_FILE, etc.) live in
// packages/backend/src/config.ts — not here, because process.env.HOME
// is unavailable in the browser renderer.
