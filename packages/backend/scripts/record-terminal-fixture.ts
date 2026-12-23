// Records what a client gets when it opens a terminal: the snapshot of a running program, then
// the output that follows. The mobile app's terminal probe replays these.
//
// Usage: bun packages/backend/scripts/record-terminal-fixture.ts <claude|codex|shell>...
//
// It starts the real agents in an empty temporary folder with throwaway prompts. Read the result
// before committing it: agents print account names and paths.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";

import { supplementalSnapshotSequence, type TerminalGrid } from "@taskflow/shared";

import { PtyManager } from "../src/services/pty-manager";

interface TerminalFixture {
    grid: TerminalGrid;
    snapshot: string;
    live: string;
}

interface Step {
    /** The screen has to show this first. Typing blind can pick "Update now" in a start-up menu. */
    when: string;
    type: string;
}

interface Recipe {
    command: string;
    args: string[];
    before: Step[];
    /** Typed after the snapshot; what these steps cause is the live output. */
    after: Step[];
}

const OUT_FILE = join(import.meta.dir, "../../mobile/src/dev/terminal-fixtures.json");
const GRID: TerminalGrid = { cols: 54, rows: 40 };
const QUIET_MS = 3000;
const SETTLE_LIMIT_MS = 60_000;

const ESC = "\x1b";

/** Colours, wide characters, emoji and line drawing, then a prompt with the cursor in it. */
function shellScreen(): string {
    const lines: string[] = [];
    for (let i = 1; i <= 60; i += 1) lines.push(`scrollback line ${i}`);
    lines.push("a long line that wraps: " + "0123456789".repeat(8));
    for (let row = 0; row < 16; row += 1) {
        let line = "";
        for (let column = 0; column < 16; column += 1) {
            line += `${ESC}[48;5;${row * 16 + column}m   `;
        }
        lines.push(`${line}${ESC}[0m`);
    }
    let gradient = "";
    for (let i = 0; i < 48; i += 1) {
        gradient += `${ESC}[48;2;${i * 5};${255 - i * 5};${128 + i}m `;
    }
    lines.push(`${gradient}${ESC}[0m`);
    lines.push(
        `${ESC}[1mbold${ESC}[0m ${ESC}[3mitalic${ESC}[0m ${ESC}[1;3mboth${ESC}[0m ` +
            `${ESC}[4munder${ESC}[0m ${ESC}[9mstrike${ESC}[0m ${ESC}[2mfaint${ESC}[0m ` +
            `${ESC}[7minverse${ESC}[0m`,
        "┌────────┬────────┐ ╭────────╮ ═══ ▁▂▃▄▅▆▇█",
        "│ 日本語 │ 한국어 │ │ 中文字 │ ⠋⠙⠹⠸ ░▒▓█",
        "└────────┴────────┘ ╰────────╯ ┃┏┓┗┛ ▐▌▀▄",
        "emoji 😀 👩‍💻 👍🏽 🇪🇪 ❤️ | after",
        "symbols ⏺ ✳ ✻ ⎿ ❯ ● ○ ◐ ✓ ✗ → ▶ ⏵ ⏸ | after",
    );
    return `${lines.join("\r\n")}\r\n${ESC}[32mprobe${ESC}[0m $ typed`;
}

/** Edits the prompt line, goes back up to change a line, and scrolls. */
function shellLive(): string {
    return (
        `\b\b\b\b\b${ESC}[Klive output\r\n` +
        `${ESC}7${ESC}[3A\r${ESC}[2K${ESC}[33mrewritten above${ESC}[0m${ESC}8` +
        `second line 日本 👩‍💻 end\r\n` +
        `${ESC}[32mprobe${ESC}[0m $ next${ESC}[2D`
    );
}

async function recipes(dir: string): Promise<Record<string, Recipe>> {
    await Bun.write(join(dir, ".fixture", "screen"), shellScreen());
    await Bun.write(join(dir, ".fixture", "live"), shellLive());
    const first =
        "Reply with a list of three teas, one word in bold, one in backticks. Use no tools.";
    const second = "Now a two-row table of the same teas.";
    return {
        claude: {
            command: "claude",
            args: ["--model", "haiku", "--setting-sources", "project"],
            before: [
                { when: "Yes, I trust this folder", type: `${ESC}[B` },
                { when: "❯ Yes, I trust this folder", type: "\r" },
                { when: "❯", type: first },
                { when: "Use no tools.", type: "\r" },
            ],
            after: [
                { when: "❯", type: second },
                { when: "same teas.", type: "\r" },
            ],
        },
        codex: {
            command: "codex",
            args: [
                ...["-s", "read-only", "-a", "never", "--no-daemon"],
                ...["-c", "check_for_update_on_startup=false"],
                ...["-c", `projects={${JSON.stringify(dir)}={trust_level="trusted"}}`],
            ],
            before: [
                { when: "›", type: first },
                { when: "Use no tools.", type: "\r" },
            ],
            after: [
                { when: "›", type: second },
                { when: "same teas.", type: "\r" },
            ],
        },
        shell: {
            command: "/bin/sh",
            args: ["-c", "stty -echo; cat .fixture/screen; read _; cat .fixture/live; read _"],
            before: [],
            after: [{ when: "typed", type: "\r" }],
        },
    };
}

async function record(recipe: Recipe, cwd: string): Promise<TerminalFixture> {
    let output: { data: string; sequence: number }[] = [];
    let lastOutput = Date.now();
    const manager = new PtyManager();
    const id = manager.spawn({
        command: recipe.command,
        args: recipe.args,
        cwd,
        ...GRID,
        onData: (data, sequence) => {
            output.push({ data, sequence });
            lastOutput = Date.now();
        },
        onExit: () => {},
    });
    const settle = async (): Promise<void> => {
        const start = Date.now();
        lastOutput = start;
        while (Date.now() - lastOutput < QUIET_MS && Date.now() - start < SETTLE_LIMIT_MS) {
            await Bun.sleep(100);
        }
    };
    const run = async (steps: Step[]): Promise<void> => {
        for (const step of steps) {
            const screen = Bun.stripANSI((await manager.getSnapshot(id)).snapshot ?? "");
            // The serializer moves the cursor over blanks, and prompts wrap.
            const squeeze = (text: string) => text.replace(/\s/g, "");
            if (!squeeze(screen).includes(squeeze(step.when))) {
                throw new Error(`${recipe.command} doesn't show "${step.when}":\n${screen}`);
            }
            manager.write(id, step.type);
            await settle();
        }
    };
    try {
        await settle();
        await run(recipe.before);
        const snapshot = await manager.getSnapshot(id);
        if (snapshot.snapshot === null) throw new Error("The program has no snapshot");
        await run(recipe.after);
        output = output.filter(({ sequence }) => sequence > snapshot.lastSequence);
        return {
            grid: GRID,
            snapshot: snapshot.snapshot + supplementalSnapshotSequence(snapshot),
            live: output.map(({ data }) => data).join(""),
        };
    } finally {
        manager.closeAll();
    }
}

const names = process.argv.slice(2);
const outFile = Bun.file(OUT_FILE);
const fixtures = (await outFile.exists())
    ? ((await outFile.json()) as Record<string, TerminalFixture>)
    : {};
const recorded = await Promise.all(
    names.map(async (name) => {
        const cwd = await realpath(await mkdtemp("/tmp/terminal-fixture-"));
        try {
            const recipe = (await recipes(cwd))[name];
            if (!recipe) throw new Error(`Unknown fixture: ${name}`);
            return [name, await record(recipe, cwd)] as const;
        } finally {
            await rm(cwd, { recursive: true, force: true });
        }
    }),
);
for (const [name, fixture] of recorded) fixtures[name] = fixture;
await Bun.write(OUT_FILE, `${JSON.stringify(fixtures, null, 4)}\n`);
console.log(`Recorded ${names.join(", ")} in ${OUT_FILE}`);
process.exit(0);
