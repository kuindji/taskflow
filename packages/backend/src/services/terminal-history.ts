import { Terminal } from "@xterm/headless";
import { SerializeAddon } from "@xterm/addon-serialize";
import { TERMINAL_SCROLLBACK } from "@taskflow/shared";
import type { SessionHistoryResponse, TerminalGrid } from "@taskflow/shared";

/** One line of a terminal's log. */
export interface TerminalHistoryEntry {
    data: string;
    sequence: number;
    /** The size it was printed at. Absent in logs from before it was recorded. */
    grid?: TerminalGrid;
    /** A new process starts here. */
    restart?: true;
}

const UNKNOWN_GRID: TerminalGrid = { cols: 120, rows: 40 };
/** How the serializer goes from the normal buffer to the alternate one. */
const ENTER_ALTERNATE = "\x1b[?1049h\x1b[H";

interface Screen {
    terminal: Terminal;
    serializer: SerializeAddon;
}

function openScreen({ cols, rows }: TerminalGrid): Screen {
    const terminal = new Terminal({
        cols,
        rows,
        scrollback: TERMINAL_SCROLLBACK,
        allowProposedApi: true,
    });
    const serializer = new SerializeAddon();
    terminal.loadAddon(serializer);
    return { terminal, serializer };
}

function lastSequenceOf(entries: readonly TerminalHistoryEntry[]): number {
    return entries.reduce((last, { sequence }) => Math.max(last, sequence), 0);
}

/** Resolves once it is parsed. */
function write({ terminal }: Screen, data: string): Promise<void> {
    return new Promise((resolve) => terminal.write(data, resolve));
}

/**
 * Puts the cursor on an empty line below everything on the screen. Where it stands, xterm
 * cuts a line that gets too long instead of wrapping it.
 */
async function startFreshLine(screen: Screen): Promise<void> {
    const { rows, buffer } = screen.terminal;
    const { active } = buffer;
    let last = rows;
    while (last > 0 && !active.getLine(active.baseY + last - 1)?.translateToString(true)) last--;
    // Without a scroll region, origin mode or colours, which would all change what follows.
    const next = last > 0 ? `\x1b[${String(last)};1H\r\n` : "\x1b[H";
    await write(screen, `\x1b[r\x1b[?6l\x1b[m${next}\x1b[J`);
}

/** Moves what a full-screen app shows to the normal buffer, which is the one that wraps. */
async function leaveAlternate(screen: Screen): Promise<Screen> {
    if (screen.terminal.buffer.active.type !== "alternate") return screen;
    const text = screen.serializer.serialize({ excludeModes: true });
    const start = text.lastIndexOf(ENTER_ALTERNATE);
    const normal = openScreen(screen.terminal);
    await write(normal, text.slice(0, start));
    await startFreshLine(normal);
    await write(normal, text.slice(start + ENTER_ALTERNATE.length));
    return normal;
}

/** The screen as plain lines at another size, the cursor below them. Resizes it. */
async function toPlainLines(
    screen: Screen,
    { cols, rows }: TerminalGrid,
    scrollback: number,
): Promise<string> {
    const plain = await leaveAlternate(screen);
    try {
        await startFreshLine(plain);
        plain.terminal.resize(cols, rows);
        return plain.serializer.serialize({ scrollback, excludeModes: true });
    } finally {
        if (plain !== screen) plain.terminal.dispose();
    }
}

/** Where output is readable again after a cut: past a line break or BEL, or at an escape. */
function firstCleanIndex(data: string): number | undefined {
    for (let index = 0; index < data.length; index++) {
        if (data[index] === "\x1b") return index;
        if (data.startsWith("\r\n", index)) return index + 2;
        if ("\r\n\x07".includes(data[index])) return index + 1;
    }
    return undefined;
}

/** Only the end of a long log is kept, so it can begin inside a control sequence. */
function dropCutStart(entries: readonly TerminalHistoryEntry[]): readonly TerminalHistoryEntry[] {
    if (entries.length === 0 || entries[0].sequence === 1) return entries;
    for (const [index, entry] of entries.entries()) {
        if (entry.restart) return entries.slice(index);
        const start = firstCleanIndex(entry.data);
        if (start === undefined) continue;
        return [{ ...entry, data: entry.data.slice(start) }, ...entries.slice(index + 1)];
    }
    return entries;
}

/** The output as it was printed. */
export function joinTerminalHistory(
    entries: readonly TerminalHistoryEntry[],
): SessionHistoryResponse {
    return {
        data: entries.map(({ data }) => data).join(""),
        lastSequence: lastSequenceOf(entries),
    };
}

/** For reading only: full-screen apps come out as plain lines, so live output can't continue on it. */
export async function renderTerminalHistory(
    entries: readonly TerminalHistoryEntry[],
    fit: TerminalGrid,
    options: { scrollback: number },
): Promise<SessionHistoryResponse> {
    let screen = openScreen(entries[0]?.grid ?? UNKNOWN_GRID);
    // Written in one piece as long as the size stays, because each write takes a turn.
    let pending = "";
    const flush = async () => {
        await write(screen, pending);
        pending = "";
    };
    try {
        for (const { data, grid = UNKNOWN_GRID, restart } of dropCutStart(entries)) {
            const { terminal } = screen;
            if (restart) {
                // As the new process's terminal did.
                await flush();
                pending = await toPlainLines(screen, grid, TERMINAL_SCROLLBACK);
                terminal.dispose();
                screen = openScreen(grid);
            } else if (grid.cols !== terminal.cols || grid.rows !== terminal.rows) {
                await flush();
                terminal.resize(grid.cols, grid.rows);
            }
            pending += data;
        }
        await flush();
        const data = await toPlainLines(screen, fit, options.scrollback);
        return { data, lastSequence: lastSequenceOf(entries) };
    } finally {
        screen.terminal.dispose();
    }
}
