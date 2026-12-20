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

test("a reported ID that an identical earlier completion took falls back to the input", () => {
    const ledger = createHtmlRenderLedger();
    const source = { html: "same", title: "T", height: 200, snapshotHash: "same" };
    ledger.record("s", source, r("first"));
    ledger.record("s", source, r("second"));
    const take = (q: Parameters<typeof ledger.take>[1]) => ledger.take("s", q);
    const call = {
        toolName: "html_render",
        status: "completed" as const,
        isError: false,
        input: { html: "same", title: "T", height: 200 },
    };
    // The second call completes first and its result was dropped, so it matches by input.
    expect(resolveToolHtmlRender(take, { ...call, output: "Shown" })).toEqual(r("first"));
    // The first call then reports its own ID, already taken: it gets the identical page left.
    expect(
        resolveToolHtmlRender(take, {
            ...call,
            output: JSON.stringify({ htmlRender: r("first") }),
        }),
    ).toEqual(r("second"));
});

test("a render ID in an MCP result's structured content is used when the text is a summary", () => {
    const ledger = createHtmlRenderLedger();
    ledger.record(
        "s",
        { html: "v1", path: "/p.html", title: "T", height: 200, snapshotHash: "v1" },
        r("one"),
    );
    ledger.record(
        "s",
        { html: "v2", path: "/p.html", title: "T", height: 200, snapshotHash: "v2" },
        r("two"),
    );
    const take = (q: Parameters<typeof ledger.take>[1]) => ledger.take("s", q);
    const call = {
        toolName: "taskflow/html_render",
        status: "completed" as const,
        isError: false,
        input: { path: "/p.html", title: "T", height: 200 },
        output: "Shown to the reader above your reply.",
    };
    expect(
        resolveToolHtmlRender(take, {
            ...call,
            rawOutput: { Result: { structuredContent: { htmlRender: r("two") } } },
        }),
    ).toEqual(r("two"));
    expect(
        resolveToolHtmlRender(take, {
            ...call,
            rawOutput: { result: { structuredContent: { htmlRender: r("one") } } },
        }),
    ).toEqual(r("one"));
});

test("an evicted render's reported ID never takes another call's page from the same path", () => {
    const ledger = createHtmlRenderLedger();
    const page = { path: "/report.html", title: "T", height: 200 };
    ledger.record("s", { ...page, html: "a", snapshotHash: "a" }, r("a"));
    for (let i = 0; i < 63; i++)
        ledger.record(
            "s",
            { html: `x${i}`, title: "X", height: 100, snapshotHash: `x${i}` },
            r(`x${i}`),
        );
    ledger.record("s", { ...page, html: "b", snapshotHash: "b" }, r("b"));
    const take = (q: Parameters<typeof ledger.take>[1]) => ledger.take("s", q);
    const call = {
        toolName: "html_render",
        status: "completed" as const,
        isError: false,
        input: page,
    };
    expect(
        resolveToolHtmlRender(take, { ...call, output: JSON.stringify({ htmlRender: r("a") }) }),
    ).toBeUndefined();
    expect(resolveToolHtmlRender(take, { ...call, output: "Shown" })).toEqual(r("b"));
});

test("a failed call whose ID an identical page took never discards a sibling's page", () => {
    const ledger = createHtmlRenderLedger();
    const source = { html: "same", title: "T", height: 200, snapshotHash: "same" };
    for (const id of ["a", "c", "b"]) ledger.record("s", source, r(id));
    const take = (q: Parameters<typeof ledger.take>[1]) => ledger.take("s", q);
    const call = {
        toolName: "html_render",
        status: "completed" as const,
        isError: false,
        input: { html: "same", title: "T", height: 200 },
    };
    expect(resolveToolHtmlRender(take, { ...call, output: "Shown" })).toEqual(r("a"));
    resolveToolHtmlRender(take, {
        ...call,
        status: "failed",
        isError: true,
        output: JSON.stringify({ htmlRender: r("a") }),
    });
    expect(
        resolveToolHtmlRender(take, { ...call, output: JSON.stringify({ htmlRender: r("c") }) }),
    ).toEqual(r("c"));
});
