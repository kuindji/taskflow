import { describe, expect, it } from "bun:test";
import type { TerminalAttachResponse, TerminalGrid } from "../types/ws";
import { createTerminalPresence } from "./terminal-presence";

const big = { cols: 180, rows: 50 };
const narrow = { cols: 54, rows: 50 };

function fixture() {
    const attaches: {
        size: TerminalGrid | null;
        answer: ReturnType<typeof Promise.withResolvers<TerminalAttachResponse>>;
    }[] = [];
    const log: string[] = [];
    const text = (grid: TerminalGrid | null) =>
        grid ? `${String(grid.cols)}x${String(grid.rows)}` : "none";
    const presence = createTerminalPresence({
        attach(size) {
            const answer = Promise.withResolvers<TerminalAttachResponse>();
            attaches.push({ size, answer });
            return answer.promise;
        },
        detach: () => void log.push("detach"),
        resize: (size) => void log.push(`resize ${text(size)}`),
        onGrid: (grid) => void log.push(`grid ${text(grid)}`),
    });
    return { attaches, log, presence };
}

const unknown = new Error("No handler for message type: terminal:attach");

describe("terminal presence", () => {
    it("reports the size and passes on the shared grid", async () => {
        const f = fixture();
        const shown = f.presence.show(big);
        expect(f.attaches[0].size).toEqual(big);
        expect(f.presence.isLive()).toBe(false);
        f.attaches[0].answer.resolve({ grid: narrow });
        await shown;
        expect(f.log).toEqual(["grid 54x50"]);
        expect(f.presence.isLive()).toBe(true);
    });
    it("a terminal without a process is not live until one starts", async () => {
        const f = fixture();
        const shown = f.presence.show(big);
        f.attaches[0].answer.resolve({ grid: null });
        await shown;
        expect(f.log).toEqual(["grid none"]);
        expect(f.presence.isLive()).toBe(false);
        f.presence.noteGrid();
        expect(f.presence.isLive()).toBe(true);
        f.presence.noteExit();
        expect(f.presence.isLive()).toBe(false);
    });
    it("an older backend gets a resize instead, and no detach", async () => {
        const f = fixture();
        const shown = f.presence.show(big);
        f.attaches[0].answer.reject(unknown);
        await shown;
        expect(f.log).toEqual(["grid none", "resize 180x50"]);
        const hidden = f.presence.show(null);
        f.attaches[1].answer.reject(unknown);
        await hidden;
        f.presence.leave();
        expect(f.log).toEqual(["grid none", "resize 180x50", "grid none"]);
    });
    it("a lost connection changes nothing", async () => {
        const f = fixture();
        const shown = f.presence.show(big);
        f.attaches[0].answer.reject(new Error("offline"));
        await shown;
        expect(f.log).toEqual([]);
    });
    it("only the latest answer counts", async () => {
        const f = fixture();
        const first = f.presence.show(big);
        const second = f.presence.show(narrow);
        f.attaches[1].answer.resolve({ grid: narrow });
        await second;
        f.attaches[0].answer.resolve({ grid: big });
        await first;
        expect(f.log).toEqual(["grid 54x50"]);
    });
    it("leaving detaches, and ignores answers from then on", async () => {
        const f = fixture();
        const shown = f.presence.show(big);
        f.presence.leave();
        f.attaches[0].answer.resolve({ grid: big });
        await shown;
        expect(f.log).toEqual(["detach"]);
        expect(f.presence.isLive()).toBe(false);
    });
});
