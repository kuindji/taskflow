import type { AnsiColors } from "@taskflow/shared";

type AnsiColorName = keyof AnsiColors;

export interface AnsiSpan {
    text: string;
    fg: AnsiColorName | null;
    bold: boolean;
}

const BASIC: readonly AnsiColorName[] = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
];
const BRIGHT: readonly AnsiColorName[] = [
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightMagenta",
    "brightCyan",
    "brightWhite",
];

interface Style {
    fg: AnsiColorName | null;
    bold: boolean;
}

function applySgr(style: Style, params: string): Style {
    const codes = params === "" ? [0] : params.split(";").map((p) => Number.parseInt(p || "0", 10));
    let { fg, bold } = style;
    for (const code of codes) {
        if (code === 0) {
            fg = null;
            bold = false;
        } else if (code === 1) {
            bold = true;
        } else if (code === 22) {
            bold = false;
        } else if (code >= 30 && code <= 37) {
            fg = BASIC[code - 30] ?? null;
        } else if (code === 39) {
            fg = null;
        } else if (code >= 90 && code <= 97) {
            fg = BRIGHT[code - 90] ?? null;
        }
    }
    return { fg, bold };
}

/**
 * Splits terminal output into lines of coloured spans. Keeps SGR 0/1/22/30-37/39/90-97 and drops
 * every other escape sequence (cursor movement, OSC titles, 256-colour and truecolor).
 */
export function parseAnsi(input: string): AnsiSpan[][] {
    const lines: AnsiSpan[][] = [[]];
    let style: Style = { fg: null, bold: false };

    const push = (text: string) => {
        if (text === "") return;
        const line = lines[lines.length - 1] ?? [];
        const last = line[line.length - 1];
        if (last && last.fg === style.fg && last.bold === style.bold) {
            last.text += text;
        } else {
            line.push({ text, fg: style.fg, bold: style.bold });
        }
    };
    const pushText = (chunk: string) => {
        const parts = chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
        parts.forEach((part, index) => {
            if (index > 0) lines.push([]);
            push(part);
        });
    };

    const ESC = "\u001b";
    const BEL = "\u0007";
    let cursor = 0;
    let i = 0;
    while (i < input.length) {
        if (input[i] !== ESC) {
            i += 1;
            continue;
        }
        pushText(input.slice(cursor, i));
        const kind = input[i + 1];
        if (kind === "[") {
            // CSI: parameter bytes, intermediate bytes, then one final byte.
            let end = i + 2;
            while (end < input.length && /[0-9;?]/.test(input[end] ?? "")) end += 1;
            const params = input.slice(i + 2, end);
            while (end < input.length && /[\u0020-\u002f]/.test(input[end] ?? "")) end += 1;
            const final = input[end];
            if (final === "m" && end === i + 2 + params.length) {
                style = applySgr(style, params);
            }
            i = Math.min(end + 1, input.length);
        } else if (kind === "]") {
            // OSC: up to BEL or ST (ESC \).
            let end = i + 2;
            while (end < input.length && input[end] !== BEL && input[end] !== ESC) end += 1;
            if (input[end] === ESC && input[end + 1] === "\\") end += 1;
            i = Math.min(end + 1, input.length);
        } else {
            // Any other two-character escape.
            i += 2;
        }
        cursor = i;
    }
    pushText(input.slice(cursor));
    return lines;
}
