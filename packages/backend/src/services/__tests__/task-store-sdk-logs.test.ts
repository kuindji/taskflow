import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, readdir, realpath, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { SessionRef } from "@taskflow/shared";
import { parseSessionHistoryFile, TaskStore } from "../task-store";

describe("TaskStore SDK flat session logs", () => {
    let tempDir: string;
    let store: TaskStore;
    let sessionLogsDir: string;
    let projectPath: string;

    beforeEach(async () => {
        tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-sdk-logs-")));
        sessionLogsDir = join(tempDir, "session-logs");
        projectPath = join(tempDir, "project");
        await mkdir(projectPath, { recursive: true });
        store = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir,
            taskLogsDir: join(tempDir, "task-logs"),
            masterSessionsFile: join(tempDir, "master.json"),
        });
        await store.init();
    });

    afterEach(async () => {
        await rm(tempDir, { recursive: true, force: true });
    });

    function makeSdkRef(id: string, overrides: Partial<SessionRef> = {}): SessionRef {
        return {
            id,
            type: "claude",
            mode: "sdk",
            label: "Claude SDK",
            createdAt: "2026-12-11T10:00:00.000Z",
            instance: "main",
            bootId: "boot-1",
            state: "live",
            nativeSessionId: "native-1",
            cwd: projectPath,
            ...overrides,
        };
    }

    test("parseSessionHistoryFile checks .sdk.jsonl before .jsonl", () => {
        expect(parseSessionHistoryFile("task-1--sess-1.sdk.jsonl")).toEqual({
            ownerId: "task-1",
            sessionId: "sess-1",
            kind: "sdk",
        });
        expect(parseSessionHistoryFile("task-1--sess-1.jsonl")).toEqual({
            ownerId: "task-1",
            sessionId: "sess-1",
            kind: "pty",
        });
        expect(parseSessionHistoryFile("master--sess-2.sdk.jsonl")).toEqual({
            ownerId: "master",
            sessionId: "sess-2",
            kind: "sdk",
        });
        expect(parseSessionHistoryFile("no-separator.sdk.jsonl")).toBeNull();
        expect(parseSessionHistoryFile("task-1--sess-1.txt")).toBeNull();
    });

    test("appends and reads flat .sdk.jsonl lines and tolerates a torn trailing line", async () => {
        const line1 = JSON.stringify({ type: "turn.started", turnId: "t1" });
        const line2 = JSON.stringify({ type: "item.upsert", item: { id: "i1" } });
        await store.appendSdkSessionEvents("task-a", "sess-1", [line1, line2]);

        const files = await readdir(sessionLogsDir);
        expect(files).toEqual(["task-a--sess-1.sdk.jsonl"]);

        // Simulate crash mid-write leaving a torn trailing JSON fragment
        await appendFile(
            join(sessionLogsDir, "task-a--sess-1.sdk.jsonl"),
            '{"type":"item.upsert","item":{"id":"torn',
            "utf-8",
        );

        const lines = await store.readSdkSessionEvents("task-a", "sess-1");
        expect(lines).toEqual([line1, line2]);

        // Simulate reboot (fresh TaskStore) appending a new record after a torn trailing line
        const rebootedStore = new TaskStore({
            projectsFile: join(tempDir, "projects.json"),
            tasksDir: join(tempDir, "tasks"),
            archiveDir: join(tempDir, "archive"),
            sessionLogsDir,
            taskLogsDir: join(tempDir, "task-logs"),
            masterSessionsFile: join(tempDir, "master.json"),
        });
        await rebootedStore.init();
        const line3 = JSON.stringify({ type: "turn.completed", turnId: "t1" });
        await rebootedStore.appendSdkSessionEvents("task-a", "sess-1", [line3]);
        expect(await rebootedStore.readSdkSessionEvents("task-a", "sess-1")).toEqual([
            line1,
            line2,
            line3,
        ]);
    });

    test("moveSessionHistory moves .sdk.jsonl to the new owner", async () => {
        const line = JSON.stringify({ type: "turn.started", turnId: "t1" });
        await store.appendSdkSessionEvents("task-a", "sess-1", [line]);
        await store.moveSessionHistory("task-a", "task-b", "sess-1");

        expect(await store.readSdkSessionEvents("task-a", "sess-1")).toEqual([]);
        expect(await store.readSdkSessionEvents("task-b", "sess-1")).toEqual([line]);
        expect(await readdir(sessionLogsDir)).toEqual(["task-b--sess-1.sdk.jsonl"]);
    });

    test("repairMovedSessions recovers SDK moves at every commit point", async () => {
        const project = await store.addProject({ name: "proj", path: projectPath });
        const taskA = await store.createTask({
            projectId: project.id,
            title: "A",
            description: "",
        });
        const taskB = await store.createTask({
            projectId: project.id,
            title: "B",
            description: "",
        });

        // Commit point 1: log moved to B, but ref still only on A
        const ref1 = makeSdkRef("s1");
        await store.updateTask(taskA.id, { sessions: [ref1] });
        await store.appendSdkSessionEvents(taskB.id, "s1", [JSON.stringify({ seq: 1 })]);
        await store.repairMovedSessions("main");
        expect((await store.getTask(taskA.id))?.sessions.map((s) => s.id)).toEqual(["s1"]);
        expect(await store.readSdkSessionEvents(taskA.id, "s1")).toEqual([
            JSON.stringify({ seq: 1 }),
        ]);
        expect(await store.readSdkSessionEvents(taskB.id, "s1")).toEqual([]);

        // Commit point 2: log moved to B AND ref added to B, before ref removed from A
        const ref2 = makeSdkRef("s2");
        await store.updateTask(taskA.id, (t) => ({ sessions: [...t.sessions, ref2] }));
        await store.updateTask(taskB.id, { sessions: [ref2] });
        await store.appendSdkSessionEvents(taskB.id, "s2", [JSON.stringify({ seq: 2 })]);
        await store.repairMovedSessions("main");
        expect((await store.getTask(taskA.id))?.sessions.map((s) => s.id)).toEqual(["s1"]);
        expect((await store.getTask(taskB.id))?.sessions.map((s) => s.id)).toEqual(["s2"]);
        expect(await store.readSdkSessionEvents(taskB.id, "s2")).toEqual([
            JSON.stringify({ seq: 2 }),
        ]);
    });

    test("deleteSessionHistory, owner-wide delete, and sweepOrphanSessionLogs clean up .sdk.jsonl", async () => {
        const project = await store.addProject({ name: "proj", path: projectPath });
        const taskKeep = await store.createTask({
            projectId: project.id,
            title: "Keep",
            description: "",
        });
        const taskDelete = await store.createTask({
            projectId: project.id,
            title: "Delete",
            description: "",
        });

        await store.updateTask(taskKeep.id, { sessions: [makeSdkRef("s-keep")] });
        await store.appendSdkSessionEvents(taskKeep.id, "s-keep", [JSON.stringify({ ok: true })]);
        await store.appendSdkSessionEvents(taskKeep.id, "s-single-del", [
            JSON.stringify({ ok: true }),
        ]);
        await store.appendSdkSessionEvents(taskDelete.id, "s-owner-del", [
            JSON.stringify({ ok: true }),
        ]);
        await store.appendSdkSessionEvents("ghost-owner", "s-orphan", [
            JSON.stringify({ orphan: true }),
        ]);

        // Single delete
        await store.deleteSessionHistory(taskKeep.id, "s-single-del");
        expect(await store.readSdkSessionEvents(taskKeep.id, "s-single-del")).toEqual([]);

        // Owner-wide delete (via deleteTask -> deleteTaskSessionHistory)
        await store.deleteTask(taskDelete.id);
        expect(await store.readSdkSessionEvents(taskDelete.id, "s-owner-del")).toEqual([]);

        // Orphan sweep removes ghost-owner--s-orphan.sdk.jsonl and preserves referenced s-keep
        const swept = await store.sweepOrphanSessionLogs();
        expect(swept).toBe(1);
        expect(await store.readSdkSessionEvents(taskKeep.id, "s-keep")).toEqual([
            JSON.stringify({ ok: true }),
        ]);
        expect(await readdir(sessionLogsDir)).toEqual([`${taskKeep.id}--s-keep.sdk.jsonl`]);
    });

    test("boot reconciliation preserves mode: sdk on interrupted sessions", async () => {
        const project = await store.addProject({ name: "proj", path: projectPath });
        const task = await store.createTask({
            projectId: project.id,
            title: "SDK task",
            description: "",
        });
        await store.updateTask(task.id, {
            sessions: [makeSdkRef("sdk-1", { bootId: "old-boot", state: "live" })],
        });

        await store.reconcileInterruptedSessions("main", "new-boot");
        const updated = await store.getTask(task.id);
        expect(updated?.sessions).toHaveLength(1);
        expect(updated?.sessions[0].state).toBe("interrupted");
        expect(updated?.sessions[0].mode).toBe("sdk");
    });

    test("compaction preserves earlier retained records even when an oversized single record pushes past 32 MiB", async () => {
        const earlier = JSON.stringify({ seq: 1, text: "earlier-history" });
        const filler = JSON.stringify({ seq: 2, pad: "a".repeat(9 * 1024 * 1024) });
        const oversized = JSON.stringify({ seq: 3, huge: "b".repeat(25 * 1024 * 1024) });

        await store.appendSdkSessionEvents("task-big", "sess-big", [earlier, filler]);
        await store.appendSdkSessionEvents("task-big", "sess-big", [oversized]);

        const retained = await store.readSdkSessionEvents("task-big", "sess-big");
        expect(retained).toContain(earlier);
        expect(retained).toContain(filler);
        expect(retained).not.toContain(oversized);
    });

    test("compaction preserves bounded item metadata checkpoints when initial item.upsert is trimmed", async () => {
        const turnStart = JSON.stringify({
            seq: 1,
            timestamp: "2026-12-11T10:00:00.000Z",
            event: {
                type: "turn.started",
                turnId: "turn-verbose",
                startedAt: "2026-12-11T10:00:00.000Z",
            },
        });
        const cmdUpsert = JSON.stringify({
            seq: 2,
            timestamp: "2026-12-11T10:00:01.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "cmd-1",
                    turnId: "turn-verbose",
                    createdAt: "2026-12-11T10:00:01.000Z",
                    kind: "command_execution",
                    command: "bun test --verbose",
                    cwd: "/repo/app",
                    status: "running",
                    output: "initial output",
                },
            },
        });
        const toolUpsert = JSON.stringify({
            seq: 3,
            timestamp: "2026-12-11T10:00:02.000Z",
            event: {
                type: "item.upsert",
                item: {
                    id: "tool-1",
                    turnId: "turn-verbose",
                    createdAt: "2026-12-11T10:00:02.000Z",
                    kind: "tool_call",
                    toolName: "read_logs",
                    inputSummary: "tail -f app.log",
                    status: "running",
                    output: "",
                },
            },
        });
        await store.appendSdkSessionEvents("task-meta", "sess-meta", [
            turnStart,
            cmdUpsert,
            toolUpsert,
        ]);

        // Emit >32 MiB of streamed output deltas so compaction trims the initial upserts.
        const chunk = "x".repeat(1024 * 1024);
        const batch: string[] = [];
        for (let i = 0; i < 34; i += 1) {
            batch.push(
                JSON.stringify({
                    seq: 10 + i,
                    timestamp: "2026-12-11T10:01:00.000Z",
                    event: {
                        type: "item.delta",
                        turnId: "turn-verbose",
                        itemId: i % 2 === 0 ? "cmd-1" : "tool-1",
                        field: "output",
                        delta: `${i}:${chunk}`,
                    },
                }),
            );
        }
        await store.appendSdkSessionEvents("task-meta", "sess-meta", batch);

        const retained = await store.readSdkSessionEvents("task-meta", "sess-meta");
        const parsed = retained.map(
            (line) =>
                JSON.parse(line) as {
                    event: {
                        type: string;
                        turnId?: string;
                        itemId?: string;
                        item?: Record<string, unknown>;
                    };
                },
        );
        const cmdCpIdx = parsed.findIndex(
            (r) => r.event.type === "item.upsert" && r.event.item?.id === "cmd-1",
        );
        const cmdDeltaIdx = parsed.findIndex(
            (r) => r.event.type === "item.delta" && r.event.itemId === "cmd-1",
        );
        const toolCpIdx = parsed.findIndex(
            (r) => r.event.type === "item.upsert" && r.event.item?.id === "tool-1",
        );
        const toolDeltaIdx = parsed.findIndex(
            (r) => r.event.type === "item.delta" && r.event.itemId === "tool-1",
        );
        expect(cmdCpIdx).toBeGreaterThanOrEqual(0);
        expect(cmdCpIdx).toBeLessThan(cmdDeltaIdx);
        expect(parsed[cmdCpIdx]?.event.item).toMatchObject({
            id: "cmd-1",
            kind: "command_execution",
            command: "bun test --verbose",
            cwd: "/repo/app",
            output: "",
        });
        expect(toolCpIdx).toBeGreaterThanOrEqual(0);
        expect(toolCpIdx).toBeLessThan(toolDeltaIdx);
        expect(parsed[toolCpIdx]?.event.item).toMatchObject({
            id: "tool-1",
            kind: "tool_call",
            toolName: "read_logs",
            inputSummary: "tail -f app.log",
            output: "",
        });
    });
});
