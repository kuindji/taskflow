import * as localFile from "../local-file";
import { test, expect, spyOn } from "bun:test";
import { mkdtemp, writeFile, symlink, link, rm, realpath } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { inlineLocalImages } from "../inline-images";
test("inlines verified local images, leaves text, reports unreadable images", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-img-")));
    const opts = { forbiddenRoots: [], pageBytesBudget: 25 * 1024 * 1024 };
    try {
        const p = join(dir, "a space.png");
        await writeFile(p, Buffer.from("\x89PNG", "latin1"));
        for (const src of [p, p.replace(" ", "%20"), "file://" + p])
            expect((await inlineLocalImages(`<img src="${src}">`, opts)).html).toContain(
                "data:image/png;base64,",
            );
        expect(
            (await inlineLocalImages(`<style>a{background:url('${p}')}</style>`, opts)).html,
        ).toContain("data:image/png;base64,");
        expect((await inlineLocalImages(`<img alt="${p}">`, opts)).html).toBe(`<img alt="${p}">`);
        expect(
            (await inlineLocalImages(`<img src="${p}">`, { ...opts, forbiddenRoots: [dir] }))
                .missing,
        ).toEqual([p]);
        await symlink(p, join(dir, "sym.png"));
        expect((await inlineLocalImages(`<img src="${dir}/sym.png">`, opts)).missing).toEqual([]);
        await link(p, join(dir, "hard.png"));
        expect((await inlineLocalImages(`<img src="${p}">`, opts)).missing).toEqual([p]);
        await writeFile(join(dir, "text.png"), "secret");
        for (const path of [join(dir, "text.png"), join(dir, "missing.png")])
            expect((await inlineLocalImages(`<img src="${path}">`, opts)).missing).toEqual([path]);
        await writeFile(join(dir, "large.png"), Buffer.alloc(10 * 1024 * 1024 + 1));
        expect(
            await inlineLocalImages(`<img src="${dir}/large.png">`, opts).catch(
                (error: unknown) => error,
            ),
        ).toMatchObject({ code: "too_large" });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("stops reading as soon as inlined bytes exceed the page budget", async () => {
    const reader = spyOn(localFile, "readLocalFile").mockResolvedValue({
        ok: true,
        canonical: "/image.png",
        bytes: Buffer.from("\x89PNG".repeat(100), "latin1"),
    });
    try {
        expect(
            await inlineLocalImages('<img src="/one.png"><img src="/two.png">', {
                forbiddenRoots: [],
                pageBytesBudget: 100,
            }).catch((e: unknown) => e),
        ).toMatchObject({ code: "too_large" });
        expect(reader).toHaveBeenCalledTimes(1);
    } finally {
        reader.mockRestore();
    }
});

test("inlines srcset candidates and unquoted src, preserving descriptors and budgets", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-srcset-")));
    const image = join(dir, "one.svg"),
        other = join(dir, "two.svg");
    const opts = { forbiddenRoots: [], pageBytesBudget: 25 * 1024 * 1024 };
    try {
        await writeFile(image, "<svg><rect/></svg>");
        await writeFile(other, "<svg><circle/></svg>");
        const html = `<picture><source srcset="${image} 320w, ${other} 640w"><img src=${image} srcset='${image} 1x, ${other} 2x'></picture>`;
        const result = await inlineLocalImages(html, opts);
        expect(result.missing).toEqual([]);
        expect(result.html.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(5);
        for (const descriptor of [" 320w", " 640w", " 1x", " 2x"])
            expect(result.html).toContain(descriptor);
        expect(
            (
                await inlineLocalImages(`<img srcset="${image} 1x, ${other} 2x">`, {
                    ...opts,
                    forbiddenRoots: [dir],
                })
            ).missing,
        ).toEqual([image, other]);
        const missing = join(dir, "missing.svg");
        expect((await inlineLocalImages(`<img srcset="${missing} 1x">`, opts)).missing).toEqual([
            missing,
        ]);
        await writeFile(image, "<svg>" + " ".repeat(1024) + "</svg>");
        expect(
            await inlineLocalImages(html, {
                ...opts,
                pageBytesBudget: Buffer.byteLength(html),
            }).catch((e: unknown) => e),
        ).toMatchObject({ code: "too_large" });
        const remote =
            '<img srcset="https://example.com/a.svg 1x, data:image/svg+xml;base64,PHN2Zy8+ 2x">';
        expect((await inlineLocalImages(remote, opts)).html).toBe(remote);
        const text = `<script>const s = '<img src=${image}>';</script><!-- <img src=${image}> -->`;
        expect((await inlineLocalImages(text, opts)).html).toBe(text);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("srcset tokenization decodes entity separators and preserves raw markup spans", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-entity-srcset-")));
    const image = join(dir, "a&b.svg"),
        other = join(dir, "other.svg");
    const opts = { forbiddenRoots: [], pageBytesBudget: 25 * 1024 * 1024 };
    try {
        await writeFile(image, "<svg/>");
        await writeFile(other, "<svg/>");
        const encoded = image.replace("&", "&amp;");
        for (const value of [
            `${encoded}&#32;1x, ${other}&#32;2x`,
            `${encoded} 1x&#44; ${other} 2x`,
            `${encoded}&#x20;320w&comma; ${other}&Tab;640w`,
            `${encoded}&comma; ${other}`,
        ]) {
            const result = await inlineLocalImages(`<img srcset="${value}">`, opts);
            expect(result.missing).toEqual([]);
            expect(result.html.match(/data:image/g)).toHaveLength(2);
            const replaced = value
                .replace(encoded, "data:image/svg+xml;base64,PHN2Zy8+")
                .replace(other, "data:image/svg+xml;base64,PHN2Zy8+");
            expect(result.html).toBe(`<img srcset="${replaced}">`);
        }
        const missing = join(dir, "missing.svg");
        expect((await inlineLocalImages(`<img srcset="${missing}&#32;1x">`, opts)).missing).toEqual(
            [missing],
        );
        expect(
            (
                await inlineLocalImages(`<img srcset="${encoded}&#32;1x">`, {
                    ...opts,
                    forbiddenRoots: [dir],
                })
            ).missing,
        ).toEqual([image]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("srcset preserves non-ASCII whitespace inside decoded filenames", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-srcset-unicode-")));
    const opts = { forbiddenRoots: [], pageBytesBudget: 25 * 1024 * 1024 };
    try {
        const other = join(dir, "second.svg");
        await writeFile(other, "<svg/>");
        for (const [space, entity] of [
            ["\u00a0", "&nbsp;"],
            ["\u202f", "&#8239;"],
        ] as const) {
            const path = join(dir, `chart${space}2.svg`);
            await writeFile(path, "<svg/>");
            const encoded = path.replace(space, entity);
            const html = `<img srcset="${encoded} 1x, ${other} 2x">`;
            const result = await inlineLocalImages(html, opts);
            expect(result.html.match(/data:image/g)).toHaveLength(2);
            expect(result.missing).toEqual([]);
            expect(result.html).toBe(
                '<img srcset="data:image/svg+xml;base64,PHN2Zy8+ 1x, data:image/svg+xml;base64,PHN2Zy8+ 2x">',
            );
            await rm(path);
            expect((await inlineLocalImages(html, opts)).missing).toEqual([path]);
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("unquoted image attributes preserve literal non-ASCII whitespace in filenames", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-unquoted-unicode-")));
    const opts = { forbiddenRoots: [], pageBytesBudget: 25 * 1024 * 1024 };
    try {
        for (const space of ["\u00a0", "\u202f"]) {
            const path = join(dir, `chart${space}2.svg`);
            await writeFile(path, "<svg/>");
            for (const attribute of ["src", "srcset"]) {
                const html = `<img ${attribute}=${path}>`;
                const result = await inlineLocalImages(html, opts);
                expect(result.html).toBe(`<img ${attribute}=data:image/svg+xml;base64,PHN2Zy8+>`);
                expect(result.missing).toEqual([]);
                expect(
                    (await inlineLocalImages(html, { ...opts, forbiddenRoots: [dir] })).missing,
                ).toEqual([path]);
            }
            await rm(path);
            for (const attribute of ["src", "srcset"]) {
                expect(
                    (await inlineLocalImages(`<img ${attribute}=${path}>`, opts)).missing,
                ).toEqual([path]);
            }
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
