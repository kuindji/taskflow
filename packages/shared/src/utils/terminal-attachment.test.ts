import { describe, expect, it } from "bun:test";
import type { SessionHistoryResponse, SessionSnapshotResponse } from "../types/ws";
import { createTerminalAttachment } from "./terminal-attachment";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: Error) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}
const snapshot = (text = "screen", lastSequence = 4): SessionSnapshotResponse => ({
    snapshot: text,
    lastSequence,
    cursorHidden: false,
    kittyStack: [],
    mouseEncoding: "x10",
});
const tick = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
};

function fixture() {
    const snapshots: Array<ReturnType<typeof deferred<SessionSnapshotResponse>>> = [];
    const histories: Array<ReturnType<typeof deferred<SessionHistoryResponse>>> = [];
    const flushes: Array<ReturnType<typeof deferred<undefined>>> = [];
    const writes: string[] = [],
        input: string[] = [],
        actions: string[] = [];
    let holdFlush = false;
    let onWrite = (_data: string) => {};
    let live = false;
    const waits: Array<{ ms: number; done: () => void }> = [];
    const attachment = createTerminalAttachment({
        sessionId: "s1",
        requestSnapshot() {
            const d = deferred<SessionSnapshotResponse>();
            snapshots.push(d);
            return d.promise;
        },
        requestHistory() {
            const d = deferred<SessionHistoryResponse>();
            histories.push(d);
            return d.promise;
        },
        writer: {
            write(data) {
                writes.push(data);
                actions.push(`write:${data}`);
                onWrite(data);
            },
            setGrid(grid) {
                actions.push(`grid:${String(grid.cols)}x${String(grid.rows)}`);
            },
            flush() {
                actions.push("flush");
                if (!holdFlush) return Promise.resolve();
                const d = deferred<undefined>();
                flushes.push(d);
                return d.promise;
            },
        },
        reset() {
            actions.push("reset");
            writes.length = 0;
        },
        scrollToBottom() {
            actions.push("scroll");
        },
        isLive: () => live,
        schedule(callback, ms) {
            const wait = { ms, done: callback };
            waits.push(wait);
            return () => {
                const index = waits.indexOf(wait);
                if (index !== -1) waits.splice(index, 1);
            };
        },
    });
    const send = (data: string) => input.push(data);
    return {
        attachment,
        snapshots,
        histories,
        flushes,
        writes,
        input,
        actions,
        waits,
        send,
        setLive(value: boolean) {
            live = value;
        },
        /** What reached the terminal, in order. */
        shown: () => actions.filter((action) => /^(write|grid|reset)/.test(action)),
        grid(revision: number, sequence: number, cols: number) {
            attachment.receiveGrid({ sessionId: "s1", revision, sequence, cols, rows: 40 });
        },
        hold() {
            holdFlush = true;
        },
        release() {
            holdFlush = false;
            for (const d of flushes.splice(0)) d.resolve(undefined);
        },
        onWrite(fn: (data: string) => void) {
            onWrite = fn;
        },
        output(sequence: number, data = `chunk${sequence}`, sessionId = "s1") {
            attachment.receiveOutput({ sessionId, sequence, data });
        },
        async load() {
            const p = attachment.ensureLoaded();
            snapshots[snapshots.length - 1].resolve(snapshot());
            await p;
        },
    };
}

describe("terminal attachment replay", () => {
    it("mixes no output from before a lost connection into a new process", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.snapshots[0].resolve(snapshot("", 0));
        await loading;
        for (const sequence of [1, 2, 3, 4]) f.output(sequence, `old${sequence}`);
        const recovery = f.attachment.reconnect();
        f.snapshots[1].resolve(snapshot("new", 2));
        await tick();
        f.histories[0].resolve({ data: "new", lastSequence: 2 });
        await tick();
        f.snapshots[2].resolve(snapshot("new", 2));
        await recovery;
        f.output(3, "three");
        expect(f.writes).toEqual(["new", "three"]);
    });
    it("drops output that waited for a resync when the connection was lost", async () => {
        const f = fixture();
        await f.load();
        const resync = f.attachment.resync().catch(() => undefined);
        f.output(5, "old5");
        f.snapshots[1].reject(new Error("offline"));
        await tick();
        f.histories[0].reject(new Error("offline"));
        await resync;
        const recovery = f.attachment.reconnect();
        f.snapshots[2].resolve(snapshot("new", 4));
        await tick();
        f.histories[1]?.resolve({ data: "new", lastSequence: 4 });
        await recovery;
        f.output(5, "new5");
        expect(f.writes).toEqual(["new", "new5"]);
    });
    it("follows a restored chat's new process, which counts its output from the start", async () => {
        const f = fixture();
        await f.load();
        f.output(5, "old");
        f.attachment.receiveExit(0);
        const recovery = f.attachment.resync();
        f.snapshots[1].resolve(snapshot("new", 2));
        await tick();
        // Numbered like output of the old process, so it can only come from asking again.
        f.output(3, "three");
        f.histories[0].resolve({ data: "new", lastSequence: 2 });
        await tick();
        f.snapshots[2].resolve(snapshot("new three", 3));
        await recovery;
        expect(f.writes).toEqual(["new three"]);
        f.output(4, "four");
        expect(f.writes).toEqual(["new three", "four"]);
    });
    it("snapshot replay drops terminal replies and user keys until parsing completes", async () => {
        const f = fixture();
        f.onWrite(() => {
            for (const data of ["\x1b[0n", "\x1b[1;1R", "x"])
                f.attachment.forwardInput(data, f.send);
        });
        const pending = f.attachment.ensureLoaded();
        f.hold();
        f.snapshots[0].resolve(snapshot("\x1b[5n\x1b[6n"));
        await tick();
        f.flushes.shift()?.resolve(undefined);
        await tick();
        f.output(5, "\x1b[5n\x1b[6n");
        expect(f.input).toEqual([]);
        f.attachment.forwardInput("x", f.send);
        expect(f.input).toEqual([]);
        f.release();
        await pending;
        expect(f.input).toEqual([]);
        f.attachment.forwardInput("\x1b[0n", f.send);
        expect(f.input).toEqual(["\x1b[0n"]);
    });
    it("history replay drops terminal replies until its final flush completes", async () => {
        const f = fixture();
        f.onWrite(() => f.attachment.forwardInput("\x1b[1;1R", f.send));
        const pending = f.attachment.ensureLoaded();
        f.snapshots[0].resolve({ ...snapshot(), snapshot: null });
        await tick();
        f.hold();
        f.histories[0].resolve({ data: "\x1b[5n\x1b[6n", lastSequence: 4 });
        await tick();
        f.flushes.shift()?.resolve(undefined);
        await tick();
        f.attachment.forwardInput("x", f.send);
        expect(f.input).toEqual([]);
        f.release();
        await pending;
    });
    it("supplemental snapshot state remains inside the replay suppression window", async () => {
        const f = fixture();
        f.onWrite(() => f.attachment.forwardInput("x", f.send));
        const pending = f.attachment.ensureLoaded();
        f.snapshots[0].resolve({
            ...snapshot(),
            cursorHidden: true,
            kittyStack: [null, 5],
            mouseEncoding: "sgr",
        });
        await pending;
        expect(f.writes.join("")).toContain("\x1b[?1006h");
        expect(f.writes.join("")).toContain("\x1b[?25l");
        expect(f.input).toEqual([]);
    });
    it("live terminal replies are sent once after replay completes", async () => {
        const f = fixture();
        await f.load();
        f.onWrite(() => f.attachment.forwardInput("\x1b[0n", f.send));
        f.output(5, "\x1b[5n");
        expect(f.input).toEqual(["\x1b[0n"]);
    });
    it("a failed replacement preserves the last good screen and releases suppression", async () => {
        const f = fixture();
        await f.load();
        const good = [...f.writes];
        const pending = f.attachment.resync();
        f.snapshots[1].reject(new Error("offline"));
        await tick();
        f.histories[0].reject(new Error("offline"));
        await pending.then(
            () => {
                throw new Error("Expected rejection");
            },
            (error: unknown) => {
                expect(error).toMatchObject({ message: "offline" });
            },
        );
        expect(f.writes).toEqual(good);
        f.attachment.forwardInput("x", f.send);
        expect(f.input).toEqual(["x"]);
    });
    it("disposing during a pending snapshot never writes to the terminal", async () => {
        const f = fixture();
        const pending = f.attachment.ensureLoaded();
        f.attachment.dispose();
        f.snapshots[0].resolve(snapshot());
        await pending;
        expect(f.writes).toEqual([]);
        expect(f.actions).toEqual([]);
        f.attachment.forwardInput("x", f.send);
        expect(f.input).toEqual([]);
    });
    it("ensureLoaded is idempotent but resync fetches a fresh snapshot", async () => {
        const f = fixture();
        await f.load();
        await f.attachment.ensureLoaded();
        expect(f.snapshots.length).toBe(1);
        const pending = f.attachment.resync();
        f.snapshots[1].resolve(snapshot("new"));
        await pending;
        expect(f.snapshots.length).toBe(2);
        expect(f.writes[0]).toBe("new");
    });
});

describe("terminal attachment recovery", () => {
    it("a sequence gap buffers output and requests a fresh snapshot", async () => {
        const f = fixture();
        await f.load();
        f.output(5);
        f.output(6);
        const good = [...f.writes];
        f.output(8);
        expect(f.snapshots.length).toBe(2);
        expect(f.writes).toEqual(good);
        f.snapshots[1].resolve(snapshot("repaired", 8));
        await tick();
        expect(f.writes[0]).toBe("repaired");
        expect(f.histories.length).toBe(0);
    });
    it("another session counter never creates a gap in this session", async () => {
        const f = fixture();
        await f.load();
        f.output(100, "other", "s2");
        f.output(5);
        expect(f.snapshots.length).toBe(1);
        expect(f.writes.at(-1)).toBe("chunk5");
    });
    it("a snapshot watermark filters old chunks and flushes newer chunks once", async () => {
        const f = fixture();
        const p = f.attachment.ensureLoaded();
        f.output(4, "stale");
        f.output(5);
        f.output(6);
        f.output(5);
        f.snapshots[0].resolve(snapshot());
        await p;
        expect(f.writes.join("")).not.toContain("stale");
        expect(f.writes.filter((v) => v === "chunk5")).toHaveLength(1);
        expect(f.writes.filter((v) => v === "chunk6")).toHaveLength(1);
        f.output(7);
        expect(f.snapshots.length).toBe(1);
    });
    it("a lagging snapshot retains recent chunks already displayed before resync", async () => {
        const f = fixture();
        await f.load();
        f.output(5);
        f.output(6);
        const p = f.attachment.resync();
        expect(f.writes.at(-1)).toBe("chunk6");
        f.snapshots[1].resolve(snapshot("replacement"));
        await p;
        expect(f.writes.slice(-2)).toEqual(["chunk5", "chunk6"]);
        expect(f.histories.length).toBe(0);
    });
    it("an unbridgeable snapshot falls back to queued session history", async () => {
        const f = fixture();
        await f.load();
        f.output(5);
        f.output(6);
        f.output(8);
        f.snapshots[1].resolve(snapshot("incomplete"));
        await tick();
        expect(f.histories.length).toBe(1);
        expect(f.writes[0]).toBe("screen");
        f.histories[0].resolve({ data: "complete-history", lastSequence: 8 });
        await tick();
        expect(f.writes[0]).toBe("complete-history");
        expect(f.writes.join("")).not.toContain("chunk8");
    });
    it("duplicate output does not write twice or trigger recovery", async () => {
        const f = fixture();
        await f.load();
        f.output(5);
        f.output(5);
        f.output(4);
        expect(f.writes.filter((v) => v === "chunk5")).toHaveLength(1);
        expect(f.snapshots.length).toBe(1);
    });
    it("resync during an in flight attach coalesces into one follow up", async () => {
        const f = fixture();
        await f.load();
        const p = f.attachment.resync();
        const a = f.attachment.resync(),
            b = f.attachment.resync();
        expect(f.snapshots.length).toBe(2);
        f.snapshots[1].resolve(snapshot());
        await tick();
        expect(f.snapshots.length).toBe(3);
        f.snapshots[2].resolve(snapshot("latest"));
        await Promise.all([p, a, b]);
        expect(f.snapshots.length).toBe(3);
    });
    it("an exit marker during resync is shown once without changing the output sequence", async () => {
        const f = fixture();
        await f.load();
        const p = f.attachment.resync();
        f.output(5);
        f.attachment.receiveExit(0);
        f.output(6);
        f.snapshots[1].resolve(snapshot());
        await p;
        expect(f.writes.join("").match(/Process exited/g)).toHaveLength(1);
        f.output(7);
        expect(f.snapshots.length).toBe(2);
    });
    it("a failed resync keeps the good screen dirty for the next recovery trigger", async () => {
        const f = fixture();
        await f.load();
        const good = [...f.writes];
        const p = f.attachment.resync().catch(() => undefined);
        f.snapshots[1].reject(new Error("offline"));
        await tick();
        f.histories[0].reject(new Error("offline"));
        await p;
        expect(f.writes).toEqual(good);
        f.output(5);
        expect(f.snapshots.length).toBe(3);
        expect(f.writes).toEqual(good);
        f.snapshots[2].resolve(snapshot("recovered", 5));
        await tick();
        expect(f.writes[0]).toBe("recovered");
    });
    it("a null snapshot on a resync falls back to session history and repairs a missing tail with no later output", async () => {
        const f = fixture();
        await f.load();
        const p = f.attachment.resync();
        f.snapshots[1].resolve({ ...snapshot(), snapshot: null, lastSequence: 0 });
        await tick();
        expect(f.histories.length).toBe(1);
        f.histories[0].resolve({ data: "screen-and-missing-tail", lastSequence: 5 });
        await p;
        expect(f.writes[0]).toBe("screen-and-missing-tail");
        f.output(5, "duplicate-tail");
        expect(f.writes.join("")).not.toContain("duplicate-tail");
    });
    it("a new drop while parsing leaves recovery dirty without a tight retry loop", async () => {
        const f = fixture();
        await f.load();
        f.hold();
        const p = f.attachment.resync().catch(() => undefined);
        f.snapshots[1].resolve(snapshot());
        await tick();
        f.flushes.shift()?.resolve(undefined);
        await tick();
        f.output(6);
        f.release();
        await p;
        expect(f.snapshots.length).toBe(2);
        expect(f.writes.join("")).not.toContain("chunk6");
        f.output(7);
        expect(f.snapshots.length).toBe(3);
        f.snapshots[2].resolve(snapshot("complete", 7));
        await tick();
    });
    it("a resync requested during a failed replacement still runs", async () => {
        const f = fixture();
        await f.load();
        f.output(7);
        const p = f.attachment.resync().catch(() => undefined);
        expect(f.snapshots.length).toBe(2);
        f.snapshots[1].resolve(snapshot());
        await tick();
        f.histories[0].resolve({ data: "short-history", lastSequence: 4 });
        await tick();
        expect(f.snapshots.length).toBe(3);
        f.snapshots[2].resolve(snapshot("complete", 7));
        await p;
        expect(f.writes[0]).toBe("complete");
    });
    it("an incompatible non-null snapshot rejects without history fallback", async () => {
        const f = fixture();
        await f.load();
        const p = f.attachment.resync().catch((error: unknown) => error);
        f.snapshots[1].resolve({ snapshot: "legacy", lastSequence: 4 } as SessionSnapshotResponse);
        const error: unknown = await p;
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof Error ? error.message : "").toContain("Upgrade the remote backend");
        expect(f.histories.length).toBe(0);
        expect(f.writes[0]).toBe("screen");
    });
});

it("recent retention falling short uses queued history before resetting", async () => {
    const f = fixture();
    await f.load();
    f.output(5);
    f.output(6, "x".repeat(128 * 1024));
    const p = f.attachment.resync();
    f.snapshots[1].resolve(snapshot("lagging"));
    await tick();
    expect(f.histories.length).toBe(1);
    expect(f.writes[0]).toBe("screen");
    f.histories[0].resolve({ data: "retained-history", lastSequence: 6 });
    await p;
    expect(f.writes[0]).toBe("retained-history");
});

it("the snapshot establishes a resumed session baseline above one", async () => {
    const f = fixture();
    const p = f.attachment.ensureLoaded();
    f.output(37);
    f.snapshots[0].resolve(snapshot("resumed", 36));
    await p;
    f.output(38);
    expect(f.histories.length).toBe(0);
    expect(f.snapshots.length).toBe(1);
    expect(f.writes.slice(-2)).toEqual(["chunk37", "chunk38"]);
});

describe("terminal attachment grid", () => {
    const sized = (cols: number, revision: number, text = "screen", lastSequence = 5) => ({
        ...snapshot(text, lastSequence),
        grid: { cols, rows: 40, revision },
    });
    const empty = () => ({ ...snapshot(), snapshot: null, lastSequence: 0 });

    it("a size change keeps its place", async () => {
        const f = fixture();
        await f.load();
        f.actions.length = 0;
        f.output(5);
        f.grid(1, 5, 54);
        f.output(6);
        expect(f.actions).toEqual(["write:chunk5", "grid:54x40", "write:chunk6"]);
    });
    it("a snapshot's grid is set before its text", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.snapshots[0].resolve(sized(54, 1));
        await loading;
        expect(f.shown()).toEqual(["reset", "grid:54x40", "write:screen"]);
    });
    it("a size change during loading", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.grid(1, 5, 100);
        f.grid(3, 5, 54);
        f.output(6);
        f.snapshots[0].resolve(sized(180, 2));
        await loading;
        expect(f.shown()).toEqual([
            "reset",
            "grid:180x40",
            "write:screen",
            "grid:54x40",
            "write:chunk6",
        ]);
    });
    it("a size change between two outputs received during loading", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.output(6);
        f.grid(3, 6, 54);
        f.output(7);
        f.snapshots[0].resolve(sized(180, 2));
        await loading;
        expect(f.shown().slice(-3)).toEqual(["write:chunk6", "grid:54x40", "write:chunk7"]);
    });
    it("a size change while the snapshot is parsed", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.hold();
        f.snapshots[0].resolve(sized(180, 2));
        await tick();
        f.flushes.shift()?.resolve(undefined);
        await tick();
        f.grid(3, 5, 54);
        f.release();
        await loading;
        expect(f.shown().slice(-2)).toEqual(["write:screen", "grid:54x40"]);
    });
    it("a lagging snapshot repeats the size changes shown since", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.snapshots[0].resolve(sized(180, 2));
        await loading;
        f.output(6);
        f.grid(3, 6, 54);
        f.output(7);
        f.actions.length = 0;
        const recovery = f.attachment.resync();
        f.snapshots[1].resolve(sized(180, 2));
        await recovery;
        expect(f.shown()).toEqual([
            "reset",
            "grid:180x40",
            "write:screen",
            "write:chunk6",
            "grid:54x40",
            "write:chunk7",
        ]);
    });
    it("a size change after output that never arrived asks for a snapshot", async () => {
        const f = fixture();
        await f.load();
        f.grid(1, 5, 54);
        expect(f.snapshots).toHaveLength(2);
        expect(f.shown()).not.toContain("grid:54x40");
        f.snapshots[1].resolve(sized(54, 1, "repaired"));
        await tick();
        expect(f.shown().slice(-2)).toEqual(["grid:54x40", "write:repaired"]);
    });
    it("a size change already in the snapshot is not repeated", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.snapshots[0].resolve(sized(54, 3));
        await loading;
        f.actions.length = 0;
        f.grid(3, 5, 54);
        f.grid(2, 5, 100);
        expect(f.actions).toEqual([]);
    });
    it("another session's size change is ignored", async () => {
        const f = fixture();
        await f.load();
        f.attachment.receiveGrid({ sessionId: "s2", revision: 1, sequence: 4, cols: 54, rows: 40 });
        expect(f.shown()).not.toContain("grid:54x40");
    });
    it("a lost connection forgets size changes of the process before", async () => {
        const f = fixture();
        await f.load();
        f.grid(7, 4, 54);
        f.actions.length = 0;
        const recovery = f.attachment.reconnect();
        f.snapshots[1].resolve(sized(180, 1));
        await recovery;
        expect(f.shown()).toEqual(["reset", "grid:180x40", "write:screen"]);
    });
    it("a restarted backend counts its size changes from the start", async () => {
        const f = fixture();
        await f.load();
        f.grid(7, 4, 54);
        const recovery = f.attachment.reconnect();
        f.grid(1, 5, 60);
        f.snapshots[1].resolve(sized(180, 0));
        await recovery;
        expect(f.shown().slice(-3)).toEqual(["grid:180x40", "write:screen", "grid:60x40"]);
    });
    it("a snapshot without a grid never sets one", async () => {
        const f = fixture();
        await f.load();
        f.output(5);
        expect(f.shown().filter((action) => action.startsWith("grid"))).toEqual([]);
    });
    it("a live terminal waits for its snapshot", async () => {
        const f = fixture();
        await f.load();
        f.setLive(true);
        f.actions.length = 0;
        const recovery = f.attachment.resync();
        f.snapshots[1].resolve(empty());
        await tick();
        expect(f.waits.map((wait) => wait.ms)).toEqual([1000]);
        expect(f.shown()).toEqual([]);
        f.waits.shift()?.done();
        await tick();
        f.snapshots[2].resolve(sized(54, 1, "ready"));
        await recovery;
        expect(f.histories).toHaveLength(0);
        expect(f.shown()).toEqual(["reset", "grid:54x40", "write:ready"]);
    });
    it("a live terminal falls back to history after three more tries", async () => {
        const f = fixture();
        f.setLive(true);
        const loading = f.attachment.ensureLoaded();
        for (let attempt = 0; attempt < 3; attempt++) {
            f.snapshots[attempt].resolve(empty());
            await tick();
            f.waits.shift()?.done();
            await tick();
        }
        expect(f.histories).toHaveLength(0);
        f.snapshots[3].resolve(empty());
        await tick();
        expect(f.waits).toHaveLength(0);
        f.histories[0].resolve({ data: "history", lastSequence: 4 });
        await loading;
        expect(f.writes).toEqual(["history"]);
    });
    it("an older backend's empty snapshot uses history at once", async () => {
        const f = fixture();
        const loading = f.attachment.ensureLoaded();
        f.snapshots[0].resolve(empty());
        await tick();
        expect(f.waits).toHaveLength(0);
        f.histories[0].resolve({ data: "history", lastSequence: 4 });
        await loading;
        expect(f.writes).toEqual(["history"]);
    });
    it("a reconnect doesn't wait for the next try", async () => {
        const f = fixture();
        await f.load();
        f.setLive(true);
        const resync = f.attachment.resync();
        f.snapshots[1].resolve(empty());
        await tick();
        const recovery = f.attachment.reconnect();
        await tick();
        expect(f.waits).toHaveLength(0);
        expect(f.snapshots).toHaveLength(3);
        f.snapshots[2].resolve(sized(54, 1, "ready"));
        await tick();
        f.snapshots[3]?.resolve(sized(54, 1, "ready"));
        await Promise.all([resync, recovery]);
        expect(f.writes).toEqual(["ready"]);
    });
    it("disposing ends the wait", async () => {
        const f = fixture();
        f.setLive(true);
        const loading = f.attachment.ensureLoaded();
        f.snapshots[0].resolve(empty());
        await tick();
        f.attachment.dispose();
        await loading;
        expect(f.waits).toHaveLength(0);
        expect(f.snapshots).toHaveLength(1);
    });
});
