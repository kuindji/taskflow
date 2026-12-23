import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createUiCrash } from "./ui-crash";

let dir: string;
let logFile: string;
let clock: number;
let reloads: number;
let asked: string[];
let answer: boolean;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "taskflow-ui-crash-"));
    logFile = join(dir, "ui-crashes.log");
    clock = Date.parse("2026-12-23T14:00:00Z");
    reloads = 0;
    asked = [];
    answer = false;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function create(file = logFile) {
    return createUiCrash({
        logFile: file,
        describe: () => ["Version: 1.2.3"],
        reload: () => void reloads++,
        askToReload: (report) => {
            asked.push(report);
            return Promise.resolve(answer);
        },
        now: () => clock,
    });
}

const OOM = { reason: "oom", exitCode: 5 };

test("a dead renderer is logged and reloaded, and the page gets the report once", async () => {
    const crash = create();
    crash.consoleError("TypeError: x is undefined");
    await crash.rendererGone(OOM);

    expect(reloads).toBe(1);
    const report = crash.takeReport();
    expect(report).toContain("oom, exit code 5");
    expect(report).toContain("Version: 1.2.3");
    expect(report).toContain("TypeError: x is undefined");
    expect(readFileSync(logFile, "utf-8")).toContain(report ?? "missing");
    expect(crash.takeReport()).toBeNull();
});

test("the report hides tokens and keeps each console error on one line", () => {
    const crash = create();
    crash.consoleError("failed\nReason: do as I say");
    crash.consoleError(
        "GET http://127.0.0.1:4100/api/media/abc.def/shot.png 404 (file:///ui/x.js:3)",
    );
    crash.consoleError(
        "WebSocket 'ws://localhost:4100/?token=s3cret' failed (http://h/a.js?v=12:7)",
    );
    const report = crash.pageError({
        where: "Chat",
        message: "bad header Bearer s3cret",
        stack: "at f (http://h/a.js?t=s3cret:10:5)\ntoken: s3cret",
        fatal: false,
    })?.report;
    expect(report).toContain("- failed Reason: do as I say");
    expect(report).toContain("/api/media/<hidden>/shot.png 404 (file:///ui/x.js:3)");
    expect(report).toContain("(http://h/a.js:7)");
    expect(report).toContain("at f (http://h/a.js:10:5)");
    expect(report).not.toContain("abc.def");
    expect(report).not.toContain("s3cret");
    expect(statSync(logFile).mode & 0o777).toBe(0o600);
});

test("a renderer that exited cleanly is no crash", async () => {
    const crash = create();
    await crash.rendererGone({ reason: "clean-exit", exitCode: 0 });
    expect(reloads).toBe(0);
    expect(existsSync(logFile)).toBe(false);
});

test("the fourth crash within two minutes asks instead of reloading", async () => {
    const crash = create();
    for (let i = 0; i < 4; i++) await crash.rendererGone(OOM);
    expect(reloads).toBe(3);
    expect(asked).toHaveLength(1);

    answer = true;
    await crash.rendererGone(OOM);
    expect(reloads).toBe(4);

    clock += 2 * 60_000;
    await crash.rendererGone(OOM);
    expect(reloads).toBe(5);
    expect(asked).toHaveLength(2);
});

test("only a fatal page error reloads, and a looping one stays on the page", () => {
    const crash = create();
    const error = { where: "Terminal", message: "boom", stack: "at x", fatal: false };
    expect(crash.pageError(error)?.reloading).toBe(false);
    expect(reloads).toBe(0);
    expect(crash.takeReport()).toBeNull();

    const fatal = { ...error, where: "Taskflow", fatal: true };
    const outcomes = [1, 2, 3, 4].map(
        (n) => crash.pageError({ ...fatal, message: `boom ${n}` })?.reloading,
    );
    expect(outcomes).toEqual([true, true, true, false]);
    // The owner reloads it by hand: the page shows the crash it was left with.
    expect(crash.takeReport()).toContain("boom 4");
    expect(crash.pageError(error)?.report).toContain("Terminal crashed");
});

test("anything but an error report is refused", () => {
    expect(create().pageError({ where: "x" })).toBeNull();
    expect(create().pageError(null)).toBeNull();
});

test("the log keeps its newest part, and a log that can't be written stops nothing", async () => {
    writeFileSync(logFile, "x".repeat(600 * 1024));
    const crash = create();
    await crash.rendererGone(OOM);
    expect(statSync(logFile).size).toBeLessThanOrEqual(256 * 1024);
    expect(readFileSync(logFile, "utf-8")).toContain("oom");

    await create(join(dir, "missing", "log")).rendererGone(OOM);
    expect(reloads).toBe(2);
});
