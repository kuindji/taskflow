import { test, expect } from "bun:test";
import { mkdtemp, writeFile, symlink, link, rm, realpath } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { readPageFile } from "../page-source";
test("page source checks canonical extension, document bytes and size", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-page-")));
    try {
        const html = "  <!DOCTYPE html>" + " ".repeat(25 * 1024 * 1024 - 17);
        const p = join(dir, "a space.html");
        await writeFile(p, html);
        expect(await readPageFile(p, [])).toBe(html);
        await symlink(p, join(dir, "sym.html"));
        expect(await readPageFile(join(dir, "sym.html"), [])).toBe(html);
        await writeFile(p, html + "x");
        expect(await readPageFile(p, []).catch((error: unknown) => error)).toMatchObject({
            code: "too_large",
        });
        await writeFile(join(dir, "y.txt"), "<html>");
        await symlink(join(dir, "y.txt"), join(dir, "x.html"));
        for (const name of ["y.txt", "x.html"])
            expect(
                await readPageFile(join(dir, name), []).catch((error: unknown) => error),
            ).toMatchObject({
                code: "invalid_request",
            });
        await writeFile(p, "<div>");
        expect(await readPageFile(p, []).catch((error: unknown) => error)).toMatchObject({
            code: "invalid_request",
        });
        await link(p, join(dir, "hard.html"));
        expect(await readPageFile(p, []).catch((error: unknown) => error)).toMatchObject({
            code: "invalid_request",
        });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
