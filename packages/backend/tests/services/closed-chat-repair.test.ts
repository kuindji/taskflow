import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { SessionRef } from "@taskflow/shared";
import { existsSync } from "fs";
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { expectRejects } from "../expect-rejects";
import { repairClosedChats } from "../../src/services/closed-chat-repair";
import { createClosedChatStore } from "../../src/services/closed-chat-store";
import type { ClosedChatEntry } from "../../src/services/closed-chat-store";
import { createMediaStore } from "../../src/services/media/media-store";
import { TaskStore } from "../../src/services/task-store";
import { defaultFileOperations } from "../../src/services/write-file-atomic";
import type { FileOperations } from "../../src/services/write-file-atomic";

const TRANSCRIPT = [
    '{"seq":1,"event":{"type":"turn.started","turnId":"1"}}',
    '{"seq":2,"event":{"type":"turn.completed","turnId":"1"}}',
    "",
].join("\n");
const PARTIAL = TRANSCRIPT.slice(0, 30);
const CLOSED_AT = "2026-12-20T10:00:00.000Z";

function refused(): Promise<never> {
    return Promise.reject(Object.assign(new Error("not permitted"), { code: "EPERM" }));
}

/** macOS File Provider (Dropbox): writes work, rename and unlink do not. */
const fileProvider: FileOperations = {
    ...defaultFileOperations,
    rename: refused,
    unlink: refused,
};

describe("repairClosedChats", () => {
    let dir: string;
    let taskId: string;

    beforeEach(async () => {
        dir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-closed-repair-")));
        const { taskStore } = await open();
        taskId = (await taskStore.createTask({ projectId: "p", title: "T", description: "" })).id;
    });
    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    const chatDir = (id: string) => join(dir, "closed-chats", "main", id);
    const historyLog = (id: string) => join(chatDir(id), "transcript.sdk.jsonl");
    const sessionLog = (id: string, ownerId = taskId) =>
        join(dir, "session-logs", `${ownerId}--${id}.sdk.jsonl`);

    /** A file's content, null when it is missing or empty: both mean there is none. */
    async function content(path: string): Promise<string | null> {
        return existsSync(path) ? (await readFile(path, "utf-8")) || null : null;
    }

    function ref(id: string, extra: Partial<SessionRef> = {}): SessionRef {
        return {
            id,
            type: "claude",
            mode: "sdk",
            label: `Chat ${id}`,
            createdAt: "2026-12-01T10:00:00.000Z",
            instance: "main",
            bootId: "boot-1",
            state: "live",
            ...extra,
        };
    }

    const entry = (id: string, extra: Partial<ClosedChatEntry> = {}): ClosedChatEntry => ({
        version: 1,
        ref: ref(id),
        owner: { taskId },
        closedAt: CLOSED_AT,
        ...extra,
    });

    async function writeEntry(id: string, value: ClosedChatEntry | string, next?: ClosedChatEntry) {
        await mkdir(chatDir(id), { recursive: true });
        const raw = typeof value === "string" ? value : JSON.stringify(value);
        await writeFile(join(chatDir(id), "entry.json"), raw);
        if (next) await writeFile(join(chatDir(id), "entry.next.json"), JSON.stringify(next));
    }

    async function open(files?: FileOperations) {
        const mediaStore = createMediaStore(dir, "main");
        const taskStore = new TaskStore(
            {
                projectsFile: join(dir, "projects.json"),
                tasksDir: join(dir, "tasks"),
                archiveDir: join(dir, "archive"),
                sessionLogsDir: join(dir, "session-logs"),
                taskLogsDir: join(dir, "task-logs"),
                mediaStore,
            },
            files,
        );
        await taskStore.init();
        const store = createClosedChatStore({
            root: join(dir, "closed-chats"),
            instanceId: "main",
            taskStore,
            mediaStore,
            fileOperations: files,
        });
        return { mediaStore, taskStore, store };
    }

    /** The start-up order of `index.ts`. */
    async function startUp(
        files?: FileOperations,
        prepare?: (opened: Awaited<ReturnType<typeof open>>) => void,
    ) {
        const opened = await open(files);
        prepare?.(opened);
        const { mediaStore, taskStore, store } = opened;
        await mediaStore.init();
        await store.init();
        await repairClosedChats({ store, taskStore, instanceId: "main" });
        await taskStore.repairMovedSessions("main");
        await taskStore.reconcileInterruptedSessions("main", "boot-2");
        await taskStore.sweepOrphanSessionLogs(store.sessionIds());
        return opened;
    }

    async function giveTask(...sessions: SessionRef[]) {
        const { taskStore } = await open();
        await taskStore.updateTask(taskId, { sessions });
    }

    /** The chat is open and complete, and only there. */
    async function expectOpen({ taskStore, store }: Awaited<ReturnType<typeof open>>) {
        const task = await taskStore.getTask(taskId);
        expect(task?.sessions.map((s) => [s.id, s.state])).toEqual([["s1", "interrupted"]]);
        expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
        expect(await content(historyLog("s1"))).toBeNull();
        expect(store.all()).toEqual([]);
        const again = await open();
        await again.store.init();
        expect(again.store.all()).toEqual([]);
    }

    interface CrashState {
        entry: () => ClosedChatEntry | string;
        next?: () => ClosedChatEntry;
        history?: string;
        log?: string;
    }
    const crashes: Array<[string, CrashState]> = [
        ["closing, before the transcript moved", { entry: () => entry("s1"), log: TRANSCRIPT }],
        ["closing, after the transcript moved", { entry: () => entry("s1"), history: TRANSCRIPT }],
        [
            "closing, during a fallback copy",
            { entry: () => entry("s1"), history: PARTIAL, log: TRANSCRIPT },
        ],
        ["restoring, after the ref was added", { entry: () => entry("s1"), history: TRANSCRIPT }],
        [
            "restoring, during a fallback copy",
            {
                entry: () => entry("s1", { returning: true }),
                history: TRANSCRIPT,
                log: PARTIAL,
            },
        ],
        [
            "restoring, after the transcript went back",
            { entry: () => entry("s1", { returning: true }), log: TRANSCRIPT },
        ],
        [
            "restoring, while `returning` was being written",
            {
                entry: () => '{"version":1,"ref":{"id',
                next: () => entry("s1", { returning: true }),
                history: TRANSCRIPT,
            },
        ],
        [
            "cancelling a return, while copying into history",
            { entry: () => entry("s1"), history: PARTIAL, log: TRANSCRIPT },
        ],
    ];

    describe.each([
        ["renames work", undefined],
        ["renames are refused", fileProvider],
    ])("after a crash, where %s", (_name, files) => {
        it.each(crashes)("%s: the chat is open with its whole transcript", async (_step, state) => {
            await giveTask(ref("s1"));
            await writeEntry("s1", state.entry(), state.next?.());
            if (state.history) await writeFile(historyLog("s1"), state.history);
            if (state.log) await writeFile(sessionLog("s1"), state.log);

            await expectOpen(await startUp(files));
        });
    });

    it("survives a crash of the repair itself, halfway through the copy", async () => {
        await giveTask(ref("s1"));
        await writeEntry("s1", entry("s1"));
        await writeFile(historyLog("s1"), TRANSCRIPT);

        await startUp({
            ...fileProvider,
            writeFile: async (path, data) => {
                if (path !== sessionLog("s1")) return writeFile(path, data);
                await writeFile(path, PARTIAL);
                throw new Error("crash");
            },
        });
        expect(await content(sessionLog("s1"))).toBe(PARTIAL);

        await expectOpen(await startUp(fileProvider));
    });

    it("survives a crash while a torn entry is being repaired", async () => {
        await giveTask(ref("s1"));
        await writeEntry("s1", "{ torn", entry("s1", { returning: true }));
        await writeFile(historyLog("s1"), TRANSCRIPT);

        // The start dies at its first in-place write to one of the entry's files.
        const { store } = await open({
            ...fileProvider,
            writeFile: async (path, data) => {
                if (!path.endsWith(".json")) return writeFile(path, data);
                await writeFile(path, String(data).slice(0, 10));
                throw new Error("crash");
            },
        });
        await store.init();

        await expectOpen(await startUp(fileProvider));
    });

    it("brings the transcript to the owner the chat was moved to", async () => {
        const { taskStore } = await open();
        const other = await taskStore.createTask({ projectId: "p", title: "B", description: "" });
        await taskStore.updateTask(other.id, { sessions: [ref("s1")] });
        await writeEntry("s1", entry("s1", { returning: true }));
        await writeFile(historyLog("s1"), TRANSCRIPT);
        await writeFile(sessionLog("s1", other.id), PARTIAL);

        const { store } = await startUp();

        expect(store.all()).toEqual([]);
        expect(await content(sessionLog("s1", other.id))).toBe(TRANSCRIPT);
    });

    it("a stale entry never moves an old log over the current owner's", async () => {
        const { taskStore } = await open();
        const other = await taskStore.createTask({ projectId: "p", title: "B", description: "" });
        await taskStore.updateTask(other.id, { sessions: [ref("s1")] });
        // Restored, but the entry could not be deleted; then a move back to its task crashed.
        await writeEntry("s1", entry("s1", { returning: true }));
        await writeFile(sessionLog("s1"), PARTIAL);
        await writeFile(sessionLog("s1", other.id), TRANSCRIPT);

        const { store } = await startUp();

        expect(store.all()).toEqual([]);
        expect(await content(sessionLog("s1", other.id))).toBe(TRANSCRIPT);
    });

    it("the sweep spares the chats of a task file it can't read", async () => {
        const { taskStore } = await open();
        const other = await taskStore.createTask({ projectId: "p", title: "B", description: "" });
        await writeFile(join(dir, "archive", `${taskId}.json`), "{ torn");
        await rm(join(dir, "tasks", `${taskId}.json`));
        await writeFile(sessionLog("s1"), TRANSCRIPT);
        await writeFile(sessionLog("s2", other.id), TRANSCRIPT);
        const media = await oldMedia("s1");

        await startUp();

        expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
        expect(existsSync(media)).toBe(true);
        // An owner that can be read, and doesn't list the chat, is still swept.
        expect(await content(sessionLog("s2", other.id))).toBeNull();
    });

    it.each([
        ["task", () => join(dir, "tasks", `${taskId}.json`)],
        ["projects", () => join(dir, "projects.json")],
    ])("the sweep trusts one read of a %s file that is being written", async (_name, path) => {
        const { taskStore } = await open();
        const project = await taskStore.addProject({ name: "P", path: dir });
        await taskStore.updateProject(project.id, { sessions: [ref("s2")] });
        await giveTask(ref("s1"));
        await writeFile(sessionLog("s1"), TRANSCRIPT);
        await writeFile(sessionLog("s2", project.id), TRANSCRIPT);
        const whole = await readFile(path(), "utf-8");
        await writeFile(path(), whole.slice(0, 20));

        // The other instance finishes its write right after the first look.
        const { taskStore: sweeping } = await open();
        const listArchived = sweeping.listArchived.bind(sweeping);
        sweeping.listArchived = async (...args) => {
            const archived = await listArchived(...args);
            await Bun.sleep(30);
            await writeFile(path(), whole);
            return archived;
        };
        await sweeping.sweepOrphanSessionLogs();

        expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
        expect(await content(sessionLog("s2", project.id))).toBe(TRANSCRIPT);
    });

    it.each(["archives", "unarchives"])(
        "the sweep finds a chat whose task another instance %s meanwhile",
        async (change) => {
            await giveTask(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const { taskStore: other } = await open();
            if (change === "unarchives") await other.archiveTask(taskId);

            const { taskStore } = await open();
            const lists = {
                listTasks: taskStore.listTasks.bind(taskStore),
                listArchived: taskStore.listArchived.bind(taskStore),
            };
            // The task moves right after the folder it moves to was read.
            let moved!: () => void;
            const afterMove = new Promise<void>((resolve) => (moved = resolve));
            let first = true;
            const readThenMove = async () => {
                if (!first) return;
                first = false;
                if (change === "archives") await other.archiveTask(taskId);
                else await other.unarchiveTask(taskId);
                moved();
            };
            const waitForMove = () => Promise.race([afterMove, Bun.sleep(100)]);
            taskStore.listArchived = async (...args) => {
                if (change === "unarchives") await waitForMove();
                const archived = await lists.listArchived(...args);
                if (change === "archives") await readThenMove();
                return archived;
            };
            taskStore.listTasks = async (...args) => {
                if (change === "archives") await waitForMove();
                const tasks = await lists.listTasks(...args);
                if (change === "unarchives") await readThenMove();
                return tasks;
            };

            await taskStore.sweepOrphanSessionLogs();
            expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
        },
    );

    it("the sweep waits while the projects file can't be read", async () => {
        await writeFile(join(dir, "projects.json"), "[{ torn");
        await writeFile(sessionLog("s1", "some-project"), TRANSCRIPT);
        const media = await oldMedia("s1");
        await startUp();
        expect(await content(sessionLog("s1", "some-project"))).toBe(TRANSCRIPT);
        expect(existsSync(media)).toBe(true);
    });

    it("one chat that can't be repaired does not stop the others", async () => {
        await giveTask(ref("s0"), ref("s1"));
        for (const id of ["s0", "s1"]) {
            await writeEntry(id, entry(id));
            await writeFile(historyLog(id), TRANSCRIPT);
        }
        await startUp({
            ...defaultFileOperations,
            rename: (from, to) =>
                from === historyLog("s0")
                    ? Promise.reject(new Error("disk error"))
                    : defaultFileOperations.rename(from, to),
        });
        expect(await content(historyLog("s0"))).toBe(TRANSCRIPT);
        expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
    });

    it("repairs a chat of a project", async () => {
        const { taskStore } = await open();
        const project = await taskStore.addProject({ name: "P", path: dir });
        await taskStore.updateProject(project.id, { sessions: [ref("s1")] });
        await writeEntry("s1", entry("s1", { owner: { projectId: project.id } }));
        await writeFile(historyLog("s1"), TRANSCRIPT);

        const { store } = await startUp();

        expect(store.all()).toEqual([]);
        expect(await content(sessionLog("s1", project.id))).toBe(TRANSCRIPT);
    });

    /** A media folder last touched two days ago: old enough for the orphan sweep. */
    async function oldMedia(id: string): Promise<string> {
        const media = join(dir, "sdk-media", "main", id);
        const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
        await mkdir(join(media, "tool"), { recursive: true });
        await utimes(join(media, "tool"), old, old);
        await utimes(media, old, old);
        return media;
    }

    it("leaves a finished close alone, and its old media", async () => {
        await writeEntry("s1", entry("s1"));
        await writeFile(historyLog("s1"), TRANSCRIPT);
        await writeEntry("torn", "{ torn");
        const kept = [await oldMedia("s1"), await oldMedia("torn")];
        const orphan = await oldMedia("gone");

        const { store } = await startUp();

        expect(store.all()).toEqual([entry("s1")]);
        expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        expect(kept.map((path) => existsSync(path))).toEqual([true, true]);
        expect(existsSync(orphan)).toBe(false);
    });

    it("keeps an entry whose task file is missing or torn", async () => {
        await writeEntry("s1", entry("s1", { owner: { taskId: "no-such-task" } }));
        await writeEntry("s2", entry("s2"));
        await writeFile(join(dir, "tasks", `${taskId}.json`), "{ torn");
        const { store } = await startUp();
        expect(
            store
                .all()
                .map((e) => e.ref.id)
                .sort(),
        ).toEqual(["s1", "s2"]);
    });

    describe("archived tasks", () => {
        async function archiveWith(...sessions: SessionRef[]) {
            const { taskStore } = await open();
            await taskStore.updateTask(taskId, { sessions });
            await taskStore.archiveTask(taskId);
        }
        const archivedIds = async (taskStore: TaskStore) =>
            (await taskStore.getArchived(taskId))?.sessions.map((s) => s.id);

        it("moves this instance's chat into history and leaves another's", async () => {
            await archiveWith(
                ref("s1", { flow: { flowId: "f", actionEntryId: "a" } }),
                ref("s2", { instance: "dev-x" }),
            );
            await writeFile(sessionLog("s1"), TRANSCRIPT);

            const { taskStore, store } = await startUp();

            const [closed] = store.list({ taskId });
            expect(closed.ref).toEqual(ref("s1", { automatedOpening: true }));
            expect(Date.now() - Date.parse(closed.closedAt)).toBeLessThan(60_000);
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
            expect(await content(sessionLog("s1"))).toBeNull();
            expect(await archivedIds(taskStore)).toEqual(["s2"]);
        });

        it("keeps the first closing time and the reason of a restored chat", async () => {
            await archiveWith(ref("s1", { closedAt: CLOSED_AT, restoreError: "gone" }));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const { store } = await startUp();
            expect(store.get("s1")).toEqual(entry("s1", { restoreError: "gone" }));
        });

        it("starts a new 30 days when a stale entry of an earlier close is still there", async () => {
            await archiveWith(ref("s1"));
            await writeEntry("s1", entry("s1", { returning: true, restoreError: "old" }));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const { store } = await startUp();
            const closed = store.get("s1");
            expect(Date.now() - Date.parse(closed?.closedAt ?? "")).toBeLessThan(60_000);
            expect(closed?.restoreError).toBeUndefined();
        });

        it.each([
            ["the close was", undefined, PARTIAL, TRANSCRIPT],
            ["a restore was", true as const, TRANSCRIPT, PARTIAL],
        ])("finishes the move %s halfway through", async (_name, returning, history, log) => {
            // A restore puts the first closing time on the ref.
            await archiveWith(ref("s1", returning ? { closedAt: CLOSED_AT } : {}));
            await writeEntry("s1", entry("s1", returning ? { returning } : {}));
            await writeFile(historyLog("s1"), history);
            await writeFile(sessionLog("s1"), log);

            const { taskStore, store } = await startUp();

            expect(store.all()).toEqual([entry("s1")]);
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
            expect(await archivedIds(taskStore)).toEqual([]);
        });

        it("drops what does not belong in history", async () => {
            await archiveWith(
                ref("shell", { type: "shell", mode: undefined }),
                ref("remote", { remoteControl: true }),
                ref("unused-sdk"),
                ref("unused-cli", { mode: "cli", messaged: false }),
                ref("old-cli", { mode: undefined }),
            );
            const { taskStore, store } = await startUp();
            expect(store.all().map((e) => e.ref.id)).toEqual(["old-cli"]);
            expect(await archivedIds(taskStore)).toEqual([]);
        });

        it("has every chat in history before it rewrites the task file", async () => {
            await archiveWith(ref("s1"), ref("s2"), ref("shell", { type: "shell" }));
            for (const id of ["s1", "s2"]) await writeFile(sessionLog(id), TRANSCRIPT);
            const stored: number[] = [];

            const { taskStore } = await startUp(undefined, ({ taskStore: tasks, store }) => {
                const update = tasks.updateArchived.bind(tasks);
                tasks.updateArchived = (id, updates) => {
                    stored.push(store.all().length);
                    return update(id, updates);
                };
            });

            expect(stored).toEqual([2]);
            expect(await archivedIds(taskStore)).toEqual([]);
        });

        it("keeps the ref of a chat that could not be stored", async () => {
            await archiveWith(ref("s1"), ref("s2"));
            for (const id of ["s1", "s2"]) await writeFile(sessionLog(id), TRANSCRIPT);
            const { taskStore, store } = await startUp(undefined, ({ store: closed }) => {
                const put = closed.put.bind(closed);
                closed.put = (value) =>
                    value.ref.id === "s1" ? Promise.reject(new Error("disk error")) : put(value);
            });
            expect(store.all().map((e) => e.ref.id)).toEqual(["s2"]);
            expect(await archivedIds(taskStore)).toEqual(["s1"]);
            expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
        });

        it("gives the chat back when the task is unarchived meanwhile", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const { taskStore: otherInstance } = await open();
            await expectOpen(
                await startUp(undefined, ({ store }) => {
                    const put = store.put.bind(store);
                    store.put = async (value) => {
                        await put(value);
                        await otherInstance.unarchiveTask(taskId);
                    };
                }),
            );
        });

        it("gives the chat back when that unarchive crashed before its last step", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const task = await readFile(join(dir, "archive", `${taskId}.json`), "utf-8");
            await expectOpen(
                await startUp(undefined, ({ store }) => {
                    const put = store.put.bind(store);
                    store.put = async (value) => {
                        await put(value);
                        await writeFile(join(dir, "tasks", `${taskId}.json`), task);
                    };
                }),
            );
        });

        it("drops the ref a crashed move left behind, so it can't claim the chat later", async () => {
            await archiveWith(ref("s1"));
            const { taskStore: before } = await open();
            const other = await before.createTask({ projectId: "p", title: "B", description: "" });
            await before.updateTask(other.id, { sessions: [ref("s1")] });
            await writeFile(sessionLog("s1", other.id), TRANSCRIPT);

            const { taskStore, store } = await startUp();

            expect(await archivedIds(taskStore)).toEqual([]);
            expect((await taskStore.getTask(other.id))?.sessions.map((s) => s.id)).toEqual(["s1"]);
            expect(store.all()).toEqual([]);
            expect(await content(sessionLog("s1", other.id))).toBe(TRANSCRIPT);
        });

        it("loses nothing when another instance archives the task meanwhile", async () => {
            await giveTask(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const { taskStore: otherInstance } = await open();
            let done = false;
            await startUp(undefined, ({ taskStore }) => {
                const [listTasks, listArchived] = [
                    taskStore.listTasks.bind(taskStore),
                    taskStore.listArchived.bind(taskStore),
                ];
                // Between the first look at the active tasks and the one at the archive,
                // whichever way round they come.
                let tasksRead!: () => void;
                const afterTasks = new Promise<void>((resolve) => (tasksRead = resolve));
                taskStore.listTasks = async (...args) => {
                    const tasks = await listTasks(...args);
                    if (!done) {
                        done = true;
                        await otherInstance.archiveTask(taskId);
                    }
                    tasksRead();
                    return tasks;
                };
                taskStore.listArchived = async (...args) => {
                    await Promise.race([afterTasks, Bun.sleep(100)]);
                    return listArchived(...args);
                };
            });
            // The next start, at the latest, has it in history.
            const { store } = await startUp();
            expect(store.list({ taskId }).map((e) => e.ref.id)).toEqual(["s1"]);
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("loses nothing while another instance is between the two steps of archiving", async () => {
            await giveTask(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const active = join(dir, "tasks", `${taskId}.json`);
            await writeFile(join(dir, "archive", `${taskId}.json`), await readFile(active));

            await startUp(undefined, ({ taskStore }) => {
                const listTasks = taskStore.listTasks.bind(taskStore);
                taskStore.listTasks = async (...args) => {
                    const tasks = await listTasks(...args);
                    await rm(active, { force: true });
                    return tasks;
                };
            });

            const { store } = await startUp();
            expect(store.list({ taskId }).map((e) => e.ref.id)).toEqual(["s1"]);
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("takes the chat out of history again when the task file can't be written", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);

            const { taskStore, store } = await startUp(undefined, ({ taskStore: tasks }) => {
                tasks.updateArchived = () => Promise.reject(new Error("disk error"));
            });

            expect(store.all()).toEqual([]);
            expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
            expect(await archivedIds(taskStore)).toEqual(["s1"]);
            expect((await startUp()).store.list({ taskId })).toHaveLength(1);
        });

        it("keeps the chat in history when the task file was written after all", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);

            const { taskStore, store } = await startUp(undefined, ({ taskStore: tasks }) => {
                const update = tasks.updateArchived.bind(tasks);
                tasks.updateArchived = async (...args) => {
                    await update(...args);
                    throw new Error("could not remove the lock");
                };
            });

            expect(await archivedIds(taskStore)).toEqual([]);
            expect(store.list({ taskId }).map((e) => e.ref.id)).toEqual(["s1"]);
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("clears the refs a crashed unarchive left in the archive", async () => {
            await archiveWith(ref("s1"), ref("s2"), ref("s3", { instance: "dev-x" }));
            const archived = JSON.parse(
                await readFile(join(dir, "archive", `${taskId}.json`), "utf-8"),
            ) as object;
            await writeFile(
                join(dir, "tasks", `${taskId}.json`),
                JSON.stringify({ ...archived, status: "active", sessions: [ref("s1")] }),
            );
            for (const id of ["s1", "s2"]) await writeFile(sessionLog(id), TRANSCRIPT);

            const { taskStore } = await startUp();

            expect(await archivedIds(taskStore)).toEqual(["s3"]);
            const task = await taskStore.getTask(taskId);
            expect(task?.sessions.map((s) => s.id)).toEqual(["s1"]);
            expect(await content(sessionLog("s1"))).toBe(TRANSCRIPT);
        });

        it("unarchiving again after a half-finished unarchive keeps the chats", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const archived = await readFile(join(dir, "archive", `${taskId}.json`), "utf-8");
            await writeFile(
                join(dir, "tasks", `${taskId}.json`),
                archived.replace('"archived"', '"active"'),
            );
            const { taskStore } = await startUp();

            // Another instance is writing the active record: it is still the newer one.
            const file = join(dir, "tasks", `${taskId}.json`);
            const active = await readFile(file, "utf-8");
            await writeFile(file, active.slice(0, 40));
            await expectRejects(taskStore.unarchiveTask(taskId), "can't be read right now");
            expect(await readFile(file, "utf-8")).toBe(active.slice(0, 40));
            await writeFile(file, active);

            const task = await taskStore.unarchiveTask(taskId);

            expect(task.sessions.map((s) => s.id)).toEqual(["s1"]);
            expect(await taskStore.getArchived(taskId)).toBeNull();
            await expectOpen(await startUp());
        });

        it("deleting a task after a half-finished unarchive deletes both records", async () => {
            await archiveWith(ref("s1"));
            const archived = await readFile(join(dir, "archive", `${taskId}.json`), "utf-8");
            await writeFile(
                join(dir, "tasks", `${taskId}.json`),
                archived.replace('"archived"', '"active"'),
            );
            const { taskStore } = await startUp();

            await taskStore.deleteTask(taskId);

            expect(await taskStore.getTask(taskId)).toBeNull();
            expect(await taskStore.getArchived(taskId)).toBeNull();
        });

        it("an outdated archive record doesn't decide where a chat belongs", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const { taskStore: before } = await open();
            const other = await before.createTask({ projectId: "p", title: "B", description: "" });
            await writeFile(
                join(dir, "archive", `${other.id}.json`),
                JSON.stringify({ ...other, status: "archived", sessions: [ref("s1")] }),
            );
            await before.appendSessionOutput(other.id, "s1", 1, "old output");

            const { store } = await startUp();

            expect(store.all().map((e) => e.owner)).toEqual([{ taskId }]);
        });

        it("the sweep spares a transcript that could not be reclaimed", async () => {
            await archiveWith(ref("s1"));
            const elsewhere = sessionLog("s1", "move-target");
            await writeFile(elsewhere, TRANSCRIPT);
            await startUp({
                ...fileProvider,
                writeFile: async (path, data) => {
                    if (path !== sessionLog("s1")) return writeFile(path, data);
                    await writeFile(path, PARTIAL);
                    throw new Error("disk error");
                },
            });
            expect(await content(elsewhere)).toBe(TRANSCRIPT);

            await startUp();
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
            expect(await content(elsewhere)).toBeNull();
        });

        it.each([
            ["SDK", true],
            ["SDK", false],
            ["terminal", true],
            ["terminal", false],
        ])(
            "gives a %s chat two archived tasks list to the one with its log (first: %p)",
            async (kind, ownFirst) => {
                const chat = ref("s1", { mode: kind === "SDK" ? "sdk" : "cli" });
                await archiveWith(chat);
                const { taskStore: before } = await open();
                const { id } = await before.createTask({
                    projectId: "p",
                    title: "B",
                    description: "",
                });
                await before.updateTask(id, { sessions: [chat] });
                await before.archiveTask(id);
                if (kind === "SDK") await writeFile(sessionLog("s1", id), TRANSCRIPT);
                else await before.appendSessionOutput(id, "s1", 1, "output");

                const { taskStore, store } = await startUp(undefined, ({ taskStore: tasks }) => {
                    const listArchived = tasks.listArchived.bind(tasks);
                    tasks.listArchived = async (...args) =>
                        (await listArchived(...args)).sort((a) =>
                            (a.id === taskId) === ownFirst ? -1 : 1,
                        );
                });

                expect(store.all().map((e) => e.owner)).toEqual([{ taskId: id }]);
                if (kind === "SDK") expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
                expect(await archivedIds(taskStore)).toEqual([]);
            },
        );

        it("finds the transcript a crashed move left under another task", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1", "move-target"), TRANSCRIPT);
            const { store } = await startUp();
            expect(store.list({ taskId }).map((e) => e.ref.id)).toEqual(["s1"]);
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("prefers the complete transcript to what a crash copied of it", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), PARTIAL);
            // Two moves: the first failed early, the second got the whole transcript.
            await writeFile(sessionLog("s1", "a-target"), TRANSCRIPT.slice(0, 50));
            await writeFile(sessionLog("s1", "b-target"), TRANSCRIPT);
            await writeFile(sessionLog("s1", "c-target"), TRANSCRIPT.slice(0, 40));
            await startUp();
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("keeps its own transcript when a longer one elsewhere is not its continuation", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            // Left by a failed move, before the log it was copied from was compacted.
            await writeFile(sessionLog("s1", "move-target"), `{"seq":0}\n${TRANSCRIPT}`);
            await startUp();
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("keeps its own transcript when the copy elsewhere is the partial one", async () => {
            await archiveWith(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            await writeFile(sessionLog("s1", "move-target"), PARTIAL);
            await startUp();
            expect(await content(historyLog("s1"))).toBe(TRANSCRIPT);
        });

        it("leaves the chat open when a crash left the task active as well", async () => {
            await giveTask(ref("s1"));
            await writeFile(sessionLog("s1"), TRANSCRIPT);
            const task = await readFile(join(dir, "tasks", `${taskId}.json`), "utf-8");
            await writeFile(join(dir, "archive", `${taskId}.json`), task);
            await expectOpen(await startUp());
        });
    });
});
