import { describe, expect, it } from "bun:test";
import { Terminal as HeadlessTerminal } from "@xterm/headless";
import type { TerminalGrid } from "@taskflow/shared";
import { PtyManager } from "../../src/services/pty-manager";
import { splitReplies } from "../../src/services/terminal-queries";
import { themeColors } from "../theme-colors";

const colors = themeColors("#102030");

/** A manager whose PTY is a list of what was written to it, and whose parser can be held back. */
function fixture(size: TerminalGrid = { cols: 80, rows: 24 }) {
    let time = 0;
    let held = false;
    const waiting: (() => void)[] = [];
    const written: string[] = [];
    const received: { data: string; sequence: number; grid: TerminalGrid }[] = [];
    let print!: (data: string) => void;
    const manager = new PtyManager({
        now: () => time,
        write(terminal, data, done) {
            const parse = () => terminal.write(data, done);
            if (held) waiting.push(parse);
            else parse();
        },
        openPty({ onData }) {
            print = onData;
            return { write: (data) => void written.push(data), resize() {}, kill() {} };
        },
    });
    const start = (initialOutput?: string) =>
        manager.spawn({
            id: "s1",
            command: "app",
            args: [],
            cwd: "/tmp",
            ...size,
            initialOutput,
            onData: (data, sequence, grid) => void received.push({ data, sequence, grid }),
            onExit: () => {},
        });
    start();
    return {
        manager,
        written,
        received,
        start,
        print: (data: string) => print(data),
        /** Prints, and waits until it is parsed. */
        async show(data: string) {
            print(data);
            await manager.getSnapshot("s1");
            await new Promise((resolve) => setImmediate(resolve));
            await manager.getSnapshot("s1");
        },
        hold() {
            held = true;
        },
        release() {
            held = false;
            for (const parse of waiting.splice(0)) parse();
        },
        advance(ms: number) {
            time += ms;
        },
        client: (data: string, trusted = false) => manager.writeFromClient("s1", data, trusted),
    };
}

describe("resize", () => {
    it("output before a resize is parsed at the old size", async () => {
        const f = fixture({ cols: 20, rows: 10 });
        f.hold();
        // Both ask for a column that only one of the sizes has.
        f.print(`${"a".repeat(19)}\x1b[1;20Hb\r\n`);
        expect(f.manager.resize("s1", { cols: 10, rows: 10 })).toBe(1);
        f.print("\x1b[5;15HX");
        const pending = f.manager.getSnapshot("s1");
        f.release();
        const { snapshot, grid } = await pending;
        expect(grid).toEqual({ cols: 10, rows: 10, revision: 1 });
        const screen = new HeadlessTerminal({ cols: 10, rows: 10, allowProposedApi: true });
        await new Promise<void>((resolve) => screen.write(snapshot ?? "", resolve));
        const row = (y: number) => screen.buffer.active.getLine(y)?.translateToString(true);
        expect([0, 1, 4].map(row)).toEqual(["aaaaaaaaaa", "aaaaaaaaab", "         X"]);
    });
    it("output carries the size it was printed at", () => {
        const f = fixture({ cols: 80, rows: 24 });
        f.print("before");
        f.manager.resize("s1", { cols: 54, rows: 40 });
        f.print("after");
        expect(f.manager.resize("s1", { cols: 60, rows: 40 })).toBe(2);
        expect(f.received).toEqual([
            { data: "before", sequence: 1, grid: { cols: 80, rows: 24 } },
            { data: "after", sequence: 2, grid: { cols: 54, rows: 40 } },
        ]);
    });
    it("each change has the next revision, also across processes", () => {
        const f = fixture();
        expect(f.manager.getGrid("s1")).toEqual({ cols: 80, rows: 24, revision: 0 });
        f.manager.resize("s1", { cols: 54, rows: 40 });
        expect(f.manager.getGrid("s1")).toEqual({ cols: 54, rows: 40, revision: 1 });
        f.manager.close("s1");
        expect(f.manager.getGrid("s1")).toBeNull();
        expect(f.manager.resize("s1", { cols: 54, rows: 40 })).toBeNull();
        f.start();
        expect(f.manager.getGrid("s1")).toEqual({ cols: 80, rows: 24, revision: 2 });
    });
    it("a snapshot has the grid its screen was parsed at", async () => {
        const f = fixture();
        await f.show("text");
        const { grid } = await f.manager.getSnapshot("s1");
        expect(grid).toEqual({ cols: 80, rows: 24, revision: 0 });
        f.manager.resize("s1", { cols: 54, rows: 40 });
        expect((await f.manager.getSnapshot("s1")).grid).toEqual({
            cols: 54,
            rows: 40,
            revision: 1,
        });
    });
    it("a snapshot has as much scrollback as asked for", async () => {
        const f = fixture({ cols: 80, rows: 5 });
        await f.show(Array.from({ length: 100 }, (_, i) => `line${String(i)}.`).join("\r\n"));
        const count = async (scrollback?: number) =>
            ((await f.manager.getSnapshot("s1", { scrollback })).snapshot ?? "").match(/line\d+\./g)
                ?.length;
        expect(await count(10)).toBe(15);
        expect(await count()).toBe(100);
    });
});

describe("queries", () => {
    const cursor = "\x1b[1;1R";

    it("the backend answers once", async () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        await f.show("\x1b[6n");
        expect(f.written).toEqual([cursor]);
        f.client(cursor);
        expect(f.written).toEqual([cursor]);
    });
    it("without a phone every client reply passes", async () => {
        const f = fixture();
        await f.show("\x1b[6n");
        f.client(cursor);
        f.client(cursor);
        expect(f.written).toEqual([cursor, cursor]);
    });
    it("a reply already on its way at the switch still counts", async () => {
        const f = fixture();
        await f.show("\x1b[6n");
        f.advance(1000);
        f.manager.answerQueries("s1", colors);
        f.advance(1900);
        f.client("\x1b[0n");
        expect(f.written).toEqual([]);
        f.client(cursor);
        f.client(cursor);
        expect(f.written).toEqual([cursor]);
    });
    it("a late reply doesn't count two seconds after the switch", async () => {
        const f = fixture();
        await f.show("\x1b[6n");
        f.manager.answerQueries("s1", colors);
        f.advance(2001);
        f.client(cursor);
        expect(f.written).toEqual([]);
    });
    it("a query more than two seconds before the switch lets nothing through", async () => {
        const f = fixture();
        await f.show("\x1b[6n");
        f.advance(2001);
        f.manager.answerQueries("s1", colors);
        f.client(cursor);
        expect(f.written).toEqual([]);
    });
    it("a query answered before the switch lets nothing through after it", async () => {
        const f = fixture();
        await f.show("\x1b[6n");
        f.client(cursor);
        f.manager.answerQueries("s1", colors);
        f.client(cursor);
        expect(f.written).toEqual([cursor]);
    });
    it("a desktop that wakes up late stays silent", async () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        await f.show("\x1b[6n\x1b[c");
        const answers = f.written.length;
        f.advance(3_600_000);
        f.client(cursor);
        await f.show("\x1b[6n");
        f.client(cursor);
        f.client("\x1b[?1;2c");
        expect(f.written).toHaveLength(answers + 1);
    });
    it("changing the colours lets no more replies through", async () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        await f.show("\x1b[6n");
        f.manager.answerQueries("s1", themeColors("#ffffff"));
        f.client(cursor);
        expect(f.written).toEqual([cursor]);
    });
    it("a key that looks like a reply gets through when trusted", () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        f.client("\x1b[1;2R", true);
        f.client("\x1b[1;2R");
        expect(f.written).toEqual(["\x1b[1;2R"]);
    });
    it("keys, pastes and mouse reports get through", () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        const input = ["a", "\r", "\x1b", "\x1b[A", "\x1bOP", "\x1b[200~\x1b[1;1Rx\x1b[201~"];
        input.push("\x1b[<0;10;5M", "\x1b[I", `${cursor}a`);
        for (const data of input) f.client(data);
        expect(f.written).toEqual(input);
    });
    it("only what the backend answers is taken out of a message", () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        f.client(`${cursor}\x1b[?1u`);
        expect(f.written).toEqual(["\x1b[?1u"]);
    });
    it("queries in restored output are not answered", async () => {
        const f = fixture();
        f.manager.close("s1");
        f.start("\x1b[6n\x1b]11;?\x07");
        f.manager.answerQueries("s1", colors);
        await f.show("ready");
        expect(f.written).toEqual([]);
    });
    it("the next process answers through its clients again", async () => {
        const f = fixture();
        f.manager.answerQueries("s1", colors);
        f.manager.close("s1");
        f.start();
        await f.show("\x1b[6n");
        expect(f.written).toEqual([]);
    });
    it("a reply doesn't count as the user's input, a key does", async () => {
        const typed: string[] = [];
        let print!: (data: string) => void;
        const manager = new PtyManager({
            onInput: (_id, data) => void typed.push(data),
            openPty({ onData }) {
                print = onData;
                return { write() {}, resize() {}, kill() {} };
            },
        });
        const spawn = { command: "app", args: [], cwd: "/tmp", onData() {}, onExit() {} };
        const id = manager.spawn(spawn);
        manager.answerQueries(id, colors);
        print("\x1b[6n");
        await new Promise((resolve) => setTimeout(resolve, 20));
        manager.writeFromClient(id, cursor, false);
        manager.writeFromClient(id, "a", false);
        expect(typed).toEqual(["a"]);
    });
});

describe("colour queries", () => {
    const reply = async (query: string, known: typeof colors | null = colors) => {
        const f = fixture();
        f.manager.answerQueries("s1", known);
        await f.show(query);
        return f.written.join("");
    };
    const background = "\x1b]11;rgb:1010/2020/3030\x1b\\";

    it("the background is the client's", async () => {
        expect(await reply("\x1b]11;?\x07")).toBe(background);
    });
    it("several in one sequence are all answered", async () => {
        expect(await reply("\x1b]10;?;?;?\x07")).toBe(
            `\x1b]10;rgb:c0c0/c0c0/c0c0\x1b\\${background}\x1b]12;rgb:ffff/8080/0000\x1b\\`,
        );
        expect(await reply("\x1b]4;1;?;42;?\x07")).toBe(
            "\x1b]4;1;rgb:cccc/0000/0000\x1b\\\x1b]4;42;rgb:0000/d7d7/8787\x1b\\",
        );
    });
    it("the palette has the standard cube and greys", async () => {
        expect(await reply("\x1b]4;16;?;231;?;232;?;255;?\x07")).toBe(
            "\x1b]4;16;rgb:0000/0000/0000\x1b\\\x1b]4;231;rgb:ffff/ffff/ffff\x1b\\" +
                "\x1b]4;232;rgb:0808/0808/0808\x1b\\\x1b]4;255;rgb:eeee/eeee/eeee\x1b\\",
        );
    });
    it("a colour the app set itself is what it gets back, until it undoes it", async () => {
        expect(await reply("\x1b]11;#ffffff\x07\x1b]11;?\x07")).toBe(
            "\x1b]11;rgb:ffff/ffff/ffff\x1b\\",
        );
        expect(await reply("\x1b]11;rgb:f/80/000\x07\x1b]11;?\x07")).toBe(
            "\x1b]11;rgb:ffff/8080/0000\x1b\\",
        );
        expect(await reply("\x1b]11;#ffffff\x07\x1b]111\x07\x1b]11;?\x07")).toBe(background);
        expect(await reply("\x1b]4;1;#010203\x07\x1b]4;1;?\x07")).toBe(
            "\x1b]4;1;rgb:0101/0202/0303\x1b\\",
        );
        for (const undo of ["104", "104;1"]) {
            expect(await reply(`\x1b]4;1;#010203\x07\x1b]${undo}\x07\x1b]4;1;?\x07`)).toBe(
                "\x1b]4;1;rgb:cccc/0000/0000\x1b\\",
            );
        }
    });
    it("a colour set before a phone attached counts", async () => {
        const f = fixture();
        await f.show("\x1b]11;#ffffff\x07");
        f.manager.answerQueries("s1", colors);
        await f.show("\x1b]11;?\x07");
        expect(f.written).toEqual(["\x1b]11;rgb:ffff/ffff/ffff\x1b\\"]);
    });
    it("unknown colours get no answer", async () => {
        expect(await reply("\x1b]11;?\x07\x1b]4;1;?\x07", null)).toBe("");
        expect(await reply("\x1b]4;256;?;x;?\x07")).toBe("");
    });
});

describe("splitReplies", () => {
    it("names each kind the backend answers", () => {
        const kinds: [string, string | null][] = [
            ["\x1b[1;1R", "cursor"],
            ["\x1b[?1;1R", "cursor"],
            ["\x1b[0n", "status"],
            ["\x1b[?1;2c", "attributes"],
            ["\x1b[>0;276;0c", "attributes"],
            ["\x1b[?2026;2$y", "mode"],
            ["\x1b[4;2$y", "mode"],
            ["\x1bP1$r0m\x1b\\", "setting"],
            ["\x1bP0$r\x1b\\", "setting"],
            ["\x1b]11;rgb:1010/2020/3030\x1b\\", "color"],
            ["\x1b]4;1;rgb:1010/2020/3030\x07", "color"],
            ["\x1b[?1u", null],
            ["\x1b[I", null],
            ["\x1b[O", null],
            ["\x1b[A", null],
            ["\x1b[?997;1n", null],
        ];
        for (const [text, kind] of kinds) {
            expect(splitReplies(text)).toEqual([{ text, kind }] as ReturnType<typeof splitReplies>);
        }
    });
    it("splits a message", () => {
        expect(splitReplies("\x1b[1;1R\x1b[?1u")).toEqual([
            { text: "\x1b[1;1R", kind: "cursor" },
            { text: "\x1b[?1u", kind: null },
        ]);
    });
    it("anything else is not a list of replies", () => {
        for (const data of [
            "",
            "a",
            "\x1b[1;1Ra",
            "a\x1b[1;1R",
            "\x1b",
            "\x1b[1;",
            "\x1b]11;rgb",
        ]) {
            expect(splitReplies(data)).toBeNull();
        }
    });
});
