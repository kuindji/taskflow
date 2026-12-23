import { expect, test } from "bun:test";
import type { UnsavedReport } from "@taskflow/shared";
import { createWindowFreeze } from "./window-freeze";

const REPORT: UnsavedReport = { revision: 3, items: [{ id: "f", label: "notes.md" }] };

function setup(options: { window?: boolean; saveBounds?: () => Promise<unknown> } = {}) {
    const sent: unknown[][] = [];
    const window = { webContents: { send: (...args: unknown[]) => void sent.push(args) } };
    const freeze = createWindowFreeze({
        getWindow: () => (options.window === false ? null : window),
        saveBounds: options.saveBounds ?? (() => Promise.resolve()),
        timeoutMs: 20,
    });
    return { freeze, sent, lastId: () => sent.at(-1)?.[1] };
}

test("asks the window and returns its unsaved work", async () => {
    const { freeze, sent, lastId } = setup();
    const report = freeze.freeze();
    expect(sent).toEqual([["freeze-window", expect.any(Number)]]);
    freeze.answered(lastId(), REPORT);
    expect(await report).toEqual(REPORT);
    freeze.release();
    expect(sent.at(-1)).toEqual(["release-window"]);
});

test("waits until the window bounds are saved", async () => {
    let saved = false;
    const { freeze, lastId } = setup({
        saveBounds: async () => {
            await Bun.sleep(10);
            saved = true;
        },
    });
    const report = freeze.freeze();
    freeze.answered(lastId(), REPORT);
    await report;
    expect(saved).toBe(true);
});

test("null when the window doesn't answer in time", async () => {
    expect(await setup().freeze.freeze()).toBeNull();
});

test("an answer counts only for its own freeze, and only if it makes sense", async () => {
    const { freeze, lastId } = setup();
    const first = freeze.freeze();
    const firstId = lastId();
    const second = freeze.freeze();
    freeze.answered(firstId, REPORT);
    freeze.answered(lastId(), { revision: 1 });
    freeze.answered(lastId(), null);
    expect(await first).toEqual(REPORT);
    expect(await second).toBeNull();
});

test("nothing is unsaved without a window, or once it closes", async () => {
    expect((await setup({ window: false }).freeze.freeze())?.items).toEqual([]);
    const { freeze } = setup();
    const report = freeze.freeze();
    freeze.windowClosed();
    expect((await report)?.items).toEqual([]);
});
