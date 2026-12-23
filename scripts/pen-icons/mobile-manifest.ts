import type { PluginIconName } from "./plugin-drawings";

export interface PenIconEntry {
    name: string;
    folder: "" | "journal" | "taskflow";
}

/** Icons BearingKind doesn't have, drawn from Lucide as pen-icons/vite draws them for the UI. */
export const MOBILE_PLUGIN_ICONS: readonly PluginIconName[] = ["chats"];

export const MOBILE_PEN_ICON_MANIFEST: readonly PenIconEntry[] = [
    // Root ("")
    { name: "arrow", folder: "" },
    { name: "check", folder: "" },
    { name: "chevron", folder: "" },
    { name: "close", folder: "" },
    { name: "help", folder: "" },
    { name: "more", folder: "" },
    { name: "notes", folder: "" },
    { name: "plus", folder: "" },
    { name: "qr", folder: "" },
    { name: "restart", folder: "" },
    { name: "settings", folder: "" },
    { name: "warning", folder: "" },
    // taskflow/
    { name: "agent-antigravity", folder: "taskflow" },
    { name: "agent-claude", folder: "taskflow" },
    { name: "agent-codex", folder: "taskflow" },
    { name: "agent-kimi", folder: "taskflow" },
    { name: "agent-opencode", folder: "taskflow" },
    { name: "agent-pi", folder: "taskflow" },
    { name: "archive", folder: "taskflow" },
    { name: "git-branch", folder: "taskflow" },
    { name: "maximize", folder: "taskflow" },
    { name: "monitor", folder: "taskflow" },
    { name: "search", folder: "taskflow" },
    { name: "stop", folder: "taskflow" },
    { name: "terminal", folder: "taskflow" },
    { name: "wifi-off", folder: "taskflow" },
    // journal/
    { name: "photo-add", folder: "journal" },
];
