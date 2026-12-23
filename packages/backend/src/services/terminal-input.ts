/** What a piece of typed text did. */
interface TerminalInput {
    /** Something was sent with Enter. */
    isSent: boolean;
    /** The agent may write another conversation from here on. */
    mayLeaveConversation: boolean;
}

/** The slash commands that open another conversation, in any of the agents. */
const LEAVING_COMMANDS = [
    "new",
    "clear",
    "reset",
    "resume",
    "continue",
    "sessions",
    "conversations",
    "chats",
    "switch",
    "fork",
    "branch",
    "side",
    "import",
];

const ESC = "\x1b";
/** An escape sequence, or a single character. */
const KEYS = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|O.|\\r)|[^]`, "gu");
/** Shift+Enter in Taskflow's terminal and Alt+Enter: a new line, nothing is sent. */
const NEW_LINE = "\x1b\r";
/** Enter in the kitty keyboard protocol. */
const KITTY_ENTER = "\x1b[13u";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const ARROWS: ReadonlySet<string> = new Set(["\x1b[A", "\x1b[B", "\x1bOA", "\x1bOB"]);
const CURSOR_KEYS = new RegExp(`^${ESC}(?:O|\\[[0-9;]*)[CDHF]$|^${ESC}\\[[178]~$`);
/** Start and end of the line, one character back and forward. */
const CURSOR_CONTROLS: ReadonlySet<string> = new Set(["\x01", "\x05", "\x02", "\x06"]);
const CTRL_C = "\x03";
const CTRL_U = "\x15";
const CTRL_W = "\x17";
/** OpenCode's leader key; with these it opens a new chat or the list of chats. */
const CTRL_X = "\x18";
const LEADER_LEAVES: ReadonlySet<string> = new Set(["n", "l"]);
const BACKSPACES: ReadonlySet<string> = new Set(["\x7f", "\b"]);

interface LineState {
    pickedFromMenu: boolean;
    /** The cursor was moved within it, so the order of what was typed is unknown. */
    isEdited: boolean;
    /** A slash was in it since. A deletion doesn't end that: it may have taken something else. */
    mayHoldSlash: boolean;
}

/** Agents complete a command from a part of its name, so `/ne` counts as `/new`. */
function isLeavingCommand(
    line: string,
    { pickedFromMenu, isEdited, mayHoldSlash }: LineState,
): boolean {
    if (isEdited) return mayHoldSlash;
    const typed = /^\s*\/(\S*)/.exec(line)?.[1].toLowerCase();
    if (typed === undefined) return false;
    if (pickedFromMenu) return true;
    return LEAVING_COMMANDS.some((command) => {
        let matched = 0;
        for (const letter of command) if (letter === typed[matched]) matched++;
        return matched === typed.length;
    });
}

/**
 * Follows what is typed into one agent's terminal. It sees keys, not the agent's
 * screen, so it says "may" where only the screen could tell.
 */
export function createInputReader(): (data: string) => TerminalInput {
    let line = "";
    let isPasting = false;
    let pickedFromMenu = false;
    let isEdited = false;
    let mayHoldSlash = false;
    let previous = "";

    const clear = () => {
        line = "";
        pickedFromMenu = false;
        isEdited = false;
        mayHoldSlash = false;
    };

    return (data) => {
        const input: TerminalInput = { isSent: false, mayLeaveConversation: false };
        for (const [key] of data.matchAll(KEYS)) {
            if (key === PASTE_START) isPasting = true;
            else if (key === PASTE_END) isPasting = false;
            else if (isPasting) line += key;
            else if (key === NEW_LINE) line += "\n";
            else if (key === "\r" || key === KITTY_ENTER) {
                input.isSent = true;
                if (isLeavingCommand(line, { pickedFromMenu, isEdited, mayHoldSlash }))
                    input.mayLeaveConversation = true;
                clear();
            } else if (previous === CTRL_X) {
                if (LEADER_LEAVES.has(key)) input.mayLeaveConversation = true;
            } else if (key === CTRL_C || key === CTRL_U) clear();
            else if (key === CTRL_W) line = line.replace(/\S*\s*$/, "");
            else if (BACKSPACES.has(key)) line = line.slice(0, -1);
            else if (ARROWS.has(key)) pickedFromMenu ||= line.trimStart().startsWith("/");
            else if (CURSOR_CONTROLS.has(key) || CURSOR_KEYS.test(key)) isEdited ||= line !== "";
            else if (key >= " " && !key.startsWith(ESC)) line += key;
            if (isEdited && line.includes("/")) mayHoldSlash = true;
            previous = key;
        }
        return input;
    };
}
