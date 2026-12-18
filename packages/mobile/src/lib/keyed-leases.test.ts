import { describe, expect, test } from "bun:test";

import { createKeyedLeases } from "./keyed-leases";

function lease() {
    const state = { released: 0 };
    return { state, release: () => void state.released++ };
}

describe("keyed leases", () => {
    test("a lease of the current key is held until the key changes", () => {
        const leases = createKeyedLeases();
        leases.setKey("k1");
        const a = lease();
        expect(leases.hold("k1", "a.jpg", a.release)).toBe(true);
        expect(a.state.released).toBe(0);
        leases.setKey("k1"); // same key: nothing happens
        expect(a.state.released).toBe(0);
        leases.setKey("k2");
        expect(a.state.released).toBe(1);
    });

    test("a completion for a superseded key is released at once", () => {
        const leases = createKeyedLeases();
        leases.setKey("k1");
        leases.setKey("k2");
        const late = lease();
        expect(leases.hold("k1", "a.jpg", late.release)).toBe(false);
        expect(late.state.released).toBe(1);
    });

    test("one lease per file: a second one is released at once", () => {
        const leases = createKeyedLeases();
        leases.setKey("k1");
        const first = lease();
        const second = lease();
        leases.hold("k1", "a.jpg", first.release);
        expect(leases.hold("k1", "a.jpg", second.release)).toBe(false);
        expect(second.state.released).toBe(1);
        expect(first.state.released).toBe(0);
    });

    test("no key (unmounted) releases everything; a later key holds again", () => {
        const leases = createKeyedLeases();
        leases.setKey("k1");
        const a = lease();
        leases.hold("k1", "a.jpg", a.release);
        leases.setKey(null);
        expect(a.state.released).toBe(1);
        const late = lease();
        expect(leases.hold("k1", "b.jpg", late.release)).toBe(false);
        // A strict-mode remount sets the same key again.
        leases.setKey("k1");
        const b = lease();
        expect(leases.hold("k1", "b.jpg", b.release)).toBe(true);
        expect(b.state.released).toBe(0);
    });
});
