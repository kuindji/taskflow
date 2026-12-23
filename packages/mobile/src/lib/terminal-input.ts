// Ported from pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057,
// packages/client-runtime/src/mobileTerminalInput.ts.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

/** `meta` is alt, or cmd on a Mac: a terminal gets the same bytes for both. */
export type TerminalModifier = "ctrl" | "meta";

export interface TerminalKey {
    id: string;
    label: string;
    accessibilityLabel: string;
    /** What the key sends. A key without it is a modifier for the next one. */
    data?: string;
    modifier?: TerminalModifier;
}

const ESC = "\x1b";
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
/** Every control character but tab and the line breaks. */
const UNSAFE_PASTE_BYTES = /[^ -~\u00a0-\uffff\t\n\r]/g;

const CTRL_SYMBOLS: Readonly<Record<string, string>> = {
    "@": "\x00",
    " ": "\x00",
    "[": "\x1b",
    "\\": "\x1c",
    "]": "\x1d",
    "^": "\x1e",
    _: "\x1f",
    "/": "\x1f",
    "?": "\x7f",
    // Terminals send these for digits too, such as Ctrl+6 to switch files in Vim.
    "2": "\x00",
    "3": "\x1b",
    "4": "\x1c",
    "5": "\x1d",
    "6": "\x1e",
    "7": "\x1f",
    "8": "\x7f",
};

function applyCtrl(data: string): string {
    if (/^[a-z]$/i.test(data)) return String.fromCharCode(data.toLowerCase().charCodeAt(0) - 96);
    return CTRL_SYMBOLS[data] ?? data;
}

/** The bytes of a key pressed together with a modifier. */
export function applyModifier(data: string, modifier: TerminalModifier): string {
    if (data.length === 3 && data.startsWith(`${ESC}[`) && "ABCD".includes(data.charAt(2))) {
        return `${ESC}[1;${modifier === "ctrl" ? 5 : 3}${data.charAt(2)}`;
    }
    return modifier === "ctrl" ? applyCtrl(data) : `${ESC}${data}`;
}

/** Whether the keys mean "paste" on the machine, which then takes this device's clipboard. */
export function isPasteChord(data: string, modifier: TerminalModifier, platform: string): boolean {
    return modifier === (platform === "darwin" ? "meta" : "ctrl") && data.toLowerCase() === "v";
}

/** `bracketed`: the app asked for it (DEC mode 2004), so line breaks don't submit the text. */
export function encodeTerminalPaste(text: string, bracketed: boolean): string {
    // Raw-mode apps read a line feed as Ctrl+J.
    const safe = text.replace(UNSAFE_PASTE_BYTES, " ").replace(/\r\n|\n/g, "\r");
    return bracketed ? `${PASTE_START}${safe}${PASTE_END}` : safe;
}

/** The key bar's keys. `platform` is the machine's `process.platform`. */
export function terminalKeys(platform: string): readonly TerminalKey[] {
    const isMac = platform === "darwin";
    return [
        { id: "esc", label: "esc", accessibilityLabel: "Escape", data: ESC },
        { id: "ctrl", label: "ctrl", accessibilityLabel: "Control", modifier: "ctrl" },
        {
            id: "meta",
            label: isMac ? "cmd" : "alt",
            accessibilityLabel: isMac ? "Command" : "Alt",
            modifier: "meta",
        },
        { id: "tab", label: "tab", accessibilityLabel: "Tab", data: "\t" },
        { id: "shift-tab", label: "⇧tab", accessibilityLabel: "Shift Tab", data: `${ESC}[Z` },
        // What Shift+Enter sends on the desktop.
        { id: "newline", label: "⇧⏎", accessibilityLabel: "New line", data: `${ESC}\r` },
        { id: "up", label: "↑", accessibilityLabel: "Up", data: `${ESC}[A` },
        { id: "down", label: "↓", accessibilityLabel: "Down", data: `${ESC}[B` },
        { id: "left", label: "←", accessibilityLabel: "Left", data: `${ESC}[D` },
        { id: "right", label: "→", accessibilityLabel: "Right", data: `${ESC}[C` },
        { id: "tilde", label: "~", accessibilityLabel: "Tilde", data: "~" },
        { id: "pipe", label: "|", accessibilityLabel: "Pipe", data: "|" },
        { id: "slash", label: "/", accessibilityLabel: "Slash", data: "/" },
        { id: "dash", label: "-", accessibilityLabel: "Dash", data: "-" },
    ];
}
