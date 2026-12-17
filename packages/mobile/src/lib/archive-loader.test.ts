import { describe, expect, test } from "bun:test";
import { createArchiveLoader } from "./archive-loader";

function controlled() {
    const pending: Array<(ok: boolean) => void> = [];
    let calls = 0;
    const load = () => {
        calls += 1;
        return new Promise<boolean>((resolve) => pending.push(resolve));
    };
    return { load, pending, calls: () => calls };
}

describe("createArchiveLoader", () => {
    test("a failed first load, then reconnected(true) → loads again", async () => {
        const c = controlled();
        const loader = createArchiveLoader(c.load);
        const first = loader.refresh();
        c.pending[0]?.(false);
        expect(await first).toBe(false);
        loader.reconnected(true);
        expect(c.calls()).toBe(2);
    });

    test("two refresh() calls while one is pending → one load", async () => {
        const c = controlled();
        const loader = createArchiveLoader(c.load);
        const a = loader.refresh();
        const b = loader.refresh();
        expect(c.calls()).toBe(1);
        c.pending[0]?.(true);
        expect(await a).toBe(true);
        expect(await b).toBe(true);
        void loader.refresh();
        expect(c.calls()).toBe(2);
    });

    test("reconnected(false) → no load", () => {
        const c = controlled();
        createArchiveLoader(c.load).reconnected(false);
        expect(c.calls()).toBe(0);
    });
});
