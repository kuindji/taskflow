import { describe, expect, test } from "bun:test";
import type { Project, SessionRef, Task } from "@taskflow/shared";

import { findSessionContext } from "./session-lookup";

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
