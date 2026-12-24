import type { ThemeColors } from "@taskflow/shared";

/** Terminal colours that differ only in what a test looks at. */
export function themeColors(background: string): ThemeColors {
    return {
        foreground: "#c0c0c0",
        background,
        cursor: "#ff8000",
        cursorText: "#000000",
        selection: "#333333",
        selectionText: "#ffffff",
        ansi: {
            black: "#000000",
            red: "#cc0000",
            green: "#00cc00",
            yellow: "#cccc00",
            blue: "#0000cc",
            magenta: "#cc00cc",
            cyan: "#00cccc",
            white: "#cccccc",
            brightBlack: "#555555",
            brightRed: "#ff5555",
            brightGreen: "#55ff55",
            brightYellow: "#ffff55",
            brightBlue: "#5555ff",
            brightMagenta: "#ff55ff",
            brightCyan: "#55ffff",
            brightWhite: "#ffffff",
        },
    };
}
