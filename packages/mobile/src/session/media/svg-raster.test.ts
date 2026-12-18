import { describe, expect, test } from "bun:test";

import { createSvgRasteriser, rasterBox, type SvgRasteriserDeps } from "./svg-raster";

const XML = '<svg viewBox="0 0 30 10"></svg>';

function setup(options?: { readFails?: boolean; writeFails?: boolean }) {
    const deleted: string[] = [];
    const written: string[] = [];
    const timers: { ms: number; fire: () => void; cancelled: boolean }[] = [];
    const deps: SvgRasteriserDeps = {
        readSvg: async (uri) => {
            if (options?.readFails) throw new Error(`unreadable ${uri}`);
            return { xml: XML, width: 30, height: 10 };
        },
        pixelRatio: () => 2,
        writePng: async (base64) => {
            if (options?.writeFails) throw new Error("disk full");
            written.push(base64);
            return `file:///cache/raster-${written.length}.png`;
        },
        deleteFile: (uri) => deleted.push(uri),
        startTimer: (ms, fire) => {
            const timer = { ms, fire, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    };
    return { rasteriser: createSvgRasteriser(deps), deleted, written, timers };
}

/** The message a promise rejects with; fails the test when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<string> {
    try {
        await promise;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected a rejection");
}

/** Lets the rasteriser's awaited steps run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("rasterBox", () => {
    test("fits the long side to maxPixel device pixels, in points", () => {
        expect(rasterBox({ width: 30, height: 10 }, 2048, 2)).toEqual({ width: 1024, height: 341 });
        expect(rasterBox({ width: 10, height: 40 }, 2048, 3)).toEqual({ width: 170, height: 682 });
    });

    test("never draws below one point", () => {
        expect(rasterBox({ width: 10_000, height: 1 }, 2048, 2)).toEqual({
            width: 1024,
            height: 1,
        });
    });

    test("an empty or invalid size has no box", () => {
        expect(rasterBox({ width: 0, height: 10 }, 2048, 2)).toBeNull();
        expect(rasterBox({ width: Number.NaN, height: 10 }, 2048, 2)).toBeNull();
    });
});

describe("createSvgRasteriser", () => {
    test("the host draws the job; its PNG is written and deleted once on release", async () => {
        const { rasteriser, deleted, written } = setup();
        const result = rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        const job = rasteriser.current();
        expect(job).toMatchObject({ xml: XML, width: 1024, height: 341 });
        rasteriser.complete(job?.id ?? -1, "QUJD");
        const file = await result;
        expect(written).toEqual(["QUJD"]);
        expect(file.uri).toBe("file:///cache/raster-1.png");
        expect(rasteriser.current()).toBeNull();
        file.release();
        file.release();
        expect(deleted).toEqual(["file:///cache/raster-1.png"]);
    });

    test("jobs run one at a time, in order", async () => {
        const { rasteriser } = setup();
        const first = rasteriser.rasterise("file:///a.svg", 2048);
        const second = rasteriser.rasterise("file:///b.svg", 2048);
        await flush();
        const firstJob = rasteriser.current();
        rasteriser.complete(firstJob?.id ?? -1, "AA==");
        await first;
        const secondJob = rasteriser.current();
        expect(secondJob?.id).not.toBe(firstJob?.id);
        rasteriser.complete(secondJob?.id ?? -1, "AQ==");
        expect((await second).uri).toBe("file:///cache/raster-2.png");
    });

    test("an empty drawing rejects and the queue moves on", async () => {
        const { rasteriser, written } = setup();
        const result = rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        rasteriser.complete(rasteriser.current()?.id ?? -1, null);
        expect(await rejection(result)).not.toBe("");
        expect(written).toEqual([]);
        expect(rasteriser.current()).toBeNull();
    });

    test("a stale completion is ignored", async () => {
        const { rasteriser } = setup();
        void rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        const job = rasteriser.current();
        rasteriser.complete((job?.id ?? 0) + 100, "AA==");
        expect(rasteriser.current()).toBe(job);
    });

    test("no host drawing within the timeout rejects (no host mounted)", async () => {
        const { rasteriser, timers } = setup();
        const result = rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        expect(timers).toHaveLength(1);
        timers[0]?.fire();
        expect(await rejection(result)).not.toBe("");
        expect(rasteriser.current()).toBeNull();
    });

    test("a completed job cancels its timer", async () => {
        const { rasteriser, timers } = setup();
        const result = rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        rasteriser.complete(rasteriser.current()?.id ?? -1, "AA==");
        await result;
        expect(timers[0]?.cancelled).toBe(true);
    });

    test("an unreadable SVG rejects without a job", async () => {
        const { rasteriser } = setup({ readFails: true });
        expect(await rejection(rasteriser.rasterise("file:///a.svg", 2048))).not.toBe("");
        expect(rasteriser.current()).toBeNull();
    });

    test("a failed write rejects", async () => {
        const { rasteriser } = setup({ writeFails: true });
        const result = rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        rasteriser.complete(rasteriser.current()?.id ?? -1, "AA==");
        expect(await rejection(result)).toBe("disk full");
    });

    test("subscribers hear every change of the current job", async () => {
        const { rasteriser } = setup();
        let calls = 0;
        const unsubscribe = rasteriser.subscribe(() => {
            calls += 1;
        });
        const result = rasteriser.rasterise("file:///a.svg", 2048);
        await flush();
        expect(calls).toBe(1);
        rasteriser.complete(rasteriser.current()?.id ?? -1, "AA==");
        await result;
        expect(calls).toBe(2);
        unsubscribe();
        void rasteriser.rasterise("file:///b.svg", 2048);
        await flush();
        expect(calls).toBe(2);
    });
});
