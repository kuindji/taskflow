import type { Terminal } from "@xterm/headless";
import { parseCssColor } from "@taskflow/shared";
import type { ThemeColors } from "@taskflow/shared";

type ReplyKind = "cursor" | "status" | "attributes" | "mode" | "setting" | "color";

interface Reply {
    text: string;
    /** `null` for one the backend doesn't answer. */
    kind: ReplyKind | null;
}

const ESC = "\x1b";
const BEL = "\x07";
const ST = `${ESC}\\`;

/** What follows the ESC of each reply. */
const REPLY_FORMS: readonly (readonly [ReplyKind, RegExp])[] = [
    ["cursor", /^\[\??\d+;\d+R$/],
    ["status", /^\[[03]n$/],
    ["attributes", /^\[[?>][\d;]*c$/],
    ["mode", /^\[\??\d+;\d\$y$/],
    ["setting", /^P[01]\$r/],
    ["color", /^\](?:4;\d+|1[012]);rgb:/],
];

/** Where the control sequence at `start` ends, or -1 when there is no complete one. */
function sequenceEnd(data: string, start: number): number {
    if (data[start] !== ESC) return -1;
    let at = start + 2;
    switch (data[start + 1]) {
        case "[":
            while (data[at] >= " " && data[at] <= "?") at++;
            return data[at] >= "@" && data[at] <= "~" ? at + 1 : -1;
        case "]":
        case "P":
            while (at < data.length && data[at] !== BEL && data[at] !== ESC) at++;
            if (data[at] === BEL) return at + 1;
            return data.startsWith(ST, at) ? at + ST.length : -1;
        default:
            return -1;
    }
}

/** `data` split into complete control sequences, or null when it holds anything else. */
export function splitReplies(data: string): Reply[] | null {
    const replies: Reply[] = [];
    let start = 0;
    while (start < data.length) {
        const end = sequenceEnd(data, start);
        if (end === -1) return null;
        const text = data.slice(start, end);
        const form = REPLY_FORMS.find(([, pattern]) => pattern.test(text.slice(ESC.length)));
        replies.push({ text, kind: form?.[0] ?? null });
        start = end;
    }
    return replies.length > 0 ? replies : null;
}

/** Red, green and blue from 0 to 255. */
type Rgb = readonly [number, number, number];

/** A colour as an app sets it: `rgb:` with 1 to 4 digits for each part, or `#`. */
function parseColorSpec(spec: string): Rgb | null {
    const parts = /^rgb:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})$/i.exec(spec);
    if (parts) {
        const scale = (part: string) =>
            Math.round((parseInt(part, 16) / (16 ** part.length - 1)) * 255);
        return [scale(parts[1]), scale(parts[2]), scale(parts[3])];
    }
    if (!/^#(?:[\da-f]{3}){1,4}$/i.test(spec)) return null;
    const digits = (spec.length - 1) / 3;
    // The digits are the high ones, so `#fff` is not quite white. xterm reads it the same way.
    const part = (index: number) => {
        const start = 1 + index * digits;
        return parseInt(
            spec
                .slice(start, start + digits)
                .padEnd(2, "0")
                .slice(0, 2),
            16,
        );
    };
    return [part(0), part(1), part(2)];
}

function parseThemeColor(value: string): Rgb | null {
    const color = parseCssColor(value);
    return color && [Math.round(color.r), Math.round(color.g), Math.round(color.b)];
}

const DYNAMIC_COLORS = { 10: "foreground", 11: "background", 12: "cursor" } as const;
type DynamicColor = keyof typeof DYNAMIC_COLORS;
const DYNAMIC_IDS: readonly DynamicColor[] = [10, 11, 12];

const ANSI_NAMES = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "brightBlack",
    "brightRed",
    "brightGreen",
    "brightYellow",
    "brightBlue",
    "brightMagenta",
    "brightCyan",
    "brightWhite",
] as const satisfies readonly (keyof ThemeColors["ansi"])[];

export function isThemeColors(value: unknown): value is ThemeColors {
    const colors = value as Partial<ThemeColors> | null | undefined;
    const used = [
        ...DYNAMIC_IDS.map((id) => colors?.[DYNAMIC_COLORS[id]]),
        ...ANSI_NAMES.map((name) => colors?.ansi?.[name]),
    ];
    return used.every((color) => typeof color === "string");
}

/** The 6×6×6 cube and the greys that follow the 16 theme colours. */
function standardColor(index: number): Rgb {
    if (index >= 232) {
        const grey = 8 + (index - 232) * 10;
        return [grey, grey, grey];
    }
    const step = (value: number) => (value === 0 ? 0 : 55 + value * 40);
    const cube = index - 16;
    return [step(Math.floor(cube / 36)), step(Math.floor(cube / 6) % 6), step(cube % 6)];
}

function parsePaletteIndex(text: string): number | null {
    return /^\d{1,3}$/.test(text) && Number(text) < 256 ? Number(text) : null;
}

/** How long a client's reply can be on its way when the backend takes over. */
const REPLY_WINDOW_MS = 2000;

export interface QueryResponder {
    /** From now on the queries are answered here. Call again to change the colours. */
    answer(colors: ThemeColors | null): void;
    /** A client's input without the replies that the backend gives itself. */
    filterInput(data: string): string;
}

/** Answers what an app asks its terminal, once told to. Until then it only remembers what was asked. */
export function createQueryResponder(
    terminal: Terminal,
    deps: {
        write(data: string): void;
        /** Old output is being parsed: whoever asked is gone. */
        isRestoring(): boolean;
        now(): number;
    },
): QueryResponder {
    let isAnswering = false;
    let theme: ThemeColors | null = null;
    /** The queries that clients are still expected to answer. */
    let open: { kind: ReplyKind; until: number }[] = [];
    /** What the app set itself: palette entries by index, dynamic colours by `osc`. */
    const palette = new Map<number, Rgb>();
    const dynamic = new Map<DynamicColor, Rgb>();

    function noteQuery(kind: ReplyKind, reply: string | null): void {
        if (deps.isRestoring()) return;
        if (isAnswering) {
            if (reply !== null) deps.write(reply);
            return;
        }
        const time = deps.now();
        open = open.filter(({ until }) => until >= time);
        open.push({ kind, until: time + REPLY_WINDOW_MS });
    }

    terminal.onData((reply) => {
        for (const { text, kind } of splitReplies(reply) ?? []) {
            if (kind) noteQuery(kind, text);
        }
    });

    function noteColorQuery(id: string, color: Rgb | null): void {
        const hex = (value: number) => value.toString(16).padStart(2, "0").repeat(2);
        noteQuery("color", color && `${ESC}]${id};rgb:${color.map(hex).join("/")}${ST}`);
    }

    function paletteColor(index: number): Rgb | null {
        const own = palette.get(index);
        if (own) return own;
        if (index >= ANSI_NAMES.length) return standardColor(index);
        return theme && parseThemeColor(theme.ansi[ANSI_NAMES[index]]);
    }

    terminal.parser.registerOscHandler(4, (data) => {
        if (deps.isRestoring()) return false;
        const fields = data.split(";");
        for (let i = 0; i + 1 < fields.length; i += 2) {
            const index = parsePaletteIndex(fields[i]);
            if (index === null) continue;
            if (fields[i + 1] === "?") {
                noteColorQuery(`4;${String(index)}`, paletteColor(index));
                continue;
            }
            const color = parseColorSpec(fields[i + 1]);
            if (color) palette.set(index, color);
        }
        return false;
    });
    terminal.parser.registerOscHandler(104, (data) => {
        if (data === "") palette.clear();
        for (const field of data.split(";")) {
            const index = parsePaletteIndex(field);
            if (index !== null) palette.delete(index);
        }
        return false;
    });
    for (const osc of DYNAMIC_IDS) {
        terminal.parser.registerOscHandler(osc, (data) => {
            if (deps.isRestoring()) return false;
            // Each further field is about the next of the three.
            for (const [i, field] of data.split(";").entries()) {
                const id = DYNAMIC_IDS.find((candidate) => candidate === osc + i);
                if (!id) break;
                if (field === "?") {
                    const own = dynamic.get(id);
                    const known = own ?? (theme && parseThemeColor(theme[DYNAMIC_COLORS[id]]));
                    noteColorQuery(String(id), known);
                    continue;
                }
                const color = parseColorSpec(field);
                if (color) dynamic.set(id, color);
            }
            return false;
        });
        terminal.parser.registerOscHandler(osc + 100, () => {
            dynamic.delete(osc);
            return false;
        });
    }

    /** Whether a client's reply belongs to a query it was still expected to answer. */
    function takeOpen(kind: ReplyKind): boolean {
        const time = deps.now();
        const index = open.findIndex((query) => query.kind === kind && query.until >= time);
        if (index === -1) return false;
        open.splice(index, 1);
        return true;
    }

    return {
        answer(colors) {
            theme = colors;
            if (isAnswering) return;
            isAnswering = true;
            const time = deps.now();
            open = open
                .filter(({ until }) => until >= time)
                .map(({ kind }) => ({ kind, until: time + REPLY_WINDOW_MS }));
        },
        filterInput(data) {
            if (!isAnswering && open.length === 0) return data;
            const replies = splitReplies(data);
            if (!replies) return data;
            const accepted = replies.filter(({ kind }) => {
                const isExpected = kind === null || takeOpen(kind);
                return isExpected || !isAnswering;
            });
            return accepted.map(({ text }) => text).join("");
        },
    };
}
