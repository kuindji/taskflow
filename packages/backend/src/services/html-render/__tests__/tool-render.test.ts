import { test, expect, mock } from "bun:test";
import { createHtmlRenderLedger } from "../render-ledger";
import { resolveToolHtmlRender } from "../tool-render";
const r = (renderId: string) => ({ renderId, title: "T", height: 200 });
test("out of order, repeated and failed completions consume only their own render", () => {
    const l = createHtmlRenderLedger();
    for (const id of ["a", "b", "c", "d"])
        l.record("s", { html: id, title: "T", height: 200, snapshotHash: id }, r(id));
    const take = mock((q: Parameters<typeof l.take>[1]) => l.take("s", q));
    const call = {
        toolName: "html_render",
        status: "completed" as const,
        isError: false,
        input: { html: "b", title: "T", height: 200 },
        output: "done",
    };
    expect(resolveToolHtmlRender(take, call)).toEqual(r("b"));
    expect(resolveToolHtmlRender(take, { ...call, input: { ...call.input, html: "a" } })).toEqual(
        r("a"),
    );
    take.mockClear();
    expect(
        resolveToolHtmlRender(take, {
            ...call,
            previous: { status: "completed", htmlRender: r("a") },
        }),
    ).toEqual(r("a"));
    expect(take).not.toHaveBeenCalled();
    expect(
        resolveToolHtmlRender(take, { ...call, output: JSON.stringify({ htmlRender: r("c") }) }),
    ).toEqual(r("c"));
    for (const id of ["c", "unknown"])
        expect(
            resolveToolHtmlRender(take, { ...call, output: JSON.stringify({ htmlRender: r(id) }) }),
        ).toBeUndefined();
    expect(
        resolveToolHtmlRender(take, {
            ...call,
            status: "failed",
            input: { ...call.input, html: "d" },
            output: JSON.stringify({ htmlRender: r("d") }),
        }),
    ).toBeUndefined();
    expect(l.take("s", { reportedRenderId: "d" })).toBeNull();
    take.mockClear();
    resolveToolHtmlRender(take, { ...call, status: "failed", previous: { status: "failed" } });
    resolveToolHtmlRender(take, { ...call, toolName: "other" });
    expect(take).not.toHaveBeenCalled();
});

test("failed calls without a reported ID never consume an input match", () => {
    const ledger = createHtmlRenderLedger();
    ledger.record(
        "s",
        { html: "same", title: "T", height: 200, snapshotHash: "same" },
        r("success"),
    );
    const take = mock((q: Parameters<typeof ledger.take>[1]) => ledger.take("s", q));
    const call = {
        toolName: "html_render",
        status: "failed" as const,
        isError: true,
        input: { html: "same", title: "T", height: 200 },
        output: "images_missing",
    };
    expect(resolveToolHtmlRender(take, call)).toBeUndefined();
    expect(take).not.toHaveBeenCalled();
    expect(
        resolveToolHtmlRender(take, {
            ...call,
            status: "completed",
            isError: false,
            output: JSON.stringify({ htmlRender: r("success") }),
        }),
    ).toEqual(r("success"));
});
