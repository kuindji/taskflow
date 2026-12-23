import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Terminal } from "@xterm/headless";
import type { TerminalGrid } from "@taskflow/shared";
import { TaskStore } from "../../src/services/task-store";
import {
    renderTerminalHistory,
    type TerminalHistoryEntry,
} from "../../src/services/terminal-history";

const wide = { cols: 180, rows: 50 };
const narrow = { cols: 54, rows: 40 };
const long = Array.from({ length: 10 }, (_, i) => `part-${String(i)}...`).join("");

/** A log of one process: each item is output, or the size from there on. */
function log(...items: (string | TerminalGrid)[]): TerminalHistoryEntry[] {
    let grid: TerminalGrid = wide;
    const entries: TerminalHistoryEntry[] = [];
    for (const item of items) {
        if (typeof item === "string") {
            entries.push({ data: item, sequence: entries.length + 1, grid });
        } else grid = item;
    }
    return entries;
}

/** The next process of the same session. */
function resumed(before: TerminalHistoryEntry[], grid: TerminalGrid, ...output: string[]) {
    const sequence = before.length;
    return [
        ...before,
        { data: "", sequence, restart: true as const, grid },
        ...output.map((data, i) => ({ data, sequence: sequence + i + 1, grid })),
    ];
}

const render = async (entries: TerminalHistoryEntry[], fit: TerminalGrid = narrow) =>
    (await renderTerminalHistory(entries, fit, { scrollback: 2000 })).data;

/** What a reader of that size shows: its rows, without the empty ones at the end. */
async function show(data: string, { cols, rows }: TerminalGrid = narrow) {
    const terminal = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
    await new Promise<void>((resolve) => terminal.write(data, resolve));
    const buffer = terminal.buffer.active;
    const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i));
    const shown = {
        rows: lines.map((line) => line?.translateToString(true) ?? ""),
        /** The lines as they were printed, wrapped ones in one piece. */
        text: lines
            .map(
                (line, i) =>
                    `${line?.isWrapped || i === 0 ? "" : "\n"}${line?.translateToString(true) ?? ""}`,
            )
            .join("")
            .trimEnd(),
        cursor: { x: buffer.cursorX, y: buffer.baseY + buffer.cursorY },
        type: buffer.type,
        colorOf: (row: number, column: number) => lines[row]?.getCell(column)?.getFgColor(),
    };
    terminal.dispose();
    return shown;
}

describe("output printed at 180 columns is readable at 54", () => {
    it.each([
        ["after it", `${long}\r\n`],
        ["on it", long],
        ["at its start", `${long}\r`],
        ["in a scroll region with origin mode on", `${long}\r\n\x1b[5;20r\x1b[?6h\x1b[2;3H`],
        ["on it, in a scroll region", `\x1b[1;20r\x1b[?6h\x1b[1;1H${long}`],
    ])("with the cursor %s", async (_, output) => {
        const data = await render(log(output));
        const shown = await show(data);
        expect(shown.text).toBe(long);
        expect(shown.rows.slice(0, 2)).toEqual([long.slice(0, 54), long.slice(54)]);
        // What comes next starts on a line of its own.
        expect(shown.cursor).toEqual({ x: 0, y: 2 });
    });
    it("a line that was redrawn appears once", async () => {
        const data = await render(log("10%", "\r\x1b[2K50%", `\r\x1b[2K${long}`, "\r\ndone"));
        expect((await show(data)).text).toBe(`${long}\ndone`);
    });
    it("a screen full of long lines keeps them all, up to the limit", async () => {
        const lines = Array.from({ length: 3000 }, (_, i) => `${String(i)}:${"x".repeat(96)}`);
        const { data } = await renderTerminalHistory(log(lines.join("\r\n")), narrow, {
            scrollback: 2000,
        });
        const { rows, text } = await show(data);
        expect(rows).toHaveLength(2040);
        expect(text.endsWith(lines.slice(-900).join("\n"))).toBe(true);
    });
});

describe("sizes", () => {
    it("a size change in the middle is replayed", async () => {
        const data = await render(
            log(
                "\x1b[1;170Hright\x1b[3;1H",
                "before\r\n",
                narrow,
                "\x1b[10;50Hedge!\x1b[11;1Hafter",
            ),
        );
        const { rows } = await show(data);
        expect(rows).toContain("before");
        expect(rows).toContain(`${" ".repeat(49)}edge!`);
        expect(rows).toContain("after");
        // Column 170 is in the fourth row of a line of 54.
        expect(rows[3]).toBe(`${" ".repeat(169 - 3 * 54)}right`);
    });
    it("lines without a size are replayed at 120×40", async () => {
        const right = "\x1b[1;999Hx\x1b[999;1Hbottom";
        const data = await render([{ data: right, sequence: 1 }], wide);
        const { rows } = await show(data, wide);
        expect(rows[0]).toBe(`${" ".repeat(119)}x`);
        expect(rows[39]).toBe("bottom");
    });
    it("a short screen comes back without the empty rows below it", async () => {
        const shown = await show(await render(log("one\r\ntwo")), { cols: 54, rows: 10 });
        expect(shown.rows).toEqual(["one", "two", ...Array.from({ length: 8 }, () => "")]);
        expect(shown.cursor).toEqual({ x: 0, y: 2 });
    });
});

describe("a full-screen app", () => {
    const app = `\x1b[?1049h\x1b[?25l\x1b[?1002h\x1b[2J\x1b[H\x1b[31m${long}\x1b[m\x1b[3;1Hstatus`;

    it("shows its last screen, wrapped and in colour, on the normal buffer", async () => {
        const data = await render(log(app));
        const shown = await show(data);
        expect(shown.type).toBe("normal");
        expect(shown.text).toBe(`${long}\n\nstatus`);
        expect(shown.colorOf(1, 0)).toBe(1);
        expect(shown.colorOf(3, 0)).not.toBe(1);
        expect(data).not.toContain("\x1b[?");
    });
    it("comes after what was printed before it", async () => {
        const shown = await show(await render(log(`$ ${long}\r\n$ vim`, app)));
        expect(shown.text).toBe(`$ ${long}\n$ vim\n${long}\n\nstatus`);
    });
    it("leaves nothing when it ended itself", async () => {
        const shown = await show(await render(log("$ vim\r\n", app, "\x1b[?1049l$ ")));
        expect(shown.text).toBe("$ vim\n$");
    });
});

describe("a log that starts in the middle", () => {
    const tail = (...data: string[]) =>
        data.map((text, i) => ({ data: text, sequence: 700 + i, grid: wide }));

    it.each([
        ["a colour code", tail("8;5;12mcut\r\nwhole")],
        ["a colour code, on its last line", tail("5;12mcut\x1b[mwhole")],
        ["a window title that ends in the second entry", tail("my wind", "ow\x07whole")],
        ["a window title that ends with ST", tail("my wind", "ow\x1b", "\\whole")],
    ])("shows nothing of %s", async (_, entries) => {
        expect((await show(await render(entries))).text).toBe("whole");
    });
    it("drops nothing when the log begins with a new process", async () => {
        const [, ...entries] = resumed(tail("x"), wide, "whole");
        expect((await show(await render(entries))).text).toBe("whole");
    });
    it("keeps a tail that has no end to look for", async () => {
        expect((await show(await render(tail("only", " text")))).text).toBe("only text");
    });
    it("works through a real compaction", async () => {
        const dir = await mkdtemp(join(tmpdir(), "terminal-history-"));
        const store = new TaskStore({
            projectsFile: join(dir, "projects.json"),
            tasksDir: join(dir, "tasks"),
            archiveDir: join(dir, "archive"),
            taskLogsDir: join(dir, "task-logs"),
            sessionLogsDir: join(dir, "session-logs"),
        });
        try {
            await store.init();
            // Each colour code is cut between two entries.
            const filler = "x".repeat(60_000);
            for (let sequence = 1; sequence <= 80; sequence++) {
                const data = `38;5;12mline ${String(sequence)}\r\n${filler}\r\n\x1b[`;
                await store.appendSessionOutput("t", "s", sequence, data, { grid: wide });
            }
            const entries = await store.getSessionHistoryEntries("t", "s");
            expect(entries[0].sequence).toBeGreaterThan(1);
            const { data, lastSequence } = await renderTerminalHistory(entries, wide, {
                scrollback: 5000,
            });
            expect(lastSequence).toBe(80);
            const { text } = await show(data, wide);
            expect(text).toContain("line 80");
            expect(text).not.toContain("5;12m");
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe("a resumed terminal", () => {
    it("keeps its older output readable", async () => {
        const entries = resumed(log(`${long}\r\n`, `${long}!`), narrow, "\x1b[1Gnew ", "output");
        const shown = await show(await render(entries));
        expect(shown.text).toBe(`${long}\n${long}!\nnew output`);
        expect((await show(await render(entries, wide), wide)).text).toBe(shown.text);
    });
    it("interrupted, resumed, interrupted again", async () => {
        const first = log("$ start\r\n", `\x1b[?1049h\x1b[?6h\x1b[H\x1b[44m${long}`);
        const entries = resumed(first, narrow, "plain one\r\n", "plain two");
        expect((await show(await render(entries))).text).toBe(
            `$ start\n${long}\nplain one\nplain two`,
        );
    });
    it("prints below its older output, also when that fills the screen", async () => {
        for (const count of [38, 39, 40, 41, 200]) {
            const lines = Array.from({ length: count }, (_, i) => `line ${String(i)}`);
            const data = await render(log(`${lines.join("\r\n")}\x1b[31m`));
            const shown = await show(`${data}next`);
            expect(shown.text).toBe([...lines, "next"].join("\n"));
            expect(shown.colorOf(count, 0)).not.toBe(1);
        }
    });
    it("may be interrupted before it printed anything", async () => {
        expect((await show(await render(resumed(log(long), narrow)))).text).toBe(long);
    });
});

describe("the answer", () => {
    it("has the last sequence, also when the last entry is a new process", async () => {
        const answer = (entries: TerminalHistoryEntry[]) =>
            renderTerminalHistory(entries, narrow, { scrollback: 2000 });
        expect((await answer(log("a", "b", "c"))).lastSequence).toBe(3);
        expect((await answer(resumed(log("a", "b"), narrow))).lastSequence).toBe(2);
        expect(await answer([])).toEqual({ data: "", lastSequence: 0 });
    });
    it("takes a log of many small entries in reasonable time", async () => {
        const entries = log(...Array.from({ length: 5000 }, (_, i) => `${String(i)} ${long}\r\n`));
        const start = performance.now();
        await render(entries);
        expect(performance.now() - start).toBeLessThan(2000);
    });
});
