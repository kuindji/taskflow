import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { expectRejects } from "../../../../tests/expect-rejects";
import { acquireFileMutationLock } from "../../file-mutation-lock";
import { createUpdateLock } from "../update-lock";

let dir: string;
let file: string;
const children: Bun.Subprocess[] = [];

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "taskflow-update-lock-"));
    file = join(dir, "provider-update.lock");
});

afterEach(async () => {
    for (const child of children.splice(0)) child.kill();
    await rm(dir, { recursive: true, force: true });
});

function liveProcess(): number {
    const child = Bun.spawn(["sleep", "30"]);
    children.push(child);
    return child.pid;
}

async function deadProcess(): Promise<number> {
    const child = Bun.spawn(["true"]);
    await child.exited;
    return child.pid;
}

async function mustAcquire(lock: ReturnType<typeof createUpdateLock>, type: "kimi" | "claude") {
    const held = await lock.acquire(type);
    if (!held) throw new Error("The lock is held");
    return held;
}

describe("update lock", () => {
    test("is refused while someone else holds it", async () => {
        await mustAcquire(createUpdateLock(file), "kimi");
        expect(await createUpdateLock(file).acquire("claude")).toBeNull();
        expect(await createUpdateLock(file).holder()).toMatchObject({
            type: "kimi",
            backend: { pid: process.pid },
        });
    });

    test("is free again after a release, with nothing left behind", async () => {
        const held = await mustAcquire(createUpdateLock(file), "kimi");
        await held.release();
        expect(await createUpdateLock(file).holder()).toBeNull();
        expect(await readdir(dir)).toEqual([]);
        await mustAcquire(createUpdateLock(file), "claude");
    });

    test("of a process that is gone is stale", async () => {
        await mustAcquire(createUpdateLock(file, { pid: await deadProcess() }), "kimi");
        expect(await createUpdateLock(file).holder()).toBeNull();
        await mustAcquire(createUpdateLock(file), "claude");
    });

    test("of a reused process id is stale", async () => {
        const pid = liveProcess();
        await mustAcquire(
            createUpdateLock(file, { pid, startTime: () => Promise.resolve(1000) }),
            "kimi",
        );
        const later = createUpdateLock(file, { startTime: () => Promise.resolve(2000) });
        expect(await later.holder()).toBeNull();
        await mustAcquire(later, "claude");
    });

    test.each([
        "",
        "{",
        '{"id":"a","type":"kimi","backend":{"pid":0,"startedSec":null},"installer":null}',
    ])("that reads %p is stale", async (content) => {
        await Bun.write(file, content);
        expect(await createUpdateLock(file).holder()).toBeNull();
        await mustAcquire(createUpdateLock(file), "claude");
    });

    test("outlives its backend for as long as the installer runs", async () => {
        const held = await mustAcquire(
            createUpdateLock(file, { pid: await deadProcess() }),
            "kimi",
        );
        const installer = Bun.spawn(["sleep", "30"]);
        children.push(installer);
        await held.setInstaller(installer.pid);
        const restarted = createUpdateLock(file);
        expect(await restarted.holder()).toMatchObject({ type: "kimi" });
        expect(await restarted.acquire("claude")).toBeNull();
        installer.kill();
        await installer.exited;
        expect(await restarted.holder()).toBeNull();
    });

    test("stays after the installer, until its backend has seen the result", async () => {
        const held = await mustAcquire(createUpdateLock(file), "kimi");
        await held.setInstaller(await deadProcess());
        expect(await createUpdateLock(file).acquire("kimi")).toBeNull();
        await held.release();
        expect(await createUpdateLock(file).holder()).toBeNull();
    });

    test("is held even when its temporary file can't be removed", async () => {
        const lock = createUpdateLock(file, {
            removeTemp: () => Promise.reject(new Error("read-only")),
        });
        const logged = spyOn(console, "error").mockImplementation(() => {});
        const held = await mustAcquire(lock, "kimi");
        expect(logged).toHaveBeenCalledTimes(1);
        logged.mockRestore();
        await held.release();
        expect(await createUpdateLock(file).holder()).toBeNull();
    });

    test("that could not be released is removed the next time it is read", async () => {
        let broken = false;
        const lock = createUpdateLock(file, {
            guard: (path) =>
                broken ? Promise.reject(new Error("disk full")) : acquireFileMutationLock(path),
        });
        const held = await mustAcquire(lock, "kimi");
        broken = true;
        const logged = spyOn(console, "error").mockImplementation(() => {});
        await held.release();
        expect(logged).toHaveBeenCalledTimes(1);
        logged.mockRestore();
        await expectRejects(lock.holder(), /disk full/);
        broken = false;
        expect(await lock.holder()).toBeNull();
        await mustAcquire(createUpdateLock(file), "claude");
    });

    test("leaves someone else's record alone", async () => {
        const first = await mustAcquire(createUpdateLock(file), "kimi");
        await rm(file);
        await mustAcquire(createUpdateLock(file), "claude");
        const theirs = await Bun.file(file).text();
        await expectRejects(first.setInstaller(process.pid), /no longer held/);
        await first.release();
        expect(await Bun.file(file).text()).toBe(theirs);
    });

    test("of a live process with an unknown start time holds", async () => {
        const unreadable = () => Promise.reject(new Error("ps failed"));
        await mustAcquire(createUpdateLock(file, { startTime: unreadable }), "kimi");
        // Unknown when recorded.
        expect(await createUpdateLock(file).holder()).toMatchObject({
            backend: { startedSec: null },
        });
        await rm(file);
        await mustAcquire(createUpdateLock(file), "kimi");
        // Unknown now.
        expect(await createUpdateLock(file, { startTime: unreadable }).holder()).toMatchObject({
            type: "kimi",
        });
    });

    test("goes to one of several backends that find it stale", async () => {
        await mustAcquire(createUpdateLock(file, { pid: await deadProcess() }), "kimi");
        const results = await Promise.all(
            Array.from({ length: 5 }, () => createUpdateLock(file).acquire("claude")),
        );
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await createUpdateLock(file).holder()).toMatchObject({ type: "claude" });
    });

    test("taken while another backend judges the previous one stale stays", async () => {
        const owner = await mustAcquire(
            createUpdateLock(file, { startTime: () => Promise.resolve(1000) }),
            "kimi",
        );
        const judging = Promise.withResolvers<null>();
        const resume = Promise.withResolvers<null>();
        let calls = 0;
        const slow = createUpdateLock(file, {
            async startTime() {
                if (calls++ > 0) return 3000;
                judging.resolve(null);
                await resume.promise;
                return 2000;
            },
        });
        const judged = slow.holder();
        await judging.promise;
        await owner.release();
        await mustAcquire(
            createUpdateLock(file, { startTime: () => Promise.resolve(3000) }),
            "claude",
        );
        resume.resolve(null);
        expect(await judged).toMatchObject({ type: "claude" });
        expect(
            await createUpdateLock(file, { startTime: () => Promise.resolve(3000) }).holder(),
        ).toMatchObject({ type: "claude" });
    });

    test("given to an installer while another backend judges it stale stays", async () => {
        const known = createUpdateLock(file, { startTime: () => Promise.resolve(1000) });
        const owner = await mustAcquire(known, "kimi");
        const judging = Promise.withResolvers<null>();
        const resume = Promise.withResolvers<null>();
        let calls = 0;
        const slow = createUpdateLock(file, {
            async startTime() {
                if (calls++ > 0) return 1000;
                judging.resolve(null);
                await resume.promise;
                return 2000;
            },
        });
        const judged = slow.holder();
        await judging.promise;
        await owner.setInstaller(process.pid);
        resume.resolve(null);
        expect(await judged).toMatchObject({ installer: { pid: process.pid } });
        expect(await known.holder()).toMatchObject({ installer: { pid: process.pid } });
    });
});
