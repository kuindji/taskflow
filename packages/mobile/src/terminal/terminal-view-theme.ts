import type { ThemeColors } from "@taskflow/shared";

import type { TerminalViewTheme } from "../native/terminal-view";

/** The machine's terminal colours for the native view. */
export function terminalViewTheme(colors: ThemeColors): TerminalViewTheme {
    const { ansi } = colors;
    return {
        background: colors.background,
        foreground: colors.foreground,
        cursor: colors.cursor,
        palette: [
            ansi.black,
            ansi.red,
            ansi.green,
            ansi.yellow,
            ansi.blue,
            ansi.magenta,
            ansi.cyan,
            ansi.white,
            ansi.brightBlack,
            ansi.brightRed,
            ansi.brightGreen,
            ansi.brightYellow,
            ansi.brightBlue,
            ansi.brightMagenta,
            ansi.brightCyan,
            ansi.brightWhite,
        ],
    };
}
