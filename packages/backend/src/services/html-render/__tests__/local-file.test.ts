import * as fsp from "fs/promises";
import { test, expect, spyOn } from "bun:test";
import { mkdtemp, writeFile, symlink, link, rm, realpath } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { readLocalFile } from "../local-file";
test("bounded canonical reader refuses links and protected paths", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "html-file-")));
    try {
        const path = join(dir, "a");
        await writeFile(path, "abc");
        expect(await readLocalFile(path, { forbiddenRoots: [], maxBytes: 3 })).toEqual({
            ok: true,
            canonical: path,
            bytes: Buffer.from("abc"),
        });
        expect(await readLocalFile(path, { forbiddenRoots: [], maxBytes: 2 })).toEqual({
            ok: false,
            reason: "too_large",
        });
        await symlink(path, join(dir, "sym"));
        expect(
            (await readLocalFile(join(dir, "sym"), { forbiddenRoots: [], maxBytes: 3 })).ok,
        ).toBe(true);
        for (const p of [path, join(dir, "sym")])
            expect(await readLocalFile(p, { forbiddenRoots: [dir], maxBytes: 3 })).toEqual({
                ok: false,
                reason: "not_found",
            });
        await link(path, join(dir, "hard"));
        expect(await readLocalFile(path, { forbiddenRoots: [], maxBytes: 3 })).toEqual({
            ok: false,
            reason: "not_regular",
        });
        for (const p of ["~/x", "\\\\host\\share\\x", "C:x"])
            expect(await readLocalFile(p, { forbiddenRoots: [], maxBytes: 3 })).toEqual({
                ok: false,
                reason: "not_found",
            });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("refused path syntax performs no filesystem lookup", async () => {
    const lookup = spyOn(fsp, "realpath");
    try {
        for (const path of ["~/x", String.raw`\\host\share\x`, "C:x"])
            expect(await readLocalFile(path, { forbiddenRoots: [], maxBytes: 10 })).toEqual({
                ok: false,
                reason: "not_found",
            });
        expect(lookup).not.toHaveBeenCalled();
    } finally {
        lookup.mockRestore();
    }
});
