import { heapStats } from "bun:jsc";
import { test, expect } from "bun:test";
import { createHtmlRenderLedger } from "../render-ledger";
const render = (renderId: string) => ({ renderId, title: "T", height: 200 });
const source = (html: string, path?: string) => ({
    html,
    path,
    title: "T",
    height: 200,
    snapshotHash: html,
});
test("ledger isolates sessions, ids and input; same content oldest first, ambiguous content stays", () => {
    const l = createHtmlRenderLedger();
    const rec = (id: string, html: string, path?: string) =>
        l.record("s", source(html, path), render(id));
    rec("r1", "A");
    rec("r2", "B");
    expect(l.take("other", { reportedRenderId: "r2" })).toBeNull();
    expect(l.take("s", { reportedRenderId: "r2" })).toEqual(render("r2"));
    expect(l.take("s", { reportedRenderId: "r9", input: source("A") })).toBeNull();
    expect(l.take("s", { input: source("B") })).toBeNull();
    expect(l.take("s", { input: { ...source("A"), height: "200" } })).toEqual(render("r1"));
    rec("r3", "A");
    rec("r4", "A");
    expect(l.take("s", { input: source("A") })).toEqual(render("r3"));
    expect(l.take("s", { input: source("A") })).toEqual(render("r4"));
    rec("r5", "A", "/p");
    rec("r6", "B", "/p");
    expect(l.take("s", { input: { path: "/p", title: "T", height: 200 } })).toBeNull();
    expect(l.take("s", { input: source("A", "/p") })).toBeNull();
    expect(l.take("s", { reportedRenderId: "r5" })).toEqual(render("r5"));
    expect(l.take("s", { reportedRenderId: "r6" })).toEqual(render("r6"));
    rec("r7", "A", "/p");
    rec("r8", "A", "/p");
    expect(l.take("s", { input: { path: "/p", title: "T", height: 200 } })).toEqual(render("r7"));
    rec("tail", "x".repeat(1000) + "TAIL");
    expect(
        l.take("s", { input: source("[Earlier output truncated]\n\n" + "x".repeat(496) + "TAIL") }),
    ).toEqual(render("tail"));
    for (let i = 0; i < 65; i++) rec(`b${i}`, "B");
    expect(l.take("s", { reportedRenderId: "b0" })).toBeNull();
    l.forget("s");
    expect(l.take("s", { reportedRenderId: "b64" })).toBeNull();
});

test("ledger tails do not retain full source strings", () => {
    const ledger = createHtmlRenderLedger();
    Bun.gc(true);
    const before = heapStats().heapSize;
    for (let i = 0; i < 8; i++) {
        const html = String(i) + "x".repeat(8 * 1024 * 1024);
        ledger.record(
            "memory",
            { html, title: "T", height: 200, snapshotHash: String(i) },
            render(`memory-${i}`),
        );
    }
    Bun.gc(true);
    const retained = heapStats().heapSize - before;
    ledger.forget("memory");
    expect(retained).toBeLessThan(16 * 1024 * 1024);
});
