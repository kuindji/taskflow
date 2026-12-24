import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { RestartResumeFile, type RestartResumeList } from "../../src/services/restart-resume-file";
import { expectRejects } from "../expect-rejects";

let dir: string;
let path: string;
let file: RestartResumeFile;

function list(id: string, sessionId = "s1"): RestartResumeList {
    return {
        id,
        entries: [
            {
                sessionId,
                label: "Fix login",
                cutOff: false,
                queueHeld: false,
                queued: true,
                unread: false,
                startedBySessionId: null,
                heldChats: [],
                tried: false,
            },
        ],
        reports: [
            { sessionId, label: "Fix login", owner: { taskId: "t1" }, kind: "check-message" },
        ],
    };
}

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "restart-resume-file-"));
    path = join(dir, "restart-resume-main.json");
    file = new RestartResumeFile(path);
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

it("activates a pending list in one step, private to the owner", async () => {
    await file.writePending(list("a"));
    expect(await file.read()).toBeNull();
    if (process.platform !== "win32") {
        expect((await stat(`${path}.pending`)).mode & 0o777).toBe(0o600);
    }

    file.activatePending();
    expect(await file.read()).toEqual(list("a"));
    expect(await readdir(dir)).toEqual(["restart-resume-main.json"]);
});

it("reads the time of an unread mark, and lists from before it was saved", async () => {
    const withTime = (unreadSince: unknown) => {
        const saved = list("a");
        return { ...saved, entries: saved.entries.map((entry) => ({ ...entry, unreadSince })) };
    };
    for (const saved of [list("a"), withTime(null), withTime("2026-12-23T10:00:00.000Z")]) {
        await writeFile(path, JSON.stringify(saved));
        expect(await file.read()).toEqual(saved as RestartResumeList);
    }
    const errors = spyOn(console, "error").mockImplementation(() => {});
    await writeFile(path, JSON.stringify(withTime(5)));
    expect(await file.read()).toBeNull();
    errors.mockRestore();
});

it("changes and removes only the list it names", async () => {
    await file.writePending(list("a"));
    file.activatePending();
    const tried = (current: RestartResumeList): RestartResumeList => ({
        ...current,
        entries: current.entries.map((entry) => ({ ...entry, tried: true })),
    });

    await file.update("other", tried);
    await file.removeList("other");
    expect(await file.read()).toEqual(list("a"));
    await file.update("a", tried);
    expect((await file.read())?.entries[0].tried).toBe(true);
    await file.removeList("a");
    expect(await file.read()).toBeNull();
    await file.removeList("a");
});

it("keeps a new list that becomes active while an older one is being changed", async () => {
    await file.writePending(list("a"));
    file.activatePending();
    await file.writePending(list("b", "s2"));

    // The change runs in the tick before the write, so the new list wins during the write.
    const update = file.update("a", (current) => {
        file.activatePending();
        return current;
    });
    const removal = file.removeList("a");
    await Promise.all([update, removal]);

    expect(await file.read()).toEqual(list("b", "s2"));
    expect(await readdir(dir)).toEqual(["restart-resume-main.json"]);
});

it("clears the active list, removes everything, and accepts missing files", async () => {
    file.clearActive();
    await file.discardPending();
    await file.removeAll();

    await file.writePending(list("a"));
    file.activatePending();
    await file.writePending(list("b"));
    await file.discardPending();
    expect((await file.read())?.id).toBe("a");
    file.clearActive();
    expect(await readdir(dir)).toEqual([]);

    await file.writePending(list("a"));
    file.activatePending();
    await file.writePending(list("b"));
    await file.removeAll();
    expect(await readdir(dir)).toEqual([]);
});

it("reads a broken list as none and logs it", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
        for (const broken of ["{", "[]", '{"id":"a","entries":[{}],"reports":[]}']) {
            await writeFile(path, broken);
            log.mockClear();
            expect(await file.read()).toBeNull();
            expect(log).toHaveBeenCalledTimes(1);
        }
    } finally {
        log.mockRestore();
    }
});

it("reports a failed write", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    await chmod(dir, 0o500);
    try {
        await expectRejects(file.writePending(list("a")), "EACCES");
    } finally {
        await chmod(dir, 0o700);
    }
});
