import { expect, test } from "bun:test";
import { createBrowserSlots } from "../browser-slots";
test("two permits, queued abort, and running cleanup retain permits", async () => {
    const slots = createBrowserSlots(2);
    const a = new AbortController(),
        b = new AbortController(),
        c = new AbortController();
    let active = 0,
        max = 0;
    const releases: (() => void)[] = [];
    const work = async () => {
        active++;
        max = Math.max(max, active);
        await new Promise<void>((r) => releases.push(r));
        active--;
    };
    const first = slots.run(a.signal, work),
        second = slots.run(b.signal, work);
    let started = false;
    const third = slots.run(c.signal, async () => {
        started = true;
    });
    c.abort();
    expect(await third.catch((error: unknown) => error)).toBeInstanceOf(Error);
    expect(started).toBe(false);
    releases[0]();
    await first;
    releases[1]();
    await second;
    expect(max).toBe(2);
    const running = new AbortController();
    let cleaned = false;
    const cleanup = slots.run(running.signal, async (signal) => {
        await new Promise<void>((r) =>
            signal.addEventListener(
                "abort",
                () =>
                    setTimeout(() => {
                        cleaned = true;
                        r();
                    }, 50),
                { once: true },
            ),
        );
    });
    const held = slots.run(a.signal, work);
    const next = slots.run(b.signal, async () => {
        expect(cleaned).toBe(true);
    });
    await Promise.resolve();
    running.abort();
    await cleanup;
    await next;
    releases[2]();
    await held;
});
