import { createBrowserSlots } from "../browser-slots";
import { test, expect } from "bun:test";
import { mkdtemp, readFile, writeFile, rm, readdir, mkdir } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createMediaStore } from "../../media/media-store";
import { createHtmlRenderService } from "../html-render-service";
import { resolveToolHtmlRender } from "../tool-render";
import { htmlRenderBaselineTheme } from "../baseline-theme";
test("publishes bounded immutable snapshots and cleans up every refusal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "html-service-"));
    const store = createMediaStore(dir, "main");
    await store.init();
    const service = createHtmlRenderService({
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        browser: {
            installed: () => null,
            executable: async () => {
                throw new Error("No Chrome in this fixture");
            },
        },
        slots: createBrowserSlots(2),
    });
    const input = { html: "<!doctype html><p>hi</p>", title: "T", height: 5000 };
    try {
        const result = await service.publish("s", input);
        expect(result.height).toBe(2000);
        const p = store.path("s", "html", result.renderId + ".html");
        const text = await readFile(p, "utf8");
        expect(text).toContain("taskflow-theme");
        expect(text).toContain("<p>hi</p>");
        expect(
            (await readdir(join(store.sessionDir("s"), "html"))).some((n) => n.endsWith(".part")),
        ).toBe(false);
        expect(service.ledger.take("s", { reportedRenderId: result.renderId })).toEqual(result);
        await service.publish("s", { ...input, html: "x".repeat(512000) });
        for (const bad of [
            { ...input, html: "x".repeat(512001) },
            { ...input, path: "/x" },
            { ...input, title: "   " },
        ])
            expect(await service.publish("s", bad).catch((e: unknown) => e)).toMatchObject({
                code: "invalid_request",
            });
        expect(
            await service
                .publish("empty", { ...input, html: '<img src="/tmp/missing-render.png">' })
                .catch((e: unknown) => e),
        ).toMatchObject({ code: "images_missing", missingImages: ["/tmp/missing-render.png"] });
        const full = { ...store, reserve: () => null };
        expect(
            await createHtmlRenderService({
                store: full,
                forbiddenRoots: [],
                baselineTheme: htmlRenderBaselineTheme,
                browser: {
                    installed: () => null,
                    executable: async () => {
                        throw new Error("No Chrome in this fixture");
                    },
                },
                slots: createBrowserSlots(2),
            })
                .publish("full", input)
                .catch((e: unknown) => e),
        ).toMatchObject({ code: "unavailable" });
        let removing: Promise<void> | undefined;
        const deleting = {
            ...store,
            reserve: (sid: string, bytes: number) => {
                const reservation = store.reserve(sid, bytes);
                return reservation
                    ? {
                          ...reservation,
                          openWriter: () => {
                              const end = reservation.openWriter();
                              removing = store.remove(sid);
                              return end;
                          },
                      }
                    : null;
            },
        };
        const race = createHtmlRenderService({
            store: deleting,
            forbiddenRoots: [],
            baselineTheme: htmlRenderBaselineTheme,
            browser: {
                installed: () => null,
                executable: async () => {
                    throw new Error("No Chrome in this fixture");
                },
            },
            slots: createBrowserSlots(2),
        });
        expect(await race.publish("race", input).catch((e: unknown) => e)).toMatchObject({
            code: "unavailable",
        });
        await removing;
        expect(race.ledger.take("race", { input })).toBeNull();
        const page = join(dir, "page.html"),
            image = join(dir, "image.png");
        await writeFile(image, Buffer.from("\x89PNG", "latin1"));
        await writeFile(page, `<!doctype html><img src="${image}">`);
        const snap = await service.publish("snap", { path: page, title: "T", height: 200 });
        const snapPath = store.path("snap", "html", snap.renderId + ".html");
        const bytes = await readFile(snapPath);
        await writeFile(page, "<html>changed");
        await rm(image);
        expect(await readFile(snapPath)).toEqual(bytes);
        await mkdir(join(dir, "images"));
        const img = Buffer.alloc(7 * 1024 * 1024);
        img.set(Buffer.from("\x89PNG", "latin1"));
        for (let i = 0; i < 3; i++) await writeFile(join(dir, "images", `${i}.png`), img);
        expect(
            await service
                .publish("large", {
                    ...input,
                    html: [0, 1, 2].map((i) => `<img src="${dir}/images/${i}.png">`).join(""),
                })
                .catch((e: unknown) => e),
        ).toMatchObject({ code: "too_large" });
        expect(() => store.path("s", "html", "abc-1.html")).not.toThrow();
        expect(() => store.path("s", "html", "x.htm")).toThrow();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("equal arguments with different prepared snapshots stay ambiguous until identified", async () => {
    const dir = await mkdtemp(join(tmpdir(), "html-snapshot-"));
    const store = createMediaStore(dir, "main");
    await store.init();
    const service = createHtmlRenderService({
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        browser: {
            installed: () => null,
            executable: async () => {
                throw new Error("No Chrome in this fixture");
            },
        },
        slots: createBrowserSlots(2),
    });
    const image = join(dir, "chart.svg"),
        page = join(dir, "page.html");
    const html = `<!doctype html><img src="${image}">`;
    try {
        await writeFile(page, html);
        for (const source of [{ path: page }, { html }]) {
            const input = { ...source, title: "T", height: 200 };
            await writeFile(image, '<svg><rect fill="red"/></svg>');
            const first = await service.publish("s", input);
            await writeFile(image, '<svg><rect fill="blue"/></svg>');
            const second = await service.publish("s", input);
            expect(service.ledger.take("s", { input })).toBeNull();
            expect(service.ledger.take("s", { reportedRenderId: second.renderId })).toEqual(second);
            expect(service.ledger.take("s", { reportedRenderId: first.renderId })).toEqual(first);
            const third = await service.publish("s", input);
            const fourth = await service.publish("s", input);
            expect(service.ledger.take("s", { input })).toEqual(third);
            expect(service.ledger.take("s", { input })).toEqual(fourth);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("failed duplicate before publish preserves a successful sibling for inline and path inputs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "html-failed-duplicate-"));
    const store = createMediaStore(dir, "main");
    await store.init();
    const service = createHtmlRenderService({
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        browser: {
            installed: () => null,
            executable: async () => {
                throw new Error("No Chrome in this fixture");
            },
        },
        slots: createBrowserSlots(2),
    });
    const image = join(dir, "a.svg"),
        page = join(dir, "page.html");
    const html = `<!doctype html><img src="${image}">`;
    await writeFile(page, html);
    try {
        for (const source of [{ html }, { path: page }]) {
            const input = { ...source, title: "T", height: 200 };
            await writeFile(image, "<svg/>");
            const success = await service.publish("s", input);
            await rm(image);
            expect(await service.publish("s", input).catch((e: unknown) => e)).toMatchObject({
                code: "images_missing",
            });
            const take = (q: Parameters<typeof service.ledger.take>[1]) =>
                service.ledger.take("s", q);
            resolveToolHtmlRender(take, {
                toolName: "html_render",
                status: "failed",
                isError: true,
                input,
                output: "images_missing",
            });
            expect(
                resolveToolHtmlRender(take, {
                    toolName: "html_render",
                    status: "completed",
                    isError: false,
                    input,
                    output: JSON.stringify({ htmlRender: success }),
                }),
            ).toEqual(success);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("preview clamps width, selects theme, reports missing images and publish measures only installed browsers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "preview-service-"));
    const store = createMediaStore(dir, "main");
    await store.init();
    let installs = 0;
    let installed: string | null = null;
    const seen: { width: number; appearance: string }[] = [];
    const service = createHtmlRenderService({
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        browser: {
            installed: () => installed,
            executable: async () => {
                installs++;
                return "chrome";
            },
        },
        slots: createBrowserSlots(2),
        capture: async (_exe, _html, opts) => {
            seen.push({ width: opts.width, appearance: opts.theme.appearance });
            return {
                png: new Uint8Array([1]),
                width: opts.width,
                height: 100,
                contentHeight: 100,
                capturedHeight: 100,
                consoleMessages: [],
            };
        },
        measure: async () => [
            [320, 900],
            [728, 500],
        ],
    });
    try {
        expect(
            (await service.publish("s", { html: "<html>ok", title: "ok", height: 100 })).heights,
        ).toBeUndefined();
        expect(installs).toBe(0);
        const preview = await service.preview("s", {
            html: '<html><img src="/missing-image.png">',
        });
        expect(preview.missingImages).toEqual(["/missing-image.png"]);
        await service.preview("s", { html: "<html>ok", width: 100, appearance: "light" });
        await service.preview("s", { html: "<html>ok", width: 5000 });
        expect(seen).toEqual([
            { width: 728, appearance: "dark" },
            { width: 240, appearance: "light" },
            { width: 1600, appearance: "dark" },
        ]);
        installed = "chrome";
        expect(
            (await service.publish("s", { html: "<html>ok", title: "ok", height: 100 })).heights,
        ).toEqual([
            [320, 900],
            [728, 500],
        ]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
test("measurement deadline aborts work and includes waiting for slots; preview install deadline answers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "preview-deadline-"));
    const store = createMediaStore(dir, "main");
    await store.init();
    const slots = createBrowserSlots(2);
    let measured = false,
        aborted = false;
    const base = {
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        slots,
        browser: { installed: () => "chrome", executable: async () => "chrome" },
        measureTimeoutMs: 50,
        previewDeadlineMs: 50,
    };
    try {
        const service = createHtmlRenderService({
            ...base,
            measure: async (_e, _h, opts) => {
                measured = true;
                await new Promise<void>((resolve) =>
                    opts.signal.addEventListener(
                        "abort",
                        () => {
                            aborted = true;
                            resolve();
                        },
                        { once: true },
                    ),
                );
                throw opts.signal.reason;
            },
        });
        expect(
            (await service.publish("s", { html: "<html>ok", title: "ok", height: 100 })).heights,
        ).toBeUndefined();
        expect(aborted).toBe(true);
        measured = false;
        const releases: (() => void)[] = [];
        const hold = () =>
            slots.run(
                new AbortController().signal,
                () => new Promise<void>((r) => releases.push(r)),
            );
        const a = hold(),
            b = hold();
        await service.publish("s", { html: "<html>ok", title: "ok", height: 100 });
        expect(measured).toBe(false);
        for (const release of releases) release();
        await Promise.all([a, b]);
        const blocked = createHtmlRenderService({
            ...base,
            browser: { installed: () => null, executable: () => new Promise(() => {}) },
        });
        const error: unknown = await blocked
            .preview("s", { html: "<html>ok" })
            .catch((error: unknown) => error);
        expect(error).toMatchObject({ code: "unavailable" });
        expect(error instanceof Error && error.message.includes("installing")).toBe(true);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("oversized preview PNG returns a clear tool error instead of silently losing its thumbnail", async () => {
    const { htmlPreviewTool } = await import("../../mcp/html-tools");
    const { MEDIA_LIMITS } = await import("@taskflow/shared");
    const dir = await mkdtemp(join(tmpdir(), "preview-size-"));
    const store = createMediaStore(dir, "main");
    await store.init();
    let size = MEDIA_LIMITS.maxImageBytes;
    const service = createHtmlRenderService({
        store,
        forbiddenRoots: [],
        baselineTheme: htmlRenderBaselineTheme,
        browser: { installed: () => null, executable: async () => "chrome" },
        slots: createBrowserSlots(2),
        capture: async () => ({
            png: new Uint8Array(size),
            width: 1600,
            height: 4000,
            contentHeight: 4000,
            capturedHeight: 4000,
            consoleMessages: [],
        }),
    });
    try {
        expect((await service.preview("s", { html: "<html>ok" })).screenshot.data.length).toBe(
            MEDIA_LIMITS.maxImageBytes,
        );
        size++;
        const result = await htmlPreviewTool(service).call(
            "s",
            { html: "<html>ok", width: 1600 },
            { signal: new AbortController().signal },
        );
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([
            {
                type: "text",
                text: "Preview PNG exceeds the 10 MiB image limit. Use a smaller width or simplify the page.",
            },
        ]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
