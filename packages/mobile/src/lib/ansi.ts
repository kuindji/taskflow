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
    const codes = params === "" ? ["0"] : params.split(";");
    let { fg, bold } = style;
    for (let index = 0; index < codes.length; index += 1) {
        const raw = codes[index] ?? "";
        // A colon form (38:2::r:g:b, 4:3) is one parameter this renderer does not support.
        if (raw.includes(":")) continue;
        const code = Number.parseInt(raw || "0", 10);
        if (code === 38 || code === 48 || code === 58) {
            // Extended colour: 5;n or 2;r;g;b. Skip the group so its components are not read as SGR.
            index += codes[index + 1] === "2" ? 4 : codes[index + 1] === "5" ? 2 : 0;
            continue;
        }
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
            while (end < input.length && /[0-9;:?]/.test(input[end] ?? "")) end += 1;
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
            // nF escapes (ESC ( B selects a character set): intermediates, then one final byte.
            // Anything else is a two-character escape.
            let end = i + 1;
            if (/[\u0020-\u002f]/.test(kind ?? "")) {
                while (end < input.length && /[\u0020-\u002f]/.test(input[end] ?? "")) end += 1;
            }
            i = Math.min(end + 1, input.length);
        }
        cursor = i;
    }
    pushText(input.slice(cursor));
    return lines;
}
