import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync } from "fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { basename, dirname, join, relative } from "path";
import { expectRejects } from "../../../../tests/expect-rejects";
import { GitService } from "../../git-service";
import { createSecretFiles } from "../secret-files";

const HOUR = 60 * 60 * 1000;
const NAME = "0123456789abcdef0123456789abcdef";
const posixIt = process.platform === "win32" ? it.skip : it;

describe("createSecretFiles", () => {
    let root: string;
    let dir: string;

    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), "taskflow-secret-files-"));
        dir = join(root, "config", "secrets");
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    const mode = async (path: string) => (await stat(path)).mode & 0o777;
    const secretNames = async () => (await readdir(dir)).filter((name) => name !== ".gitignore");

    /** A file in the folder that was written `age` ms ago. */
    async function aged(name: string, age: number): Promise<string> {
        await mkdir(dir, { recursive: true });
        const path = join(dir, name);
        await writeFile(path, "made-up");
        const time = new Date(Date.now() - age);
        await utimes(path, time, time);
        return path;
    }

    it("writes each value exactly as given to a file of its own", async () => {
        const files = createSecretFiles({ dir });
        const first = await files.save({ email: "a@b.c", password: " pä ss " });
        const second = await files.save({ email: "a@b.c" });

        expect(Object.keys(first)).toEqual(["email", "password"]);
        expect(await readFile(first.email, "utf-8")).toBe("a@b.c");
        expect(await readFile(first.password, "utf-8")).toBe(" pä ss ");
        const paths = [first.email, first.password, second.email];
        expect(new Set(paths).size).toBe(3);
        for (const path of paths) {
            expect(dirname(path)).toBe(dir);
            expect(basename(path)).toMatch(/^[0-9a-f]{32}$/);
        }
        expect((await secretNames()).sort()).toEqual(paths.map((path) => basename(path)).sort());
    });

    it("keeps a key named like an inherited property", async () => {
        const saved = await createSecretFiles({ dir }).save({ constructor: "x" });
        expect(await readFile(saved.constructor as unknown as string, "utf-8")).toBe("x");
    });

    posixIt("lets only the owner read the files, also in a folder that was open", async () => {
        const files = createSecretFiles({ dir });
        const created = await files.save({ value: "x" });
        expect(await mode(dir)).toBe(0o700);
        expect(await mode(created.value)).toBe(0o600);

        await chmod(dir, 0o755);
        await files.save({ value: "y" });
        expect(await mode(dir)).toBe(0o700);
    });

    it("keeps git away from the folder", async () => {
        await createSecretFiles({ dir }).save({ value: "x" });
        expect(await readFile(join(dir, ".gitignore"), "utf-8")).toBe("*\n");
    });

    it("stays out of every git view of a repository around the config folder", async () => {
        const run = (...args: string[]) => Bun.$`git ${args}`.cwd(root).quiet();
        await run("init");
        await writeFile(join(root, "own.txt"), "x");
        const { value } = await createSecretFiles({ dir }).save({ value: "made-up-value" });
        const path = relative(root, value);
        const git = new GitService();

        const listed = async () => {
            const { stagedFiles, unstagedFiles } = await git.status(root);
            return [...stagedFiles, ...unstagedFiles].map((file) => file.path);
        };
        expect(await listed()).toEqual(["own.txt"]);
        expect(await git.diffFile(root, path)).toEqual({});
        expect(await git.getFileContentsForDiff(root, path)).toEqual({
            staged: null,
            unstaged: null,
        });
        await git.stage(root);
        expect(await listed()).toEqual(["own.txt"]);
        await expectRejects(git.stage(root, path));
    });

    it("leaves nothing behind when one of the writes fails", async () => {
        const files = createSecretFiles({ dir });
        // Not text, so the second write throws.
        const values = { a: "one", b: { bad: true } as unknown as string, c: "three" };
        let failed = false;
        await files.save(values).catch(() => {
            failed = true;
        });
        expect(failed).toBe(true);
        expect(await secretNames()).toEqual([]);
    });

    it("tells whether every file is there", async () => {
        const files = createSecretFiles({ dir });
        const saved = await files.save({ a: "1", b: "2" });
        expect(await files.exist(Object.values(saved))).toBe(true);
        await rm(saved.b);
        expect(await files.exist(Object.values(saved))).toBe(false);
        expect(await files.exist([])).toBe(true);
        const outside = join(root, NAME);
        await writeFile(outside, "x");
        expect(await files.exist([outside])).toBe(false);
    });

    it("removes its own files and nothing else", async () => {
        const files = createSecretFiles({ dir });
        const saved = await files.save({ value: "x" });
        const outside = join(root, NAME);
        const notes = join(dir, "notes.txt");
        await writeFile(outside, "x");
        await writeFile(notes, "x");

        await files.remove([
            saved.value,
            outside,
            notes,
            join(dir, "..", "..", NAME),
            join(dir, "f".repeat(32)),
        ]);

        expect(existsSync(saved.value)).toBe(false);
        expect(existsSync(outside)).toBe(true);
        expect(existsSync(notes)).toBe(true);
    });

    it("sweeps files after 24 hours", async () => {
        const old = await aged(NAME, 24 * HOUR + 1000);
        const partial = await aged(`${"a".repeat(32)}.partial`, 24 * HOUR + 1000);
        const recent = await aged("b".repeat(32), 23 * HOUR);
        const kept = [await aged(".gitignore", 48 * HOUR), await aged("notes.txt", 48 * HOUR)];
        const folder = join(dir, "c".repeat(32));
        await mkdir(folder);
        const time = new Date(Date.now() - 48 * HOUR);
        await utimes(folder, time, time);

        expect(await createSecretFiles({ dir }).sweep()).toBe(2);

        expect(existsSync(old)).toBe(false);
        expect(existsSync(partial)).toBe(false);
        for (const path of [recent, folder, ...kept]) expect(existsSync(path)).toBe(true);
    });

    it("goes by the clock it is given", async () => {
        const path = await aged(NAME, 0);
        const later = () => Date.now() + 25 * HOUR;
        expect(await createSecretFiles({ dir, now: later }).sweep()).toBe(1);
        expect(existsSync(path)).toBe(false);
    });

    it("sweeps a missing folder to 0", async () => {
        expect(await createSecretFiles({ dir }).sweep()).toBe(0);
        expect(existsSync(dir)).toBe(false);
    });

    it("sweeps at the start and every hour until it is stopped", async () => {
        const every = spyOn(globalThis, "setInterval");
        const clear = spyOn(globalThis, "clearInterval");
        try {
            const old = await aged(NAME, 25 * HOUR);
            const stop = createSecretFiles({ dir }).start();
            const [tick, delay] = every.mock.calls[0];
            expect(delay).toBe(HOUR);
            while (existsSync(old)) await Bun.sleep(1);

            const next = await aged(NAME, 25 * HOUR);
            tick();
            while (existsSync(next)) await Bun.sleep(1);

            stop();
            expect(clear).toHaveBeenCalledWith(every.mock.results[0].value);
        } finally {
            every.mockRestore();
            clear.mockRestore();
        }
    });
});
