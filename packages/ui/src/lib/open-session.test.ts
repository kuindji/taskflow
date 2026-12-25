import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Project, Task } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { setPrimary } from "@/lib/connection-registry";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore, type Tab } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { openSession, sessionOwner } from "./open-session";

const LOCAL = "local";
const OTHER = "other-machine";
const at = "2026-12-22T00:00:00.000Z";

const project = (id: string, backendId = LOCAL): Scoped<Project> => ({
    id,
    name: id,
    path: `/repo/${id}`,
    sessions: [],
    attributes: [],
    createdAt: at,
    backendId,
});

const task = (id: string, projectId: string): Scoped<Task> => ({
    id,
    projectId,
    title: id,
    description: "",
    status: "active",
    worktree: { enabled: false, path: null, branch: null, pr: null },
    sessions: [],
    attributes: [],
    createdAt: at,
    notes: "",
    archivedAt: null,
    pinned: false,
    backendId: LOCAL,
});

const tab = (id: string): Tab => ({ id, type: "claude", label: id, sessionId: id });

beforeEach(() => {
    setPrimary(LOCAL);
    useProjectStore.setState({ projects: [project("p1"), project("p2", OTHER)] });
    useTaskStore.setState({ tasks: [task("t1", "p1")], activeTaskId: null });
    useUIStore.setState({
        activeProjectId: null,
        masterWorkspaceActive: false,
        focusedPanel: "sidebar",
        splitByWorkspace: {},
    });
    useSessionStore.setState({
        tabsByWorkspace: {
            master: [tab("m-1"), tab("m-2")],
            "project:p1": [tab("p-1"), tab("p-2")],
            "task:t1": [tab("t-1"), tab("t-2")],
            "task:t1:right": [tab("t-3"), tab("t-4")],
        },
        activeTabByWorkspace: {
            master: "m-1",
            "project:p1": "p-1",
            "task:t1": "t-1",
            "task:t1:right": "t-3",
        },
    });
});

afterEach(() => {
    useProjectStore.setState({ projects: [] });
    useTaskStore.setState({ tasks: [], activeTaskId: null });
    useUIStore.setState({ activeProjectId: null, masterWorkspaceActive: false });
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {}, closingTabs: {} });
});

const activeTab = (key: string) => useSessionStore.getState().activeTabByWorkspace[key];

test("opens a Master chat", () => {
    useTaskStore.setState({ activeTaskId: "t1" });
    useUIStore.setState({ activeProjectId: "p1" });
    expect(openSession(LOCAL, { master: true }, "m-2")).toBe(true);
    expect(useUIStore.getState().masterWorkspaceActive).toBe(true);
    expect(useUIStore.getState().activeProjectId).toBeNull();
    expect(useUIStore.getState().focusedPanel).toBe("workspace");
    expect(useTaskStore.getState().activeTaskId).toBeNull();
    expect(activeTab("master")).toBe("m-2");
});

test("opens a project chat", () => {
    useTaskStore.setState({ activeTaskId: "t1" });
    useUIStore.setState({ masterWorkspaceActive: true });
    expect(openSession(LOCAL, { projectId: "p1" }, "p-2")).toBe(true);
    expect(useUIStore.getState().activeProjectId).toBe("p1");
    expect(useUIStore.getState().masterWorkspaceActive).toBe(false);
    expect(useTaskStore.getState().activeTaskId).toBeNull();
    expect(activeTab("project:p1")).toBe("p-2");
});

test("opens a task chat, whose owner names no project", () => {
    expect(openSession(LOCAL, { taskId: "t1" }, "t-2")).toBe(true);
    expect(useUIStore.getState().activeProjectId).toBe("p1");
    expect(useTaskStore.getState().activeTaskId).toBe("t1");
    expect(activeTab("task:t1")).toBe("t-2");
});

test("opens a chat in the pane that holds it", () => {
    useUIStore.setState({
        splitByWorkspace: { "task:t1": { open: true, ratio: 0.5, activePane: "left" } },
    });
    expect(openSession(LOCAL, { taskId: "t1" }, "t-4")).toBe(true);
    expect(activeTab("task:t1")).toBe("t-1");
    expect(activeTab("task:t1:right")).toBe("t-4");
    expect(useUIStore.getState().splitByWorkspace["task:t1"]?.activePane).toBe("right");
    openSession(LOCAL, { taskId: "t1" }, "t-2");
    expect(useUIStore.getState().splitByWorkspace["task:t1"]?.activePane).toBe("left");
});

test("doesn't open what this machine's records don't hold", () => {
    expect(openSession(LOCAL, { projectId: "p2" }, "x")).toBe(false);
    expect(openSession(LOCAL, { taskId: "gone" }, "x")).toBe(false);
    setPrimary(OTHER);
    expect(openSession(LOCAL, { master: true }, "m-2")).toBe(false);
    expect(useUIStore.getState().activeProjectId).toBeNull();
    expect(useUIStore.getState().masterWorkspaceActive).toBe(false);
    expect(activeTab("master")).toBe("m-1");
});

test("finds the owner of an open chat", () => {
    expect(sessionOwner(LOCAL, "t-2")).toEqual({ taskId: "t1" });
    expect(sessionOwner(LOCAL, "t-4")).toEqual({ taskId: "t1" });
    expect(sessionOwner(LOCAL, "p-1")).toEqual({ projectId: "p1" });
    expect(sessionOwner(LOCAL, "m-2")).toEqual({ master: true });
});

test("finds no owner of a chat that isn't open on that machine", () => {
    expect(sessionOwner(LOCAL, "gone")).toBeNull();
    expect(sessionOwner(OTHER, "t-2")).toBeNull();
    expect(sessionOwner(OTHER, "m-2")).toBeNull();
    useSessionStore.setState({ closingTabs: { "t-2": true } });
    expect(sessionOwner(LOCAL, "t-2")).toBeNull();
});
