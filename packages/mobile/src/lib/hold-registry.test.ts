import { describe, expect, test } from "bun:test";
import { createHoldRegistry } from "./hold-registry";

function probe() {
    const log: string[] = [];
    return {
        log,
        start: (label: string) => () => log.push(`start ${label}`),
        stop: (label: string) => () => log.push(`stop ${label}`),
    };
}

describe("createHoldRegistry", () => {
    test("two acquires of one key start once; the last release stops once", () => {
        const registry = createHoldRegistry();
        const p = probe();
        const a = registry.acquire("k", "live", p.start("live"), p.stop("live"));
        const b = registry.acquire("k", "live", p.start("live"), p.stop("live"));
        expect(p.log).toEqual(["start live"]);
        a();
        expect(p.log).toEqual(["start live"]);
        b();
        expect(p.log).toEqual(["start live", "stop live"]);
    });
    test("a release is idempotent", () => {
        const registry = createHoldRegistry();
        const p = probe();
        const a = registry.acquire("k", "live", p.start("live"), p.stop("live"));
        const b = registry.acquire("k", "live", p.start("live"), p.stop("live"));
        a();
        a();
        expect(p.log).toEqual(["start live"]);
        b();
        expect(p.log).toEqual(["start live", "stop live"]);
    });
    test("a different kind stops the old hold before starting the new one", () => {
        const registry = createHoldRegistry();
        const p = probe();
        const transcript = registry.acquire("k", "transcript", p.start("t"), p.stop("t"));
        const live = registry.acquire("k", "live", p.start("l"), p.stop("l"));
        expect(p.log).toEqual(["start t", "stop t", "start l"]);
        transcript();
        expect(p.log).toEqual(["start t", "stop t", "start l"]);
        live();
        expect(p.log).toEqual(["start t", "stop t", "start l", "stop l"]);
    });
    test("keys are independent", () => {
        const registry = createHoldRegistry();
        const p = probe();
        const a = registry.acquire("a", "live", p.start("a"), p.stop("a"));
        registry.acquire("b", "live", p.start("b"), p.stop("b"));
        a();
        expect(p.log).toEqual(["start a", "start b", "stop a"]);
    });
});
