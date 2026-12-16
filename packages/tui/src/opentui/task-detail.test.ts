import { afterEach, describe, expect, test } from "bun:test";
import { KeyEvent } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import type { Project, ResolvedAttribute, Task, TaskLogEntry } from "@taskflow/shared";
import { TaskDetail } from "./task-detail";

function key(name: string, sequence = name): KeyEvent {
    return new KeyEvent({
        name,
        sequence,
        raw: sequence,
        eventType: "press",
        source: "raw",
        ctrl: false,
        meta: false,
        shift: false,
        option: false,
        number: false,
    });
}

const project: Project = {
    id: "p1",
    name: "Taskflow",
    path: "/repo",
    sessions: [],
    attributes: [],
    createdAt: "",
};
const task: Task = {
    id: "t1",
    projectId: "p1",
    title: "Workspace operations",
    description: "Build task detail",
    notes: "Keep the terminal clean",
    worktree: { enabled: true, path: "/repo-task", branch: "task", pr: null },
    sessions: [],
    attributes: [{ id: "a2", name: "owner", value: "tui" }],
    createdAt: "",
    status: "active",
    archivedAt: null,
    pinned: true,
};
const attributes: ResolvedAttribute[] = [
    { id: "a1", name: "env", value: "dev", scope: "project" },
    { id: "a2", name: "owner", value: "tui", scope: "task" },
];
const logs: TaskLogEntry[] = [
    {
        id: "l1",
        sessionId: "s1",
        timestamp: "2026-08-25T10:00:00.000Z",
        type: "info",
        message: "Started",
    },
];

describe("TaskDetail", () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        for (const cleanup of cleanups.splice(0)) cleanup();
    });

    test("renders task context, scoped attributes, and activity", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const view = new TaskDetail({
            renderer: test.renderer,
            task,
            project,
            attributes,
            logs,
            onEditTitle: () => undefined,
            onEditDescription: () => undefined,
            onEditNotes: () => undefined,
            onCreateAttribute: () => undefined,
            onUpdateAttribute: () => undefined,
            onDeleteAttribute: () => undefined,
            onTogglePin: () => undefined,
            onArchive: () => undefined,
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        await test.renderOnce();
        const frame = test.captureCharFrame();
        expect(frame).toContain("Workspace operations  [pinned]");
        expect(frame).toContain("Worktree: /repo-task");
        expect(frame).toContain("env = dev  (project)  [read-only]");
        expect(frame).toContain("owner = tui  (task)");
        expect(frame).toContain("info  Started");
    });

    test("routes edit, pin, archive, and close keys but consumes them while pending", async () => {
        const test = await createTestRenderer({ width: 80, height: 24 });
        const calls: string[] = [];
        const view = new TaskDetail({
            renderer: test.renderer,
            task,
            project,
            attributes,
            logs,
            onEditTitle: () => calls.push("title"),
            onEditDescription: () => calls.push("description"),
            onEditNotes: () => calls.push("notes"),
            onCreateAttribute: () => calls.push("create-attribute"),
            onUpdateAttribute: () => calls.push("update-attribute"),
            onDeleteAttribute: () => calls.push("delete-attribute"),
            onTogglePin: () => calls.push("pin"),
            onArchive: () => calls.push("archive"),
            onClose: () => calls.push("close"),
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        view.handleKey(key("e"));
        view.handleKey(key("o"));
        view.handleKey(key("p"));
        view.handleKey(key("a"));
        view.handleKey(key("escape", "\x1b"));
        expect(calls).toEqual(["description", "notes", "pin", "archive", "close"]);
        view.setPending(true);
        view.handleKey(key("a"));
        expect(calls).toHaveLength(5);
    });

    test("keeps inherited attributes read-only and edits task-owned fields", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const calls: unknown[] = [];
        const view = new TaskDetail({
            renderer: test.renderer,
            task,
            project,
            attributes,
            logs,
            onEditTitle: (value) => calls.push(["title", value]),
            onEditDescription: () => undefined,
            onEditNotes: () => undefined,
            onCreateAttribute: (name, value) => calls.push(["create", name, value]),
            onUpdateAttribute: (attribute, value) => calls.push(["update", attribute.id, value]),
            onDeleteAttribute: (attribute) => calls.push(["delete", attribute.id]),
            onTogglePin: () => undefined,
            onArchive: () => undefined,
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );

        view.handleKey(key("u"));
        await test.renderOnce();
        expect(test.captureCharFrame()).toContain("Inherited attributes are read-only.");
        expect(calls).toEqual([]);

        view.handleKey(key("down"));
        view.handleKey(key("u"));
        view.handleKey(key("x"));
        view.handleKey(key("return", "\r"));
        expect(calls).toEqual([["update", "a2", "tuix"]]);
        view.update(task, project, attributes, logs);

        view.handleKey(key("n"));
        for (const letter of "zone") view.handleKey(key(letter));
        view.handleKey(key("return", "\r"));
        for (const letter of "west") view.handleKey(key(letter));
        view.handleKey(key("return", "\r"));
        expect(calls[1]).toEqual(["create", "zone", "west"]);
        view.update(task, project, attributes, logs);

        view.handleKey(key("d"));
        expect(calls[2]).toEqual(["delete", "a2"]);
    });

    test("refuses to edit a value the single-line editor would mangle", async () => {
        const test = await createTestRenderer({ width: 90, height: 50 });
        const calls: unknown[] = [];
        const longValue = "x".repeat(1200);
        const view = new TaskDetail({
            renderer: test.renderer,
            task: { ...task, title: "first\nsecond" },
            project,
            attributes: [
                { id: "a2", name: "notes", value: "first line\nsecond line", scope: "task" },
                { id: "a3", name: "blob", value: longValue, scope: "task" },
            ],
            logs,
            onEditTitle: (value) => calls.push(["title", value]),
            onEditDescription: () => undefined,
            onEditNotes: () => undefined,
            onCreateAttribute: () => undefined,
            onUpdateAttribute: (attribute, value) => calls.push(["update", attribute.id, value]),
            onDeleteAttribute: (attribute) => calls.push(["delete", attribute.id]),
            onTogglePin: () => undefined,
            onArchive: () => undefined,
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );

        view.handleKey(key("u"));
        view.handleKey(key("return", "\r"));
        await test.renderOnce();
        expect(test.captureCharFrame()).toContain("line breaks or is too long");
        view.handleKey(key("down"));
        view.handleKey(key("u"));
        view.handleKey(key("return", "\r"));
        view.handleKey(key("r"));
        view.handleKey(key("return", "\r"));
        expect(calls).toEqual([]);
    });

    test("keeps an open editor and its draft across an unrelated update", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const calls: unknown[] = [];
        const view = new TaskDetail({
            renderer: test.renderer,
            task,
            project,
            attributes,
            logs,
            onEditTitle: (value) => calls.push(["title", value]),
            onEditDescription: () => undefined,
            onEditNotes: () => undefined,
            onCreateAttribute: () => undefined,
            onUpdateAttribute: () => undefined,
            onDeleteAttribute: (attribute) => calls.push(["delete", attribute.id]),
            onTogglePin: () => undefined,
            onArchive: () => undefined,
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        view.handleKey(key("down"));
        view.handleKey(key("r"));
        view.handleKey(key("z"));
        view.update(task, project, attributes, [
            ...logs,
            { ...logs[0], id: "l2", message: "Progress" },
        ]);
        view.handleKey(key("d"));
        view.handleKey(key("return", "\r"));
        expect(calls).toEqual([["title", "Workspace operationszd"]]);
    });

    test("keeps the editor's cursor across an unrelated update", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const calls: unknown[] = [];
        const view = new TaskDetail({
            renderer: test.renderer,
            task,
            project,
            attributes,
            logs,
            onEditTitle: (value) => calls.push(["title", value]),
            onEditDescription: () => undefined,
            onEditNotes: () => undefined,
            onCreateAttribute: () => undefined,
            onUpdateAttribute: () => undefined,
            onDeleteAttribute: () => undefined,
            onTogglePin: () => undefined,
            onArchive: () => undefined,
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        view.handleKey(key("r"));
        view.handleKey(key("left"));
        view.handleKey(key("left"));
        view.handleKey(key("x"));
        view.update(task, project, attributes, [
            ...logs,
            { ...logs[0], id: "l2", message: "Progress" },
        ]);
        view.handleKey(key("y"));
        view.handleKey(key("return", "\r"));
        expect(calls).toEqual([["title", "Workspace operatioxyns"]]);
    });

    test("read-only mode ignores edit, pin and archive keys and omits their hints", async () => {
        const test = await createTestRenderer({ width: 90, height: 24 });
        const calls: string[] = [];
        const view = new TaskDetail({
            renderer: test.renderer,
            task: { ...task, status: "archived", archivedAt: "2026-09-01T10:00:00.000Z" },
            project,
            attributes,
            logs,
            readOnly: true,
            onEditTitle: () => calls.push("title"),
            onEditDescription: () => calls.push("description"),
            onEditNotes: () => calls.push("notes"),
            onCreateAttribute: () => calls.push("create-attribute"),
            onUpdateAttribute: () => calls.push("update-attribute"),
            onDeleteAttribute: () => calls.push("delete-attribute"),
            onTogglePin: () => calls.push("pin"),
            onArchive: () => calls.push("archive"),
            onClose: () => calls.push("close"),
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );

        for (const letter of ["r", "e", "o", "n", "u", "d", "p", "a"]) {
            view.handleKey(key(letter));
            view.handleKey(key("x"));
            view.handleKey(key("return", "\r"));
        }
        view.handleKey(key("down"));
        view.handleKey(key("u"));
        view.handleKey(key("d"));
        expect(calls).toEqual([]);

        expect(view.keyHints).toBe(" ↑↓ Attribute  Esc/q Sessions");
        for (const hidden of ["Title", "Description", "Notes", "Add", "Update", "Delete", "Pin"]) {
            expect(view.keyHints).not.toContain(hidden);
        }
        expect(view.keyHints).not.toContain("Archive");
        await test.renderOnce();
        const frame = test.captureCharFrame();
        expect(frame).toContain("Archived 2026-09-01");
        expect(frame).not.toContain("New title");

        view.handleKey(key("escape", "\x1b"));
        expect(calls).toEqual(["close"]);
    });

    test("scrolls an editor opened under long activity into view", async () => {
        const test = await createTestRenderer({ width: 90, height: 16 });
        const longLogs: TaskLogEntry[] = Array.from({ length: 30 }, (_, index) => ({
            ...logs[0],
            id: `l${String(index)}`,
            message: `step ${String(index)}`,
        }));
        const view = new TaskDetail({
            renderer: test.renderer,
            task,
            project,
            attributes,
            logs: longLogs,
            onEditTitle: () => undefined,
            onEditDescription: () => undefined,
            onEditNotes: () => undefined,
            onCreateAttribute: () => undefined,
            onUpdateAttribute: () => undefined,
            onDeleteAttribute: () => undefined,
            onTogglePin: () => undefined,
            onArchive: () => undefined,
            onClose: () => undefined,
        });
        test.renderer.root.add(view.renderable);
        cleanups.push(
            () => view.destroy(),
            () => test.renderer.destroy(),
        );
        await test.renderOnce();
        view.handleKey(key("r"));
        await test.renderOnce();
        await test.renderOnce();
        expect(test.captureCharFrame()).toContain("New title");

        view.update(task, project, attributes, [
            ...longLogs,
            ...Array.from({ length: 10 }, (_, index) => ({
                ...logs[0],
                id: `m${String(index)}`,
                message: `more ${String(index)}`,
            })),
        ]);
        await test.renderOnce();
        await test.renderOnce();
        expect(test.captureCharFrame()).toContain("New title");
    });

    describe("failed worktree", () => {
        const failedTask: Task = {
            ...task,
            worktree: {
                enabled: true,
                path: null,
                branch: null,
                pr: null,
                setupError: "git worktree add failed",
            },
        };

        async function mount(
            opts: {
                task?: Task;
                readOnly?: boolean;
                failedWorktreeError?: () => string | null;
            },
            calls: string[] = [],
        ) {
            const test = await createTestRenderer({ width: 120, height: 30 });
            const view = new TaskDetail({
                renderer: test.renderer,
                task: opts.task ?? failedTask,
                project,
                attributes,
                logs,
                readOnly: opts.readOnly,
                failedWorktreeError: opts.failedWorktreeError,
                onUseMainCheckout: () => calls.push("main-checkout"),
                onEditTitle: () => undefined,
                onEditDescription: () => undefined,
                onEditNotes: () => undefined,
                onCreateAttribute: () => undefined,
                onUpdateAttribute: () => undefined,
                onDeleteAttribute: () => undefined,
                onTogglePin: () => undefined,
                onArchive: () => undefined,
                onClose: () => undefined,
            });
            test.renderer.root.add(view.renderable);
            cleanups.push(
                () => view.destroy(),
                () => test.renderer.destroy(),
            );
            await test.renderOnce();
            return { test, view, calls };
        }

        test("shows the setup error and offers the main checkout", async () => {
            const { test, view, calls } = await mount({
                failedWorktreeError: () => "git worktree add failed",
            });
            const frame = test.captureCharFrame();
            expect(frame).toContain("Worktree: setup failed: git worktree add failed");
            expect(frame).not.toContain("initializing");
            expect(frame).toContain("Press m to use the project's main checkout");
            expect(view.keyHints).toContain("m Main checkout");

            view.handleKey(key("m"));
            expect(calls).toEqual(["main-checkout"]);
        });

        test("shows a worktree still being set up as initializing, with no recovery", async () => {
            const pendingTask: Task = {
                ...task,
                worktree: { enabled: true, path: null, branch: null, pr: null },
            };
            const { test, view, calls } = await mount({
                task: pendingTask,
                failedWorktreeError: () => null,
            });
            expect(test.captureCharFrame()).toContain("Worktree: initializing");
            expect(view.keyHints).not.toContain("Main checkout");
            view.handleKey(key("m"));
            expect(calls).toEqual([]);
        });

        test("an archived task shows the failure but offers no recovery", async () => {
            const { test, view, calls } = await mount({
                readOnly: true,
                failedWorktreeError: () => "git worktree add failed",
            });
            const frame = test.captureCharFrame();
            expect(frame).toContain("Worktree: setup failed");
            expect(frame).not.toContain("Press m");
            expect(view.keyHints).not.toContain("Main checkout");
            view.handleKey(key("m"));
            expect(calls).toEqual([]);
        });
    });
});
