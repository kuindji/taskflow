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
