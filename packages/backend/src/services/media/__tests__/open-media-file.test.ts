import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, realpathSync } from "fs";
import { mkdir, rename, rm, stat, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { openMediaFile } from "../open-media-file";

const posixOnly = test.skipIf(process.platform === "win32");

function openFdCount(): number {
    return readdirSync("/dev/fd").length;
}

describe("openMediaFile", () => {
    let dir: string;
    let fdsBefore: number;
    let fifoDir: string;
    let fifo: string;

    // mkfifo runs in a child process; Bun's spawn descriptors settle before any
    // test takes its descriptor baseline.
    beforeAll(async () => {
        fifoDir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-open-media-fifo-")));
        fifo = join(fifoDir, "f.png");
        if (process.platform !== "win32") {
            expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
            await Bun.sleep(100);
        }
    });

    afterAll(async () => {
        await rm(fifoDir, { recursive: true, force: true });
    });

    beforeEach(() => {
        dir = realpathSync(mkdtempSync(join(tmpdir(), "taskflow-open-media-")));
        fdsBefore = openFdCount();
    });

    afterEach(async () => {
        // Every null path must have closed what it opened.
        expect(openFdCount()).toBe(fdsBefore);
        await rm(dir, { recursive: true, force: true });
    });

    async function writeImage(name: string, body = "png-bytes"): Promise<string> {
        const path = join(dir, name);
        await writeFile(path, body);
        return path;
    }

    async function identity(path: string): Promise<{ dev: number; ino: number }> {
        const info = await stat(path);
        return { dev: info.dev, ino: info.ino };
    }

    test("opens a regular file whose dev/ino match the claim", async () => {
        const path = await writeImage("a.png");
        const media = await openMediaFile(path, await identity(path), []);
        expect(media).not.toBeNull();
        if (!media) return;
        expect(media.size).toBe("png-bytes".length);
        expect(media.fd).toBeGreaterThan(2);
        const info = await stat(path);
        expect(media.dev).toBe(info.dev);
        expect(media.ino).toBe(info.ino);
        expect(media.mtimeMs).toBe(info.mtimeMs);
        await media.close();
        // close is idempotent
        await media.close();
    });

    test("opens a store file whose canonical path matches", async () => {
        const path = await writeImage("b.png");
        const media = await openMediaFile(path, { canonical: path }, []);
        expect(media).not.toBeNull();
        await media?.close();
    });

    test("null for a path under a forbidden root", async () => {
        const secret = join(dir, "data");
        await mkdir(secret);
        const path = join(secret, "x.png");
        await writeFile(path, "secret");
        expect(await openMediaFile(path, await identity(path), [secret])).toBeNull();
        // The forbidden root itself is canonicalised, so a symlinked spelling still matches.
        const alias = join(dir, "alias");
        await symlink(secret, alias);
        expect(await openMediaFile(path, await identity(path), [alias])).toBeNull();
    });

    test("null for a directory", async () => {
        const path = join(dir, "folder.png");
        await mkdir(path);
        expect(await openMediaFile(path, await identity(path), [])).toBeNull();
    });

    posixOnly("null for a FIFO named like an image", async () => {
        expect(await openMediaFile(fifo, await identity(fifo), [])).toBeNull();
    });

    posixOnly("null for a final symlink", async () => {
        const target = await writeImage("real.png");
        const link = join(dir, "link.png");
        await symlink(target, link);
        expect(await openMediaFile(link, await identity(target), [])).toBeNull();
        expect(await openMediaFile(link, { canonical: link }, [])).toBeNull();
    });

    posixOnly("null for a symlinked ancestor present before the open", async () => {
        const realDir = join(dir, "real");
        await mkdir(realDir);
        const target = join(realDir, "x.png");
        await writeFile(target, "x");
        const linkedDir = join(dir, "linked");
        await symlink(realDir, linkedDir);
        const viaLink = join(linkedDir, "x.png");
        expect(await openMediaFile(viaLink, await identity(target), [])).toBeNull();
        expect(await openMediaFile(viaLink, { canonical: viaLink }, [])).toBeNull();
    });

    test("null when the file was swapped after the claim (dev/ino mismatch)", async () => {
        const path = await writeImage("swap.png", "original");
        const claim = await identity(path);
        const replacement = await writeImage("other.png", "replacement");
        await rename(replacement, path);
        expect(await openMediaFile(path, claim, [])).toBeNull();
    });

    test("null when the canonical store path is not the opened file", async () => {
        const path = await writeImage("c.png");
        const other = await writeImage("d.png");
        expect(await openMediaFile(path, { canonical: other }, [])).toBeNull();
    });

    test("null for a missing file", async () => {
        expect(await openMediaFile(join(dir, "missing.png"), { dev: 1, ino: 1 }, [])).toBeNull();
    });
});
