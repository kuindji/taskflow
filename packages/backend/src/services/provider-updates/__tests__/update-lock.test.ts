import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { expectRejects } from "../../../../tests/expect-rejects";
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
            pid: process.pid,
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

    test.each(["", "{", '{"id":"a","type":"kimi","pid":0,"startedSec":null}'])(
        "that reads %p is stale",
        async (content) => {
            await Bun.write(file, content);
            expect(await createUpdateLock(file).holder()).toBeNull();
            await mustAcquire(createUpdateLock(file), "claude");
        },
    );

    test("names the installer after a backend restart", async () => {
        const held = await mustAcquire(createUpdateLock(file), "kimi");
        const pid = liveProcess();
        await held.setInstaller(pid);
        const restarted = createUpdateLock(file);
        expect(await restarted.holder()).toMatchObject({ type: "kimi", pid });
        expect(await restarted.acquire("claude")).toBeNull();
        await held.release();
        expect(await restarted.holder()).toBeNull();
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
        expect(await createUpdateLock(file).holder()).toMatchObject({ startedSec: null });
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
});
