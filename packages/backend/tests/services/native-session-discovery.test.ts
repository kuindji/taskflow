import { afterEach, describe, expect, it, jest } from "bun:test";
import { createHash } from "crypto";
import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import { pathToFileURL } from "url";
import { Database } from "bun:sqlite";
import {
    acquireNativeSessionLaunchLock,
    captureNativeSessionIds,
    discoverNativeSessionId,
    findNativeSessionId,
    nativeConversationExists,
    tryAcquireNativeSessionLaunchLock,
} from "../../src/services/native-session-discovery";

const dirs: string[] = [];
afterEach(async () => {
    let dir = dirs.pop();
    while (dir) {
        await rm(dir, { recursive: true, force: true });
        dir = dirs.pop();
    }
});

async function codexHomeWithSession(id: string, cwd: string): Promise<string> {
    const home = await mkdtemp(join(tmpdir(), "taskflow-codex-home-"));
    dirs.push(home);
    const dayDir = join(home, "sessions", "2026", "09", "17");
    await mkdir(dayDir, { recursive: true });
    await writeFile(
        join(dayDir, `rollout-${id}.jsonl`),
        `${JSON.stringify({ type: "session_meta", payload: { id, cwd, timestamp: new Date().toISOString() } })}\n`,
    );
    return home;
}

/** Kimi Code's layout: one directory per conversation, named by the ID `--session` takes. */
async function kimiHomeWithSession(
    id: string,
    workDir = "/work/repo",
    home?: string,
    state: Record<string, unknown> = { workDir },
): Promise<string> {
    if (!home) {
        home = await mkdtemp(join(tmpdir(), "taskflow-kimi-home-"));
        dirs.push(home);
    }
    const workspace = `wd_${workDir.split("/").pop()}_0123456789ab`;
    const sessionDir = join(home, "sessions", workspace, id);
    await mkdir(join(sessionDir, "agents", "main"), { recursive: true });
    await writeFile(join(sessionDir, "state.json"), JSON.stringify(state));
    await writeFile(join(sessionDir, "agents", "main", "wire.jsonl"), "{}\n");
    return home;
}

describe("Kimi native session discovery", () => {
    it("identifies a new Kimi conversation by its session directory", async () => {
        const startedAt = Date.now();
        const home = await kimiHomeWithSession("session_4f1c2d3e-0000-4000-8000-000000000001");
        const id = await discoverNativeSessionId("kimi", "/work/repo", new Set(), startedAt, home);
        expect(id).toBe("session_4f1c2d3e-0000-4000-8000-000000000001");
    });

    it("reads the folder of a Kimi 2 conversation", async () => {
        const startedAt = Date.now();
        const own = "session_4f1c2d3e-0000-4000-8000-00000000000c";
        const other = "session_4f1c2d3e-0000-4000-8000-00000000000d";
        const home = await kimiHomeWithSession(own, "/work/a", undefined, {
            version: 2,
            cwd: "/work/a",
        });
        await kimiHomeWithSession(other, "/work/b", home, { version: 2, cwd: "/work/b" });
        const id = await discoverNativeSessionId("kimi", "/work/a", new Set(), startedAt, home);
        expect(id).toBe(own);
    });

    it("ignores a Kimi conversation another workspace started at the same time", async () => {
        const startedAt = Date.now();
        const home = await kimiHomeWithSession(
            "session_4f1c2d3e-0000-4000-8000-00000000000a",
            "/work/a",
        );
        await kimiHomeWithSession("session_4f1c2d3e-0000-4000-8000-00000000000b", "/work/b", home);
        const id = await discoverNativeSessionId("kimi", "/work/a", new Set(), startedAt, home);
        expect(id).toBe("session_4f1c2d3e-0000-4000-8000-00000000000a");
    });

    it("counts an existing Kimi conversation once in the baseline", async () => {
        const home = await kimiHomeWithSession("session_4f1c2d3e-0000-4000-8000-000000000002");
        const ids = await captureNativeSessionIds("kimi", "/work/repo", home);
        expect([...ids]).toEqual(["session_4f1c2d3e-0000-4000-8000-000000000002"]);
    });
});

async function antigravityHomeWithRows(
    rows: Array<{
        id: string;
        workspaces: string[];
        lastModifiedTime?: string;
        parentId?: string;
        createConvDb?: boolean;
    }>,
): Promise<string> {
    const home = await mkdtemp(join(tmpdir(), "taskflow-agy-home-"));
    dirs.push(home);
    await mkdir(join(home, "conversations"), { recursive: true });
    const db = new Database(join(home, "conversation_summaries.db"));
    try {
        db.run(`
            CREATE TABLE conversation_summaries (
                conversation_id text PRIMARY KEY,
                workspace_uris text NOT NULL,
                last_modified_time datetime NOT NULL,
                parent_conversation_id text NOT NULL DEFAULT ""
            );
        `);
        const insert = db.query(
            "INSERT INTO conversation_summaries (conversation_id, workspace_uris, last_modified_time, parent_conversation_id) VALUES (?, ?, ?, ?)",
        );
        for (const row of rows) {
            const uris = JSON.stringify(row.workspaces.map((dir) => pathToFileURL(dir).href));
            const modified =
                row.lastModifiedTime ??
                new Date().toISOString().replace("T", " ").replace("Z", "+00:00");
            insert.run(row.id, uris, modified, row.parentId ?? "");
            if (row.createConvDb) {
                await writeFile(join(home, "conversations", `${row.id}.db`), "");
            }
        }
    } finally {
        db.close();
    }
    return home;
}

describe("Antigravity native session discovery", () => {
    it("discovers a new conversation matching cwd even when --add-dir adds extra workspace URIs", async () => {
        const startedAt = Date.now();
        const home = await antigravityHomeWithRows([
            {
                id: "agy-conv-1",
                workspaces: ["/tmp/taskflow-prompt", "/work/repo"],
            },
            {
                id: "agy-conv-other",
                workspaces: ["/work/other"],
            },
            {
                id: "agy-subagent",
                workspaces: ["/work/repo"],
                parentId: "agy-conv-1",
            },
        ]);
        const id = await discoverNativeSessionId(
            "antigravity",
            "/work/repo",
            new Set(),
            startedAt,
            home,
        );
        expect(id).toBe("agy-conv-1");
    });

    it("falls back to conversations/<id>.db mtime when last_modified_time is zero", async () => {
        const startedAt = Date.now();
        const home = await antigravityHomeWithRows([
            {
                id: "agy-conv-zero",
                workspaces: ["/work/repo"],
                lastModifiedTime: "0001-01-01 00:00:00+00:00",
                createConvDb: true,
            },
        ]);
        const id = await discoverNativeSessionId(
            "antigravity",
            "/work/repo",
            new Set(),
            startedAt,
            home,
        );
        expect(id).toBe("agy-conv-zero");
    });

    it("captures existing Antigravity conversations in baseline", async () => {
        const home = await antigravityHomeWithRows([
            { id: "agy-existing", workspaces: ["/work/repo"] },
        ]);
        const ids = await captureNativeSessionIds("antigravity", "/work/repo", home);
        expect([...ids]).toEqual(["agy-existing"]);
    });

    it("captures existing Antigravity conversations from a cleanly closed WAL database with no sidecars", async () => {
        const home = await mkdtemp(join(tmpdir(), "taskflow-agy-wal-"));
        dirs.push(home);
        const dbPath = join(home, "conversation_summaries.db");
        const db = new Database(dbPath);
        try {
            db.run("PRAGMA journal_mode=WAL;");
            db.run(`
                CREATE TABLE conversation_summaries (
                    conversation_id text PRIMARY KEY,
                    workspace_uris text NOT NULL,
                    last_modified_time datetime NOT NULL,
                    parent_conversation_id text NOT NULL DEFAULT ""
                );
            `);
            db.query(
                "INSERT INTO conversation_summaries (conversation_id, workspace_uris, last_modified_time, parent_conversation_id) VALUES (?, ?, ?, '')",
            ).run(
                "agy-wal-closed",
                JSON.stringify([pathToFileURL("/work/repo").href]),
                new Date().toISOString().replace("T", " ").replace("Z", "+00:00"),
            );
            db.run("PRAGMA wal_checkpoint(TRUNCATE);");
        } finally {
            db.close();
        }
        await rm(`${dbPath}-wal`, { force: true });
        await rm(`${dbPath}-shm`, { force: true });

        const ids = await captureNativeSessionIds("antigravity", "/work/repo", home);
        expect([...ids]).toEqual(["agy-wal-closed"]);
    });
});

describe("native session discovery with account homes", () => {
    it("reads Codex sessions from the given home dir", async () => {
        const home = await codexHomeWithSession("abc-123", "/work/repo");
        const ids = await captureNativeSessionIds("codex", "/work/repo", home);
        expect([...ids]).toEqual(["abc-123"]);
    });

    it("locks per home dir so different accounts launch concurrently", async () => {
        const releaseA = await acquireNativeSessionLaunchLock("codex", "/homes/a");
        const started = Date.now();
        const releaseB = await acquireNativeSessionLaunchLock("codex", "/homes/b");
        expect(Date.now() - started).toBeLessThan(1_000);
        await releaseA();
        await releaseB();
    });

    it("serializes launches that share one home dir", async () => {
        const releaseA = await acquireNativeSessionLaunchLock("codex", "/homes/shared");
        const started = Date.now();
        const pendingB = acquireNativeSessionLaunchLock("codex", "/homes/shared");
        const timer = setTimeout(() => void releaseA(), 200);
        const releaseB = await pendingB;
        clearTimeout(timer);
        expect(Date.now() - started).toBeGreaterThan(50);
        await releaseB();
    });
});

describe("whether an agent still has a conversation", () => {
    const ID = "4f1c2d3e-0000-4000-8000-000000000001";

    async function homeWith(...files: string[]): Promise<string> {
        const home = await mkdtemp(join(tmpdir(), "taskflow-agent-home-"));
        dirs.push(home);
        for (const file of files) {
            await mkdir(join(home, file, ".."), { recursive: true });
            await writeFile(join(home, file), "{}\n");
        }
        return home;
    }

    it("looks for Pi's file", async () => {
        const home = await homeWith("chat.jsonl");
        expect(await nativeConversationExists("pi", join(home, "chat.jsonl"), {})).toBe(true);
        expect(await nativeConversationExists("pi", join(home, "gone.jsonl"), {})).toBe(false);
    });

    it("looks in every project of Claude", async () => {
        const homeDir = await homeWith("projects/-a/other.jsonl", `projects/-b/${ID}.jsonl`);
        expect(await nativeConversationExists("claude", ID, { homeDir })).toBe(true);
        expect(await nativeConversationExists("claude", "gone", { homeDir })).toBe(false);
    });

    it("finds a Codex rollout by the id in its name, compressed or not", async () => {
        const homeDir = await homeWith(
            `sessions/2026/12/01/rollout-2026-12-01T10-00-00-${ID}.jsonl.zst`,
            "archived_sessions/rollout-2026-12-01T10-00-00-archived.jsonl",
        );
        expect(await nativeConversationExists("codex", ID, { homeDir })).toBe(true);
        expect(await nativeConversationExists("codex", "archived", { homeDir })).toBeNull();
        expect(await nativeConversationExists("codex", "gone", { homeDir })).toBe(false);
    });

    it("looks for Kimi's folder, and can't tell for an id of another kind", async () => {
        const homeDir = await kimiHomeWithSession(`session_${ID}`);
        expect(await nativeConversationExists("kimi", `session_${ID}`, { homeDir })).toBe(true);
        expect(await nativeConversationExists("kimi", "session_gone", { homeDir })).toBe(false);
        expect(await nativeConversationExists("kimi", ID, { homeDir })).toBeNull();
    });

    it("looks in OpenCode's database, of version 2 or older", async () => {
        for (const table of ["session", "session_v2"]) {
            const homeDir = await homeWith();
            using db = new Database(join(homeDir, "opencode.db"), { create: true });
            db.run(`CREATE TABLE ${table} (id text)`);
            db.run(`INSERT INTO ${table} VALUES ('ses_kept')`);
            expect(await nativeConversationExists("opencode", "ses_kept", { homeDir })).toBe(true);
            expect(await nativeConversationExists("opencode", "ses_gone", { homeDir })).toBe(false);
        }
    });

    it("can't tell from an OpenCode database without a table it knows", async () => {
        const homeDir = await homeWith();
        using db = new Database(join(homeDir, "opencode.db"), { create: true });
        db.run("CREATE TABLE chats (id text)");
        expect(await nativeConversationExists("opencode", "ses_kept", { homeDir })).toBeNull();
    });

    it("looks for Antigravity's conversation file", async () => {
        const homeDir = await homeWith(`conversations/${ID}.db`);
        expect(await nativeConversationExists("antigravity", ID, { homeDir })).toBe(true);
        expect(await nativeConversationExists("antigravity", "gone", { homeDir })).toBe(false);
    });

    it("can't tell without the agent's folder", async () => {
        const homeDir = await homeWith();
        for (const type of ["claude", "codex", "kimi", "opencode", "antigravity"] as const) {
            expect(await nativeConversationExists(type, "session_x", { homeDir })).toBeNull();
        }
    });
});

describe("one look for a conversation", () => {
    const CWD = "/work/repo";
    const exclude = new Set<string>();

    async function codexHome(
        ...conversations: Array<{ id: string; cwd?: string; source?: unknown }>
    ): Promise<string> {
        const home = await mkdtemp(join(tmpdir(), "taskflow-codex-look-"));
        dirs.push(home);
        const day = join(home, "sessions", "2026", "12", "22");
        await mkdir(day, { recursive: true });
        for (const { id, cwd = CWD, source = "cli" } of conversations) {
            const meta = { id, cwd, source, timestamp: new Date().toISOString() };
            await writeFile(
                join(day, `rollout-${id}.jsonl`),
                `${JSON.stringify({ type: "session_meta", payload: meta })}\n`,
            );
        }
        return home;
    }

    it("finds one that was created a minute after the launch", async () => {
        const homeDir = await codexHome({ id: "late" }, { id: "elsewhere", cwd: "/work/other" });
        const startedAt = Date.now() - 60_000;
        expect(
            await findNativeSessionId({ type: "codex", cwd: CWD, homeDir, startedAt, exclude }),
        ).toBe("late");
    });

    it("doesn't choose between two, and skips those that are taken", async () => {
        const homeDir = await codexHome({ id: "a" }, { id: "b" });
        const query = { type: "codex", cwd: CWD, homeDir, startedAt: Date.now() } as const;
        expect(await findNativeSessionId({ ...query, exclude })).toBeNull();
        expect(await findNativeSessionId({ ...query, exclude: new Set(["a"]) })).toBe("b");
        expect(await findNativeSessionId({ ...query, exclude: new Set(["a", "b"]) })).toBeNull();
    });

    it("ignores Codex conversations no terminal chat wrote", async () => {
        const homeDir = await codexHome(
            { id: "terminal" },
            { id: "exec", source: "exec" },
            { id: "sdk", source: "vscode" },
            { id: "helper", source: { subagent: "review" } },
        );
        expect(
            await findNativeSessionId({
                type: "codex",
                cwd: CWD,
                homeDir,
                startedAt: Date.now(),
                exclude,
            }),
        ).toBe("terminal");
    });

    it("takes the launch lock only when it is free", async () => {
        const homeDir = await codexHome();
        const release = await tryAcquireNativeSessionLaunchLock("codex", homeDir);
        expect(release).not.toBeNull();
        expect(await tryAcquireNativeSessionLaunchLock("codex", homeDir)).toBeNull();
        await release?.();
        const again = await tryAcquireNativeSessionLaunchLock("codex", homeDir);
        expect(again).not.toBeNull();
        await again?.();
    });

    describe("a launch lock that was left behind", () => {
        /** A lock from a minute ago, and how to take it. */
        async function staleLock() {
            const homeDir = await codexHome();
            const key = createHash("sha256").update(homeDir).digest("hex").slice(0, 12);
            const path = join(tmpdir(), `taskflow-native-session-launch-codex-${key}.lock`);
            dirs.push(path);
            const take = () => tryAcquireNativeSessionLaunchLock("codex", homeDir);
            const age = async () => {
                const minuteAgo = new Date(Date.now() - 60_000);
                await utimes(path, minuteAgo, minuteAgo);
            };
            const release = await take();
            await age();
            return { take, release, path };
        }

        it("is never one that somebody still holds", async () => {
            jest.useFakeTimers();
            try {
                const { take, release, path } = await staleLock();
                jest.advanceTimersByTime(15_000);
                while (Date.now() - (await stat(path)).mtimeMs > 30_000) await Promise.resolve();
                expect(await take()).toBeNull();
                await release?.();
            } finally {
                jest.useRealTimers();
            }
        });

        it("goes to one of those who want it", async () => {
            for (let round = 0; round < 20; round++) {
                const { take } = await staleLock();
                const taken = await Promise.all(Array.from({ length: 10 }, take));
                expect(taken.filter(Boolean)).toHaveLength(1);
            }
        });

        it("is not released by the one who lost it", async () => {
            const { take, release } = await staleLock();
            const next = await take();
            expect(next).not.toBeNull();
            await release?.();
            expect(await take()).toBeNull();
            await next?.();
            expect(await take()).not.toBeNull();
        });
    });
});
