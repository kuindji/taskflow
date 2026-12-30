import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { isReplyLikeKey } from "@taskflow/shared";
import type { TerminalGrid } from "@taskflow/shared";
import { captureTerminalViewport, getRestoreViewportLine } from "@/lib/terminal-viewport";
import type { TerminalSizing } from "./terminal-grid";

/** Measures the size that fits the terminal's pane. False while the pane has no layout. */
function fitTerminal(fit: FitAddon, sizing: TerminalSizing): boolean {
    const dims = fit.proposeDimensions();
    if (!dims || isNaN(dims.cols) || isNaN(dims.rows) || dims.cols < 2 || dims.rows < 1) {
        return false;
    }
    sizing.setOwn({ cols: dims.cols, rows: dims.rows });
    return true;
}

/** Resizes the terminal and keeps what it is scrolled to. */
function resizeTerminal(term: Terminal, { cols, rows }: TerminalGrid): void {
    if (term.cols === cols && term.rows === rows) return;
    const viewport = captureTerminalViewport(term.buffer.active);
    term.resize(cols, rows);
    term.scrollToLine(getRestoreViewportLine(term.buffer.active, viewport));
    refreshTerminal(term);
}

/** What the terminal sends. `typed`: a key press that has the form of an automatic reply. */
function onTerminalInput(
    term: Terminal,
    listener: (data: string, typed: boolean) => void,
): () => void {
    // xterm reports a key press right before the data it stands for.
    let pressed: string | null = null;
    const onKey = term.onKey(({ key }) => {
        pressed = isReplyLikeKey(key) ? key : null;
    });
    const onData = term.onData((data) => {
        const typed = data === pressed;
        pressed = null;
        listener(data, typed);
    });
    return () => {
        onKey.dispose();
        onData.dispose();
    };
}

function refreshTerminal(term: Terminal): void {
    if (term.rows <= 0) return;
    term.refresh(0, term.rows - 1);
}

/** Draws the terminal again after its font has loaded: until then it measured a fallback. */
function redrawWithLoadedFont(term: Terminal): void {
    const { fontFamily } = term.options;
    // xterm measures only when the option changes.
    term.options.fontFamily = "monospace";
    term.options.fontFamily = fontFamily;
    // Terminals with the same look share the drawn glyphs, new terminals too.
    term.clearTextureAtlas();
    refreshTerminal(term);
}

export { redrawWithLoadedFont, fitTerminal, resizeTerminal, onTerminalInput, refreshTerminal };
