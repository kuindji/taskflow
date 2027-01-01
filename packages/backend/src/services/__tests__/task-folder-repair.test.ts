import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "fs/promises";
import { tmpdir, userInfo } from "os";
import { join } from "path";
import { repairTaskFolder } from "../task-folder-repair";
import { writeFileAtomic } from "../write-file-atomic";

const HOUR_MS = 60 * 60 * 1000;
let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "taskflow-repair-"));
});

afterEach(async () => {
    if (process.platform === "darwin") Bun.spawnSync(["/bin/chmod", "-R", "-N", dir]);
    await rm(dir, { recursive: true, force: true });
});

function addRule(rule: string, path: string): void {
    expect(Bun.spawnSync(["/bin/chmod", "+a", rule, path]).exitCode).toBe(0);
}

function rulesOf(path: string): string[] {
    const listing = Bun.spawnSync(["/bin/ls", "-lde", path]).stdout.toString();
    return listing.split("\n").filter((line) => /^ \d+: /.test(line));
}

/** The rule a folder keeps when it is moved out of Dropbox. */
function denyDelete(): void {
    addRule(`user:${userInfo().username} deny delete,file_inherit,only_inherit`, dir);
}

/** Replaced, not overwritten. */
async function expectAtomicWrite(target: string): Promise<void> {
    const before = (await stat(target)).ino;
    await writeFileAtomic(target, "4");
    expect((await stat(target)).ino).not.toBe(before);
}

test.skipIf(process.platform !== "darwin")(
    "a folder that denies deletion is cleared, and its writes are atomic again",
    async () => {
        denyDelete();
        const target = join(dir, "task.json");
        for (const version of ["1", "2", "3"]) await writeFileAtomic(target, version);
        expect(await readdir(dir)).toHaveLength(4);

        expect(await repairTaskFolder(dir, Date.now() + HOUR_MS)).toBe(3);
        expect(await readdir(dir)).toEqual(["task.json"]);
        expect(await readFile(target, "utf-8")).toBe("3");

        await expectAtomicWrite(target);
    },
);

test.skipIf(process.platform !== "darwin")(
    "the rule goes even when every leftover has to stay",
    async () => {
        denyDelete();
        const target = join(dir, "task.json");
        await writeFileAtomic(target, "1");

        expect(await repairTaskFolder(dir)).toBe(0);

        await expectAtomicWrite(target);
    },
);

test("the repair leaves everything else alone", async () => {
    const old = new Date(Date.now() - HOUR_MS);
    const keep = ["a.json", "notes.tmp", "a.json.tmp", "gone.json.12.0123abcd.tmp"];
    for (const name of [...keep, "a.json.12.0123abcd.tmp"]) {
        await writeFile(join(dir, name), "{}");
        await utimes(join(dir, name), old, old);
    }
    await writeFile(join(dir, "a.json.13.0123abcd.tmp"), "being written");

    expect(await repairTaskFolder(dir)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual([...keep, "a.json.13.0123abcd.tmp"].sort());
});

test("a leftover stays while its task file is torn", async () => {
    await writeFile(join(dir, "a.json"), '{"title": "a ta');
    await writeFile(join(dir, "a.json.12.0123abcd.tmp"), '{"title": "a task"}');

    expect(await repairTaskFolder(dir, Date.now() + HOUR_MS)).toBe(0);
    expect(await readdir(dir)).toHaveLength(2);
});

test.skipIf(process.platform !== "darwin")("other access rules stay", async () => {
    const outside = `${dir}-outside.json`;
    const me = `user:${userInfo().username}`;
    try {
        await writeFile(outside, "{}");
        addRule(`${me} deny delete`, outside);
        await symlink(outside, join(dir, "link.json"));
        addRule("user:nobody deny read,file_inherit", dir);
        addRule(`${me} deny chown,file_inherit`, dir);
        denyDelete();
        const target = join(dir, "task.json");
        await writeFileAtomic(target, "1");

        await repairTaskFolder(dir, Date.now() + HOUR_MS);

        const folderRules = rulesOf(dir);
        expect(folderRules).toHaveLength(2);
        expect(folderRules.join()).toContain("deny chown,file_inherit");
        expect(rulesOf(target).join()).not.toContain("deny delete");
        expect(rulesOf(target)).toHaveLength(2);
        expect(rulesOf(outside)).toHaveLength(1);
    } finally {
        Bun.spawnSync(["/bin/chmod", "-N", outside]);
        await rm(outside, { force: true });
    }
});
