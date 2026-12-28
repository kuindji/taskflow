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

    test("media resolves against a session cwd, then the task worktree or project", () => {
        const project = makeProject({ id: "p", name: "Repo" });
        const task = makeTask({
            id: "t",
            projectId: project.id,
            title: "Fix",
            sessions: [session("s")],
        });
        const context = () =>
            findSessionContext({ projects: [project], tasks: [task], masterSessions: [] }, "s");
        expect(context()?.cwd).toBe(project.path);
        task.worktree = { ...task.worktree, enabled: true, path: "/worktree" };
        expect(context()?.cwd).toBe("/worktree");
        task.sessions[0].cwd = "/override";
        expect(context()?.cwd).toBe("/override");
    });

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
    const lists = {
        projects: [makeProject({ id: "p1", name: "Demo", sessions: [claude("s1")] })],
        tasks: [
            makeTask({ id: "t1", projectId: "p1", title: "Fix", sessions: [claude("s2")] }),
            makeTask({ id: "t2", projectId: "gone", title: "Lone", sessions: [claude("s3")] }),
        ],
        masterSessions: [claude("s4")],
    };
    const place = (sessionId: string) => {
        const context = findSessionContext(lists, sessionId);
        return context && sessionPlace(lists.projects, context);
    };

    test("a task's chat has its project and the task", () => {
        expect(place("s2")).toEqual({ name: "Demo", task: "Fix" });
    });
    test("a project's chat has only the project", () => {
        expect(place("s1")).toEqual({ name: "Demo", task: null });
    });
    test("the master workspace, and a task whose project isn't listed, have only their name", () => {
        expect(place("s4")).toEqual({ name: "Master Workspace", task: null });
        expect(place("s3")).toEqual({ name: "Lone", task: null });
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
