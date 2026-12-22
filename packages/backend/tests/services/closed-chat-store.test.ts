import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { SessionOwnerRef, SessionRef } from "@taskflow/shared";
import { existsSync } from "fs";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createClosedChatStore } from "../../src/services/closed-chat-store";
import type { ClosedChatEntry } from "../../src/services/closed-chat-store";
import { createMediaStore } from "../../src/services/media/media-store";
import type { MediaStore } from "../../src/services/media/media-store";
import { TaskStore } from "../../src/services/task-store";
import { defaultFileOperations } from "../../src/services/write-file-atomic";
import type { FileOperations } from "../../src/services/write-file-atomic";
import { expectRejects } from "../expect-rejects";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Holds a torn multi-byte character, which a crash can leave and a text copy would change. */
const TRANSCRIPT = Buffer.concat([Buffer.from('{"seq":1}\n{"seq":2,"t":"'), Buffer.from([0xe2])]);

function refused(): Promise<never> {
    return Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }));
}

/** macOS File Provider (Dropbox): writes work, rename and unlink do not. */
const fileProvider: FileOperations = {
    ...defaultFileOperations,
    rename: refused,
    unlink: refused,
};

describe("ClosedChatStore", () => {
    let dir: string;
    let mediaStore: MediaStore;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "taskflow-closed-chats-"));
        mediaStore = createMediaStore(dir, "main");
    });
    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    const root = () => join(dir, "closed-chats");
    const chatDir = (id: string) => join(root(), "main", id);
    const entryFile = (id: string) => join(chatDir(id), "entry.json");
    const nextFile = (id: string) => join(chatDir(id), "entry.next.json");
    const historyLog = (id: string) => join(chatDir(id), "transcript.sdk.jsonl");
    const sessionLog = (ownerId: string, id: string) =>
        join(dir, "session-logs", `${ownerId}--${id}.sdk.jsonl`);

    /** A file's content, null when it is missing or empty: both mean there is none. */
    async function content(path: string): Promise<Buffer | null> {
        if (!existsSync(path)) return null;
        const data = await readFile(path);
        return data.byteLength > 0 ? data : null;
    }

    async function setup(
        options: {
            taskFiles?: FileOperations;
            storeFiles?: FileOperations;
            instanceId?: string;
        } = {},
    ) {
        const instanceId = options.instanceId ?? "main";
        const taskStore = new TaskStore(
            {
                projectsFile: join(dir, "projects.json"),
                tasksDir: join(dir, "tasks"),
                archiveDir: join(dir, "archive"),
                sessionLogsDir: join(dir, "session-logs"),
                taskLogsDir: join(dir, "task-logs"),
                mediaStore,
            },
            options.taskFiles,
        );
        await taskStore.init();
        const store = createClosedChatStore({
            root: root(),
            instanceId,
            taskStore,
            mediaStore,
            fileOperations: options.storeFiles,
        });
        await store.init();
        return { taskStore, store };
    }

    function entry(
        id: string,
        owner: SessionOwnerRef = { taskId: "t1" },
        extra: Partial<ClosedChatEntry> = {},
    ): ClosedChatEntry {
        const ref: SessionRef = {
            id,
            type: "claude",
            mode: "sdk",
            label: `Chat ${id}`,
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: "main",
        };
        return { version: 1, ref, owner, closedAt: "2026-12-20T10:00:00.000Z", ...extra };
    }

    it("lists an owner's chats, newest first, and keeps a task and a project apart", async () => {
        const { store } = await setup();
        await store.put(entry("a", { taskId: "x" }, { closedAt: "2026-12-20T10:00:00.000Z" }));
        await store.put(entry("b", { taskId: "x" }, { closedAt: "2026-12-21T10:00:00.000Z" }));
        await store.put(entry("c", { projectId: "x" }));
        await store.put(entry("d", { taskId: "y" }));

        expect(store.list({ taskId: "x" }).map((e) => e.ref.id)).toEqual(["b", "a"]);
        expect(store.list({ projectId: "x" }).map((e) => e.ref.id)).toEqual(["c"]);
        expect(
            store
                .ofOwners(new Set(["x"]))
                .map((e) => e.ref.id)
                .sort(),
        ).toEqual(["a", "b", "c"]);
        expect(store.all()).toHaveLength(4);
        expect(store.get("d")?.owner).toEqual({ taskId: "y" });
    });

    it("rejects a session or owner id that could leave its folder", async () => {
        const { store } = await setup();
        await expectRejects(store.put(entry("../evil")), "Invalid");
        await expectRejects(store.markOwnersDeleted(["../evil"]), "Invalid");
        expect(store.all()).toEqual([]);
    });

    describe.each([
        ["renames work", undefined],
        ["renames are refused", fileProvider],
    ])("moving the transcript where %s", (_name, files) => {
        it("takes it out of session-logs and brings it back byte for byte", async () => {
            const { store } = await setup({ taskFiles: files, storeFiles: files });
            await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);

            await store.put(entry("s1"));
            expect(await content(sessionLog("t1", "s1"))).toBeNull();
            expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);

            await store.returnTranscript("s1");
            expect(await content(sessionLog("t1", "s1"))).toEqual(TRANSCRIPT);
            expect(await content(historyLog("s1"))).toBeNull();
            expect(store.get("s1")?.returning).toBe(true);
        });

        it("works without a transcript", async () => {
            const { store } = await setup({ taskFiles: files, storeFiles: files });
            await store.put(entry("s1"));
            await store.returnTranscript("s1");
            await store.forget("s1");
            expect(store.get("s1")).toBeUndefined();
            expect(await content(sessionLog("t1", "s1"))).toBeNull();
        });

        it("keeps the moved transcript when the same chat is put again", async () => {
            const { store } = await setup({ taskFiles: files, storeFiles: files });
            await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
            await store.put(entry("s1"));
            await store.put(entry("s1"));
            expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
        });

        it("forgets an entry for good", async () => {
            const { store } = await setup({ taskFiles: files, storeFiles: files });
            await store.put(entry("s1"));
            await store.forget("s1");
            const { store: next } = await setup({ taskFiles: files, storeFiles: files });
            expect(next.all()).toEqual([]);
            expect([...next.sessionIds()]).toEqual([]);
        });
    });

    /** Refuses renames, and writes only half of what is written to `target`. */
    function shortCopyTo(target: string): FileOperations {
        return {
            ...fileProvider,
            writeFile: async (path, data) => {
                await writeFile(path, path === target ? data.slice(0, data.length / 2) : data);
            },
        };
    }

    it("a short copy into history throws, keeps the source, and leaves no entry", async () => {
        const { store } = await setup({ taskFiles: shortCopyTo(historyLog("s1")) });
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await expectRejects(store.put(entry("s1")), "transcript");
        expect(await content(sessionLog("t1", "s1"))).toEqual(TRANSCRIPT);
        expect(store.get("s1")).toBeUndefined();
        const { store: next } = await setup();
        expect(next.all()).toEqual([]);
    });

    it("a transcript that can't be moved is an error, not a missing one", async () => {
        const { taskStore } = await setup();
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await expectRejects(
            taskStore.detachSdkTranscript("t1", "s1", join(dir, "no-such-folder", "log")),
            "ENOENT",
        );
        expect(await content(sessionLog("t1", "s1"))).toEqual(TRANSCRIPT);
    });

    it("a failed put keeps the transcript of an entry it could not read", async () => {
        await mkdir(chatDir("s1"), { recursive: true });
        await writeFile(entryFile("s1"), "{ torn");
        await writeFile(historyLog("s1"), TRANSCRIPT);
        const { store } = await setup({
            storeFiles: {
                ...defaultFileOperations,
                writeFile: () => Promise.reject(new Error("disk full")),
            },
        });
        await expectRejects(store.put(entry("s1")), "disk full");
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
    });

    it("a short copy back throws; cancelReturn leaves the chat complete in history", async () => {
        const { store } = await setup({ taskFiles: shortCopyTo(sessionLog("t1", "s1")) });
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        // The shared writer above only shortens the copy back, not this one.
        await store.put(entry("s1"));

        await expectRejects(store.returnTranscript("s1"), "transcript");
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);

        await store.cancelReturn("s1");
        expect(store.list({ taskId: "t1" })).toHaveLength(1);
        expect(store.get("s1")?.returning).toBeUndefined();
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
        expect(await content(sessionLog("t1", "s1"))).toBeNull();
    });

    it("cancelReturn after the transcript had gone back takes it into history again", async () => {
        const { store } = await setup();
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await store.put(entry("s1"));
        await store.returnTranscript("s1");

        await store.cancelReturn("s1");

        expect(store.get("s1")?.returning).toBeUndefined();
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
        expect(await content(sessionLog("t1", "s1"))).toBeNull();
    });

    it("putting a chat whose return failed keeps the complete history copy", async () => {
        const { store } = await setup({ taskFiles: shortCopyTo(sessionLog("t1", "s1")) });
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await store.put(entry("s1"));
        await expectRejects(store.returnTranscript("s1"), "transcript");

        await store.put(entry("s1"));

        expect(store.get("s1")?.returning).toBeUndefined();
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
    });

    it("a new store on the same folder sees the entries and skips a corrupt one", async () => {
        const { store } = await setup();
        await store.put(entry("good"));
        await store.put(entry("bad"));
        await writeFile(entryFile("bad"), "{ torn");

        const { store: next } = await setup();

        expect(next.all()).toEqual([entry("good")]);
        expect(await readFile(entryFile("bad"), "utf-8")).toBe("{ torn");
        // Its media must survive the sweep: the file may only be unreadable for now.
        expect([...next.sessionIds()].sort()).toEqual(["bad", "good"]);
    });

    it.each([
        ["another version", { ...entry("s1"), version: 2 }],
        ["another chat's id", entry("other")],
        ["no owner", { ...entry("s1"), owner: {} }],
        ["an unreadable time", { ...entry("s1"), closedAt: "soon" }],
        ["no ref", { version: 1, owner: { taskId: "t1" }, closedAt: entry("s1").closedAt }],
        ["null", null],
    ])("skips an entry with %s", async (_name, value) => {
        await mkdir(chatDir("s1"), { recursive: true });
        await writeFile(entryFile("s1"), JSON.stringify(value));
        const { store } = await setup();
        expect(store.all()).toEqual([]);
        expect(existsSync(entryFile("s1"))).toBe(true);
    });

    it("expires a chat 30 days after it was closed", async () => {
        const { store } = await setup();
        const now = Date.parse("2026-12-22T12:00:00.000Z");
        const closed = (ms: number) => ({ closedAt: new Date(now - ms).toISOString() });
        await store.put(entry("old", undefined, closed(30 * DAY_MS + 1)));
        await store.put(entry("young", undefined, closed(29 * DAY_MS)));
        expect(store.expired(now).map((e) => e.ref.id)).toEqual(["old"]);
    });

    it("loads a torn entry from the copy written before it, and repairs it", async () => {
        const { store } = await setup();
        await store.put(entry("s1"));
        await writeFile(
            nextFile("s1"),
            JSON.stringify(entry("s1", undefined, { returning: true })),
        );
        await writeFile(entryFile("s1"), '{"version":1,"re');

        const { store: next } = await setup();
        expect(next.get("s1")?.returning).toBe(true);

        const onDisk = JSON.parse(await readFile(entryFile("s1"), "utf-8")) as ClosedChatEntry;
        expect(onDisk.returning).toBe(true);
        expect(await content(nextFile("s1"))).toBeNull();
    });

    it("ignores a torn next copy beside a good entry", async () => {
        const { store } = await setup();
        await store.put(entry("s1"));
        await writeFile(nextFile("s1"), '{"version":1,"re');
        const { store: next } = await setup();
        expect(next.all()).toEqual([entry("s1")]);
    });

    it("patches an entry on disk too", async () => {
        const { store } = await setup();
        await store.put(entry("s1"));
        await store.patch("s1", (e) => ({ ...e, restoreError: "gone" }));
        expect(store.get("s1")?.restoreError).toBe("gone");
        const { store: next } = await setup();
        expect(next.get("s1")?.restoreError).toBe("gone");
        await expectRejects(
            store.patch("missing", (e) => e),
            "no longer in history",
        );
    });

    it("shares deletion marks between instances and drops them after 31 days", async () => {
        const { store } = await setup();
        const { store: other } = await setup({ instanceId: "dev-x" });
        await store.markOwnersDeleted(["t1", "p1"]);

        const now = Date.now();
        expect([...(await other.deletedOwners(now))].sort()).toEqual(["p1", "t1"]);
        expect([...(await other.deletedOwners(now + 31 * DAY_MS + 60_000))]).toEqual([]);
        expect([...(await store.deletedOwners(now))]).toEqual([]);
        expect(await readdir(join(root(), "deleted-owners"))).toEqual([]);
    });

    it("has no deletion marks before the first deletion", async () => {
        const { store } = await setup();
        expect([...(await store.deletedOwners(Date.now()))]).toEqual([]);
    });

    it("forget takes the entry out even when the disk refuses", async () => {
        const broken: FileOperations = {
            ...defaultFileOperations,
            unlink: () => Promise.reject(Object.assign(new Error("disk error"), { code: "EIO" })),
        };
        const { store: writer } = await setup();
        await writer.put(entry("s1", undefined, { closedAt: "2020-01-01T00:00:00.000Z" }));
        const { store } = await setup({ storeFiles: broken });
        expect(store.get("s1")).toBeDefined();

        await expectRejects(store.forget("s1"), "disk error");

        expect(store.get("s1")).toBeUndefined();
        expect(store.list({ taskId: "t1" })).toEqual([]);
        expect(store.expired(Date.now())).toEqual([]);
    });

    it("remove also deletes an entry that a failed forget left on disk", async () => {
        let failing = true;
        const { store } = await setup({
            storeFiles: {
                ...defaultFileOperations,
                unlink: (path) =>
                    failing ? Promise.reject(new Error("disk error")) : unlink(path),
            },
        });
        await store.put(entry("s1"));
        await expectRejects(store.forget("s1"), "disk error");

        failing = false;
        expect(await store.remove("s1")).toBeUndefined();

        const { store: next } = await setup();
        expect(next.all()).toEqual([]);
    });

    it("forget leaves the media, remove deletes it", async () => {
        const { store } = await setup();
        for (const id of ["s1", "s2"]) {
            await mkdir(join(mediaStore.root, id, "tool"), { recursive: true });
            await store.put(entry(id));
        }
        await writeFile(historyLog("s2"), TRANSCRIPT);

        await store.forget("s1");
        expect(existsSync(join(mediaStore.root, "s1"))).toBe(true);
        expect(existsSync(chatDir("s1"))).toBe(false);

        expect((await store.remove("s2"))?.ref.id).toBe("s2");
        expect(existsSync(join(mediaStore.root, "s2"))).toBe(false);
        expect(existsSync(chatDir("s2"))).toBe(false);
        expect(store.get("s2")).toBeUndefined();
        expect(await store.remove("s2")).toBeUndefined();
    });

    it("an error after the source was deleted is no failure", async () => {
        const { store } = await setup({
            taskFiles: {
                ...defaultFileOperations,
                rename: refused,
                unlink: async (path) => {
                    await unlink(path);
                    throw Object.assign(new Error("disk error"), { code: "EIO" });
                },
            },
        });
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await store.put(entry("s1"));
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
    });

    it("a removal that can't delete the entry keeps the whole chat", async () => {
        let failing = true;
        const flaky: FileOperations = {
            ...defaultFileOperations,
            unlink: (path) =>
                failing && path === entryFile("s1")
                    ? Promise.reject(Object.assign(new Error("disk error"), { code: "EIO" }))
                    : unlink(path),
        };
        const { store } = await setup({ storeFiles: flaky });
        await store.put(entry("s1"));
        await writeFile(historyLog("s1"), TRANSCRIPT);
        await mkdir(join(mediaStore.root, "s1", "tool"), { recursive: true });

        await expectRejects(store.remove("s1"), "disk error");
        expect(store.get("s1")).toBeDefined();
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
        expect(existsSync(join(mediaStore.root, "s1"))).toBe(true);

        failing = false;
        await store.remove("s1");
        expect(existsSync(chatDir("s1"))).toBe(false);
    });

    it("a removal is done when only the media can't be deleted: the sweep takes it", async () => {
        const { store } = await setup();
        await store.put(entry("s1"));
        mediaStore.remove = () => Promise.reject(new Error("disk error"));
        expect((await store.remove("s1"))?.ref.id).toBe("s1");
        expect(existsSync(chatDir("s1"))).toBe(false);
        expect([...store.sessionIds()]).toEqual([]);
    });

    it("trying a failed entry write again never leaves both copies torn", async () => {
        let mode: "ok" | "tear entry" | "tear any" = "ok";
        const tearing: FileOperations = {
            ...fileProvider,
            writeFile: async (path, data) => {
                const tear =
                    (mode === "tear entry" && path === entryFile("s1")) ||
                    (mode === "tear any" && path.endsWith(".json"));
                await writeFile(path, tear ? "" : data);
                if (tear) throw new Error("crash");
            },
        };
        const { store } = await setup({ storeFiles: tearing });
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await store.put(entry("s1"));

        mode = "tear entry";
        await expectRejects(store.returnTranscript("s1"), "crash");
        mode = "tear any";
        await expectRejects(store.returnTranscript("s1"), "crash");

        const { store: next } = await setup();
        expect(next.get("s1")?.returning).toBe(true);
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
    });

    it("returns the transcript to the owner the chat has now", async () => {
        const { store } = await setup();
        await writeFile(sessionLog("t1", "s1"), TRANSCRIPT);
        await store.put(entry("s1"));
        await store.returnTranscript("s1", { taskId: "t2" });
        expect(await content(sessionLog("t2", "s1"))).toEqual(TRANSCRIPT);
        await store.cancelReturn("s1");
        expect(await content(historyLog("s1"))).toEqual(TRANSCRIPT);
        expect(await content(sessionLog("t2", "s1"))).toBeNull();
    });

    it("still reads an entry on its way back to a chat in the master workspace", async () => {
        const { store } = await setup();
        await store.put(entry("s1"));
        await store.returnTranscript("s1", { master: true });
        const { store: next } = await setup();
        expect(next.get("s1")?.owner).toEqual({ master: true });
    });

    it("finishes a removal that a crash cut off after the entry was gone", async () => {
        await mkdir(chatDir("s1"), { recursive: true });
        await writeFile(historyLog("s1"), TRANSCRIPT);
        const { store } = await setup();
        expect(store.all()).toEqual([]);
        expect(existsSync(chatDir("s1"))).toBe(false);
    });

    it.each([
        ["emptied it anyway", true],
        ["left it as it was", false],
    ])("an error while emptying the source that %s loses nothing", async (_name, emptied) => {
        const source = sessionLog("t1", "s1");
        const { store } = await setup({
            taskFiles: {
                ...fileProvider,
                writeFile: async (path, data) => {
                    if (path !== source) return writeFile(path, data);
                    if (emptied) await writeFile(path, data);
                    throw Object.assign(new Error("disk error"), { code: "EIO" });
                },
            },
        });
        await writeFile(source, TRANSCRIPT);

        if (emptied) await store.put(entry("s1"));
        else await expectRejects(store.put(entry("s1")), "disk error");

        expect(await content(emptied ? historyLog("s1") : source)).toEqual(TRANSCRIPT);
        expect(store.all()).toHaveLength(emptied ? 1 : 0);
    });
});
