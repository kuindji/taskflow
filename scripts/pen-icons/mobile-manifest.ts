import type { PluginIconName } from "./plugin-drawings";

export interface PenIconEntry {
    name: string;
    folder: "" | "journal" | "taskflow";
}

/** Drawn from Lucide exactly as pen-icons/vite draws them for the UI, so both apps show the same icon. */
export const MOBILE_PLUGIN_ICONS: readonly PluginIconName[] = [
    "archive",
    "chats",
    "close",
    "edit",
    "folder-tree",
    "git-branch",
    "help",
    "maximize",
    "monitor",
    "more",
    "notes",
    "plus",
    "search",
    "stop",
    "terminal",
    "warning",
    "wifi-off",
];

export const MOBILE_PEN_ICON_MANIFEST: readonly PenIconEntry[] = [
    // Root ("")
    { name: "arrow", folder: "" },
    { name: "check", folder: "" },
    { name: "chevron", folder: "" },
    { name: "qr", folder: "" },
    { name: "restart", folder: "" },
    { name: "settings", folder: "" },
    // taskflow/
    { name: "agent-antigravity", folder: "taskflow" },
    { name: "agent-claude", folder: "taskflow" },
    { name: "agent-codex", folder: "taskflow" },
    { name: "agent-kimi", folder: "taskflow" },
    { name: "agent-opencode", folder: "taskflow" },
    { name: "agent-pi", folder: "taskflow" },
    // journal/
    { name: "photo-add", folder: "journal" },
];
