import { describe, expect, test } from "bun:test";
import type { SimInputMessage } from "@taskflow/shared";
import { createInputQueue } from "../../../src/services/sim/input-queue";

describe("createInputQueue", () => {
    test("preserves strict FIFO order and coalesces consecutive queued touch moves without dropping down/up", async () => {
        const seen: SimInputMessage[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });

        const queue = createInputQueue(async (msg) => {
            seen.push(msg);
            if (seen.length === 1) await firstGate;
        });

        const p1 = queue.enqueue({
            type: "touch",
            action: "down",
            x: 0.1,
            y: 0.1,
            geometryEpoch: 1,
        });
        const p2 = queue.enqueue({
            type: "touch",
            action: "move",
            x: 0.2,
            y: 0.2,
            geometryEpoch: 1,
        });
        const p3 = queue.enqueue({
            type: "touch",
            action: "move",
            x: 0.3,
            y: 0.3,
            geometryEpoch: 1,
        });
        const p4 = queue.enqueue({
            type: "touch",
            action: "move",
            x: 0.4,
            y: 0.4,
            geometryEpoch: 1,
        });
        const p5 = queue.enqueue({ type: "touch", action: "up", x: 0.4, y: 0.4, geometryEpoch: 1 });

        releaseFirst();
        await Promise.all([p1, p2, p3, p4, p5]);

        expect(seen).toEqual([
            { type: "touch", action: "down", x: 0.1, y: 0.1, geometryEpoch: 1 },
            { type: "touch", action: "move", x: 0.4, y: 0.4, geometryEpoch: 1 },
            { type: "touch", action: "up", x: 0.4, y: 0.4, geometryEpoch: 1 },
        ]);
    });

    test("cancel drains pending promises without dispatching them", async () => {
        const seen: SimInputMessage[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const queue = createInputQueue(async (msg) => {
            seen.push(msg);
            if (seen.length === 1) await firstGate;
        });

        const p1 = queue.enqueue({ type: "button", button: "home" });
        const p2 = queue.enqueue({ type: "button", button: "lock" });
        queue.cancel();
        releaseFirst();
        await Promise.all([p1, p2]);

        expect(seen).toEqual([{ type: "button", button: "home" }]);
    });

    test("resolves superseded coalesced moves immediately without recursive closure chains", async () => {
        const seen: SimInputMessage[] = [];
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const queue = createInputQueue(async (msg) => {
            seen.push(msg);
            if (seen.length === 1) await firstGate;
        });

        const first = queue.enqueue({
            type: "touch",
            action: "down",
            x: 0,
            y: 0,
            geometryEpoch: 1,
        });
        let settledEarly = 0;
        let lastMove!: Promise<void>;
        for (let i = 1; i <= 500; i++) {
            const p = queue.enqueue({
                type: "touch",
                action: "move",
                x: i / 500,
                y: i / 500,
                geometryEpoch: 1,
            });
            if (i < 500) {
                void p.then(() => {
                    settledEarly += 1;
                });
            }
            lastMove = p;
        }
        await Promise.resolve();
        expect(settledEarly).toBe(499);

        releaseFirst();
        await Promise.all([first, lastMove]);
        expect(seen).toEqual([
            { type: "touch", action: "down", x: 0, y: 0, geometryEpoch: 1 },
            { type: "touch", action: "move", x: 1, y: 1, geometryEpoch: 1 },
        ]);
    });
});
