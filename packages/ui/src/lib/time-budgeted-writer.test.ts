import { afterEach, describe, expect, it } from "bun:test";
import { Terminal } from "@xterm/xterm";
import { TimeBudgetedWriter } from "./time-budgeted-writer";

type WriteCall = { data: string; callback?: () => void };

class FakeTerminal {
    writes: WriteCall[] = [];

    write(data: string, callback?: () => void): void {
        this.writes.push({ data, callback });
    }
}

describe("TimeBudgetedWriter", () => {
    const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

    let nextAnimationFrameId = 0;
    let scheduledFrame: FrameRequestCallback | null = null;

    afterEach(() => {
        scheduledFrame = null;
        nextAnimationFrameId = 0;
        globalThis.requestAnimationFrame = originalRequestAnimationFrame;
        globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    });

    function setup() {
        globalThis.requestAnimationFrame = (callback) => {
            scheduledFrame = callback;
            return ++nextAnimationFrameId;
        };
        globalThis.cancelAnimationFrame = () => {};
        const term = new FakeTerminal();
        return {
            term,
            writer: new TimeBudgetedWriter(term as never),
            frame: () => scheduledFrame?.(0),
        };
    }

    it("a size change comes after the text before it and before the text after it", async () => {
        const { frame } = setup();
        const term = new Terminal({ cols: 20, rows: 10, allowProposedApi: true });
        const writer = new TimeBudgetedWriter(term);
        // Each asks for a column that only one of the sizes has.
        writer.write(`${"a".repeat(19)}\x1b[1;20Hb\r\n`);
        writer.setGrid(() => term.resize(10, 10));
        writer.write("\x1b[5;15HX");
        const done = writer.flush();
        expect(term.cols).toBe(20);
        frame();
        await done;
        const row = (y: number) => term.buffer.active.getLine(y)?.translateToString(true);
        expect([0, 1, 4].map(row)).toEqual(["aaaaaaaaaa", "aaaaaaaaab", "         X"]);
        term.dispose();
    });

    it("a size change without text around it is applied, and flush waits for it", async () => {
        const { term, writer, frame } = setup();
        let applied = false;
        writer.setGrid(() => {
            applied = true;
        });
        let settled = false;
        const pending = writer.flush().then(() => {
            settled = true;
        });
        frame();
        await Promise.resolve();
        expect([applied, settled]).toEqual([false, false]);
        for (const { callback } of term.writes) callback?.();
        await pending;
        expect(applied).toBe(true);
    });

    it("a disposed writer still writes its text, but changes no size", () => {
        const { term, writer } = setup();
        let applied = false;
        writer.write("one");
        writer.setGrid(() => {
            applied = true;
        });
        writer.write("two");
        writer.dispose();
        for (const { callback } of term.writes) callback?.();
        expect(term.writes.map(({ data }) => data).join("")).toBe("onetwo");
        expect(applied).toBe(false);
    });

    it("flush waits for xterm when the JavaScript buffer is already empty", async () => {
        const { term, writer, frame } = setup();
        writer.write("hello");
        frame();
        let settled = false;
        const pending = writer.flush().then(() => {
            settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);
        term.writes[1].callback?.();
        await pending;
        expect(settled).toBe(true);
    });

    it("an earlier sentinel cannot resolve flush while a later frame is unparsed", async () => {
        const { term, writer, frame } = setup();
        writer.write("first");
        frame();
        writer.write("second");
        let settled = false;
        const pending = writer.flush().then(() => {
            settled = true;
        });
        frame();
        term.writes[1].callback?.();
        await Promise.resolve();
        expect(settled).toBe(false);
        term.writes[3].callback?.();
        await pending;
        expect(settled).toBe(true);
    });

    it("an empty animation frame cannot resolve flush before pending sentinels", async () => {
        const { term, writer, frame } = setup();
        writer.write("hello");
        frame();
        let settled = false;
        const pending = writer.flush().then(() => {
            settled = true;
        });
        frame();
        await Promise.resolve();
        expect(settled).toBe(false);
        term.writes[1].callback?.();
        await pending;
        expect(settled).toBe(true);
    });

    it("invokes write hooks around a frame and resolves flush after xterm processes the sentinel", async () => {
        globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number => {
            scheduledFrame = callback;
            nextAnimationFrameId += 1;
            return nextAnimationFrameId;
        };
        globalThis.cancelAnimationFrame = () => {};

        const term = new FakeTerminal();
        const writer = new TimeBudgetedWriter(term as never);
        const events: string[] = [];

        writer.onBeforeWrite = () => {
            events.push("before");
        };
        writer.onDidWrite = (bufferDrained: boolean) => {
            events.push(`after:${bufferDrained ? "drained" : "pending"}`);
        };

        writer.write("hello");
        const flushPromise = writer.flush().then(() => {
            events.push("flushed");
        });

        expect(scheduledFrame).not.toBeNull();
        expect(events).toEqual([]);

        scheduledFrame?.(0);

        expect(term.writes.map((call) => call.data)).toEqual(["hello", ""]);
        expect(events).toEqual(["before"]);

        term.writes[1]?.callback?.();
        await flushPromise;

        expect(events).toEqual(["before", "after:drained", "flushed"]);
    });
});
