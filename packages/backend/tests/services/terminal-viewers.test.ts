import { describe, expect, it } from "bun:test";
import type { TerminalGrid, ThemeColors } from "@taskflow/shared";
import {
    PHONE_SILENCE_MS,
    createTerminalViewers,
    type TerminalViewerClient,
} from "../../src/services/terminal-viewers";
import { themeColors } from "../theme-colors";

const desktop: TerminalViewerClient = { clientId: "desktop", mobile: false };
const laptop: TerminalViewerClient = { clientId: "laptop", mobile: false };
const phone: TerminalViewerClient = { clientId: "phone", mobile: true };
const big = { cols: 180, rows: 50 };
const narrow = { cols: 54, rows: 60 };
const both = { cols: 54, rows: 50 };

function fixture(initial: TerminalGrid | null = { cols: 80, rows: 24 }) {
    let grid = initial;
    let time = 0;
    const timers = new Set<{ at: number; callback: () => void }>();
    const grids: TerminalGrid[] = [];
    const answering: (ThemeColors | null)[] = [];
    const viewers = createTerminalViewers({
        gridOf: () => grid,
        applyGrid(_sessionId, next) {
            grid = next;
            grids.push(next);
        },
        applyAnswering: (_sessionId, colors) => void answering.push(colors),
        now: () => time,
        schedule(callback, ms) {
            const timer = { at: time + ms, callback };
            timers.add(timer);
            return () => timers.delete(timer);
        },
    });
    return {
        viewers,
        grids,
        answering,
        setGrid(next: TerminalGrid | null) {
            grid = next;
        },
        advance(ms: number) {
            const end = time + ms;
            for (;;) {
                const next = [...timers]
                    .filter((timer) => timer.at <= end)
                    .sort((a, b) => a.at - b.at)[0];
                if (!next) break;
                timers.delete(next);
                time = next.at;
                next.callback();
            }
            time = end;
        },
        timers,
    };
}

describe("terminal size", () => {
    it("the smallest cols and rows win", () => {
        const f = fixture();
        expect(f.viewers.attach(desktop, "s1", big)).toEqual(big);
        expect(f.viewers.attach(laptop, "s1", narrow)).toEqual(both);
        expect(f.grids).toEqual([big, both]);
    });
    it("a viewer that detaches gives the size back", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.grids.length = 0;
        f.viewers.detach("phone", "s1");
        f.viewers.detach("phone", "s1");
        expect(f.grids).toEqual([big]);
    });
    it("a viewer that disconnects gives the size back", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.grids.length = 0;
        f.viewers.disconnect("phone");
        f.viewers.disconnect("phone");
        expect(f.grids).toEqual([big]);
    });
    it("without sizes the last grid stays", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.grids.length = 0;
        expect(f.viewers.attach(desktop, "s1", null)).toEqual(big);
        expect(f.grids).toEqual([]);
    });
    it("the same size again changes nothing", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(desktop, "s1", { ...big });
        expect(f.grids).toEqual([big]);
    });
    it("terminals don't share sizes", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s2", narrow);
        expect(f.grids).toEqual([big, narrow]);
    });
    it("an older desktop still sets the size when nobody is attached", () => {
        const f = fixture();
        f.viewers.legacyResize("s1", big);
        expect(f.grids).toEqual([big]);
        f.viewers.attach(phone, "s1", narrow);
        f.viewers.legacyResize("s1", { cols: 160, rows: 45 });
        expect(f.grids).toEqual([big, narrow]);
        f.viewers.detach("phone", "s1");
        expect(f.grids).toEqual([big, narrow, { cols: 160, rows: 45 }]);
    });
    it("an invalid size is refused", () => {
        const f = fixture();
        for (const cols of [Number.NaN, 0, -1, 80.5, 1001]) {
            expect(() => f.viewers.attach(desktop, "s1", { cols, rows: 24 })).toThrow(
                "Invalid terminal size",
            );
            expect(() => f.viewers.legacyResize("s1", { cols: 80, rows: cols })).toThrow(
                "Invalid terminal size",
            );
        }
        expect(f.grids).toEqual([]);
        expect(f.viewers.isAttached("desktop", "s1")).toBe(false);
    });
});

describe("silent phones", () => {
    it("a silent phone counts as gone after 35 s and is back with its next message", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.grids.length = 0;
        f.advance(PHONE_SILENCE_MS - 1);
        expect(f.grids).toEqual([]);
        f.advance(1);
        expect(f.grids).toEqual([big]);
        f.viewers.noteActivity("phone");
        expect(f.grids).toEqual([big, both]);
        f.advance(PHONE_SILENCE_MS);
        expect(f.grids).toEqual([big, both, big]);
    });
    it("a phone that keeps talking keeps its size", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.grids.length = 0;
        for (let i = 0; i < 6; i++) {
            f.advance(15_000);
            f.viewers.noteActivity("phone");
        }
        expect(f.grids).toEqual([]);
    });
    it("a silent desktop doesn't lapse", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", narrow);
        f.viewers.attach(laptop, "s1", big);
        f.grids.length = 0;
        f.advance(PHONE_SILENCE_MS * 10);
        expect(f.grids).toEqual([]);
    });
    it("nothing is left running for a phone that is gone", () => {
        const f = fixture();
        f.viewers.attach(phone, "s1", narrow);
        f.viewers.disconnect("phone");
        expect(f.timers.size).toBe(0);
    });
});

describe("who answers", () => {
    const light = themeColors("#ffffff");
    const dark = themeColors("#101010");

    it("the backend answers once a phone attached, with or without a size", () => {
        for (const size of [narrow, null]) {
            const f = fixture();
            f.viewers.setColors("phone", dark);
            f.viewers.attach(phone, "s1", size);
            expect(f.answering).toEqual([dark]);
        }
    });
    it("desktops alone keep answering themselves", () => {
        const f = fixture();
        f.viewers.setColors("desktop", dark);
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(laptop, "s1", narrow);
        f.viewers.detach("laptop", "s1");
        expect(f.answering).toEqual([]);
    });
    it("the colours are the phone's, then those of the client that attached last", () => {
        const f = fixture();
        const other = themeColors("#202020");
        f.viewers.setColors("phone", light);
        f.viewers.setColors("desktop", dark);
        f.viewers.setColors("laptop", other);
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.viewers.attach(laptop, "s1", big);
        expect(f.answering).toEqual([light]);
        f.viewers.detach("phone", "s1");
        expect(f.answering).toEqual([light, other]);
    });
    it("a theme change reaches the terminals the client shows", () => {
        const f = fixture();
        f.viewers.setColors("phone", light);
        f.viewers.attach(phone, "s1", narrow);
        f.viewers.setColors("phone", { ...light });
        f.viewers.setColors("phone", dark);
        expect(f.answering).toEqual([light, dark]);
    });
    it("a client without colours never replaces known ones", () => {
        const f = fixture();
        f.viewers.setColors("phone", light);
        f.viewers.attach(phone, "s1", narrow);
        f.viewers.attach(desktop, "s1", big);
        f.viewers.disconnect("phone");
        expect(f.answering).toEqual([light]);
    });
});

describe("processes", () => {
    const light = themeColors("#ffffff");

    it("a new process starts at the shared grid", () => {
        const f = fixture(null);
        const requested = { cols: 80, rows: 24 };
        expect(f.viewers.startGrid("s1", requested)).toEqual(requested);
        expect(f.viewers.startGrid("s1", {})).toEqual({});
        expect(f.viewers.attach(desktop, "s1", big)).toBeNull();
        expect(f.viewers.startGrid("s1", requested)).toEqual(big);
        expect(f.grids).toEqual([]);
    });
    it("a size that changed while the process started is applied", () => {
        const f = fixture(null);
        f.viewers.attach(desktop, "s1", big);
        f.setGrid({ cols: 80, rows: 24 });
        f.viewers.started("s1");
        expect(f.grids).toEqual([big]);
    });
    it("a phone that starts a terminal is attached from the start", () => {
        const f = fixture(null);
        f.viewers.setColors("phone", light);
        f.viewers.starting("s1", phone);
        expect(f.answering).toEqual([]);
        f.setGrid(narrow);
        f.viewers.started("s1");
        expect(f.answering).toEqual([light]);
        expect(f.viewers.isAttached("phone", "s1")).toBe(true);
        for (let i = 0; i < 6; i++) {
            f.viewers.noteActivity("phone");
            f.advance(PHONE_SILENCE_MS / 6);
        }
        expect(f.viewers.isAttached("phone", "s1")).toBe(false);
    });
    it("a phone that then attaches stays", () => {
        const f = fixture(null);
        f.viewers.starting("s1", phone);
        f.setGrid(narrow);
        f.viewers.started("s1");
        f.viewers.attach(phone, "s1", narrow);
        f.advance(PHONE_SILENCE_MS - 1);
        f.viewers.noteActivity("phone");
        f.advance(PHONE_SILENCE_MS - 1);
        expect(f.viewers.isAttached("phone", "s1")).toBe(true);
    });
    it("a desktop that starts a terminal isn't attached by it", () => {
        const f = fixture(null);
        f.viewers.starting("s1", desktop);
        f.viewers.started("s1");
        expect(f.viewers.isAttached("desktop", "s1")).toBe(false);
    });
    it("a phone that attached before the start makes the backend answer", () => {
        const f = fixture(null);
        f.viewers.setColors("phone", light);
        f.viewers.attach(phone, "s1", narrow);
        expect(f.answering).toEqual([]);
        f.setGrid(narrow);
        f.viewers.started("s1");
        expect(f.answering).toEqual([light]);
    });
    it("an ended phone screen doesn't follow the next process", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.setGrid(null);
        f.viewers.ended("s1");
        f.answering.length = 0;
        f.viewers.noteActivity("phone");
        expect(f.viewers.isAttached("phone", "s1")).toBe(false);
        expect(f.viewers.isAttached("desktop", "s1")).toBe(true);
        expect(f.viewers.startGrid("s1", {})).toEqual(big);
        f.setGrid(big);
        f.viewers.starting("s1", desktop);
        f.viewers.started("s1");
        expect(f.answering).toEqual([]);
    });
    it("a phone that may no longer see the terminal is removed, and gives the size back", () => {
        const f = fixture();
        f.viewers.attach(desktop, "s1", big);
        f.viewers.attach(phone, "s1", narrow);
        f.viewers.evictPhones("s1");
        expect(f.viewers.isAttached("phone", "s1")).toBe(false);
        expect(f.viewers.isAttached("desktop", "s1")).toBe(true);
        expect(f.grids.at(-1)).toEqual(big);
    });
});
