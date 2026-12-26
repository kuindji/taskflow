import { describe, expect, test } from "bun:test";
import type { Project, SessionRef, Task } from "@taskflow/shared";

import { findSessionContext, hasChatSetToNotify, sessionPlace } from "./session-lookup";
import { makeProject, makeSession, makeTask } from "./sidebar-test-fixtures";

const session = (id: string): SessionRef => ({
    id,
    type: "claude",
    label: id,
    createdAt: "x",
    mode: "sdk",
});
const task = (id: string, title: string, sessions: SessionRef[]): Task =>
    ({ id, title, description: "desc", sessions }) as Task;
const project = (id: string, name: string, sessions: SessionRef[]): Project =>
    ({ id, name, sessions }) as Project;

describe("findSessionContext", () => {
    const tasks = [task("t1", "  ", [session("s1")]), task("t2", "Fix", [session("s2")])];
    const projects = [project("p1", "Demo", [session("s3")])];
    const lists = { projects, tasks, masterSessions: [session("s4")] };

    test("finds a task session with its title, falling back to the description", () => {
        expect(findSessionContext(lists, "s1")).toMatchObject({
            workspaceId: "t1",
            workspaceTitle: "desc",
            owner: { taskId: "t1" },
        });
        expect(findSessionContext(lists, "s2")?.workspaceTitle).toBe("Fix");
    });
    test("finds a project session", () => {
        expect(findSessionContext(lists, "s3")).toMatchObject({
            workspaceId: "project:p1",
            workspaceTitle: "Demo",
            owner: { projectId: "p1" },
        });
    });
    test("finds a master session", () => {
        expect(findSessionContext(lists, "s4")).toMatchObject({
            workspaceId: "master",
            workspaceTitle: "Master Workspace",
            owner: { master: true },
        });
    });
    test("finds the others while the machine offers no master", () => {
        const older = { ...lists, masterSessions: null };
        expect(findSessionContext(older, "s4")).toBeNull();
        expect(findSessionContext(older, "s3")?.workspaceId).toBe("project:p1");
    });
    test("returns null for a missing session", () => {
        expect(findSessionContext(lists, "nope")).toBeNull();
    });
});

describe("sessionPlace", () => {
    const claude = (id: string) => makeSession({ id, type: "claude" });
    const worktree = (branch: string | null) => ({ enabled: true, path: null, branch, pr: null });
    const lists = {
        projects: [makeProject({ id: "p1", name: "Demo", sessions: [claude("s1")] })],
        tasks: [
            makeTask({ id: "t1", projectId: "p1", title: "Fix", sessions: [claude("s2")] }),
            makeTask({
                id: "t2",
                projectId: "p1",
                title: "Own",
                sessions: [claude("s3")],
                worktree: worktree("task/own"),
            }),
            makeTask({
                id: "t3",
                projectId: "p1",
                title: "Pending",
                sessions: [claude("s4")],
                worktree: worktree(null),
            }),
        ],
        masterSessions: [claude("s5")],
        changeStats: {
            p1: {
                additions: 0,
                deletions: 0,
                fileCount: 0,
                branch: "main",
                ahead: 0,
                behind: 0,
                hasChanges: false,
                diffDisabled: false,
                commitDisabled: false,
            },
        },
    };
    const place = (sessionId: string, input = lists) => {
        const context = findSessionContext(input, sessionId);
        return context && sessionPlace(input, context);
    };

    test("a project's chat, and a task's without a worktree, are on the project's branch", () => {
        expect(place("s1")).toEqual({ name: "Demo", branch: "main" });
        expect(place("s2")).toEqual({ name: "Demo", branch: "main" });
    });
    test("a task with a worktree is on its own branch, never the project's", () => {
        expect(place("s3")).toEqual({ name: "Demo", branch: "task/own" });
        expect(place("s4")).toEqual({ name: "Demo", branch: null });
    });
    test("the master workspace has only its name", () => {
        expect(place("s5")).toEqual({ name: "Master Workspace", branch: null });
    });
    test("there is no branch until the machine sends one", () => {
        const context = findSessionContext(lists, "s1");
        expect(context && sessionPlace({ ...lists, changeStats: {} }, context)).toEqual({
            name: "Demo",
            branch: null,
        });
    });
});

describe("hasChatSetToNotify", () => {
    const on: SessionRef = { ...session("s1"), notifications: "on" };
    const off: SessionRef = { ...session("s2"), notifications: "off" };

    const none = { projects: [], tasks: [], masterSessions: null };

    test("is true for a chat set to on, in a task, a project or the master workspace", () => {
        expect(hasChatSetToNotify({ ...none, tasks: [task("t1", "Fix", [off, on])] })).toBe(true);
        expect(hasChatSetToNotify({ ...none, projects: [project("p1", "Demo", [on])] })).toBe(true);
        expect(hasChatSetToNotify({ ...none, masterSessions: [off, on] })).toBe(true);
    });
    test("is false for chats that are off or follow the default", () => {
        expect(hasChatSetToNotify(none)).toBe(false);
        const tasks = [task("t1", "Fix", [off, session("s3")])];
        const projects = [project("p1", "Demo", [session("s4")])];
        expect(hasChatSetToNotify({ projects, tasks, masterSessions: [off] })).toBe(false);
    });
});
