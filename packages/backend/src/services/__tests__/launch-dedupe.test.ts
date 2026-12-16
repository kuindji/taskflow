import { describe, expect, test } from "bun:test";
import { createLaunchDedupe } from "../launch-dedupe";

describe("createLaunchDedupe", () => {
    test("forgets a completed launch after the TTL", async () => {
        let now = 0;
        const dedupe = createLaunchDedupe<number>({ ttlMs: 1000, maxEntries: 10, now: () => now });
        let starts = 0;
        const start = async () => ++starts;

        expect(await dedupe.run("k", "f", start)).toBe(1);
        now = 999;
        expect(await dedupe.run("k", "f", start)).toBe(1);
        now = 2000;
        expect(await dedupe.run("k", "f", start)).toBe(2);
    });

    test("drops the oldest completed launches past maxEntries but never an in-flight one", async () => {
        const dedupe = createLaunchDedupe<string>({ ttlMs: 60_000, maxEntries: 2, now: () => 0 });
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let pendingStarts = 0;
        const pending = dedupe.run("pending", "f", async () => {
            pendingStarts += 1;
            await gate;
            return "pending";
        });
        await dedupe.run("a", "f", async () => "a");
        await dedupe.run("b", "f", async () => "b");
        await dedupe.run("c", "f", async () => "c");

        let aStarts = 0;
        await dedupe.run("a", "f", async () => {
            aStarts += 1;
            return "a2";
        });
        expect(aStarts).toBe(1);

        const joined = dedupe.run("pending", "f", async () => {
            pendingStarts += 1;
            return "duplicate";
        });
        release();
        expect(await joined).toBe("pending");
        expect(await pending).toBe("pending");
        expect(pendingStarts).toBe(1);
    });

    test("keeps a launch past the TTL while its result is still live", async () => {
        let now = 0;
        const live = new Set<number>();
        const dedupe = createLaunchDedupe<number>({
            ttlMs: 1000,
            maxEntries: 1,
            now: () => now,
            keep: (value) => live.has(value),
        });
        let starts = 0;
        const start = async () => {
            starts += 1;
            live.add(starts);
            return starts;
        };

        expect(await dedupe.run("k", "f", start)).toBe(1);
        // Other launches past maxEntries and TTL do not push out a live one.
        await dedupe.run("other-1", "f", start);
        await dedupe.run("other-2", "f", start);
        now = 5000;
        expect(await dedupe.run("k", "f", start)).toBe(1);

        live.delete(1);
        expect(await dedupe.run("k", "f", start)).toBe(starts);
        expect(starts).toBe(4);
    });
});
