import { beforeEach, expect, test } from "bun:test";
import type { Project } from "@taskflow/shared";
import type { Scoped } from "@/lib/backend-scope";
import { setPrimary } from "@/lib/connection-registry";
import { getEditor, useMarkdownInputStore } from "@/stores/markdown-input-store";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore, type Tab } from "@/stores/session-store";
import { useTaskCreationStore } from "@/stores/task-creation-store";
import { useUIStore } from "@/stores/ui-store";
import { openUnsavedWork } from "./open-unsaved-work";
import { unsavedId } from "./unsaved-work";

const LOCAL = "local";
const OTHER = "other-machine";

const project = (id: string, backendId: string): Scoped<Project> => ({
    id,
    name: id,
    path: `/repo/${id}`,
    sessions: [],
    attributes: [],
    createdAt: "2026-12-22T00:00:00.000Z",
    backendId,
});

const chat = (id: string): Tab => ({ id, type: "claude", label: id, sessionId: id });
const file = (id: string, type: "editor" | "markdown", filePath: string): Tab => ({
    id,
    type,
    label: id,
    filePath,
    ...(type === "markdown" && { mode: "preview" as const }),
});

beforeEach(() => {
    setPrimary(LOCAL);
    useProjectStore.setState({ projects: [project("p1", LOCAL), project("p2", OTHER)] });
    useUIStore.setState({ activeProjectId: null, masterWorkspaceActive: false });
    useMarkdownInputStore.setState({ editors: {} });
    useSessionStore.setState({
        tabsByWorkspace: {
            "project:p1": [chat("s-1"), file("f-1", "editor", "/repo/a.md")],
            "project:p2": [chat("s-2")],
            "project:p2:right": [file("f-2", "markdown", "/repo/a.md")],
        },
        activeTabByWorkspace: { "project:p1": "s-1", "project:p2": "s-2" },
    });
});

const active = (key: string) => useSessionStore.getState().activeTabByWorkspace[key];

test("opens the file on its own machine, a Markdown file for editing", () => {
    expect(
        openUnsavedWork(unsavedId({ kind: "file", backendId: OTHER, filePath: "/repo/a.md" })),
    ).toBe(true);
    expect(useUIStore.getState().activeProjectId).toBe("p2");
    expect(active("project:p2:right")).toBe("f-2");
    expect(active("project:p1")).toBe("s-1");
    expect(useSessionStore.getState().tabsByWorkspace["project:p2:right"]?.[0]?.mode).toBe("edit");
});

test("opens a file whose tab is gone in a workspace of its machine", async () => {
    expect(
        openUnsavedWork(unsavedId({ kind: "file", backendId: OTHER, filePath: "/repo/gone.ts" })),
    ).toBe(true);
    expect(useUIStore.getState().activeProjectId).toBe("p2");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const tabs = useSessionStore.getState().tabsByWorkspace["project:p2"] ?? [];
    expect(tabs.map((tab) => tab.filePath)).toContain("/repo/gone.ts");
});

test("opens a terminal with its input box, and a chat", () => {
    expect(openUnsavedWork(unsavedId({ kind: "input", sessionId: "s-2" }))).toBe(true);
    expect(useUIStore.getState().activeProjectId).toBe("p2");
    expect(getEditor(useMarkdownInputStore.getState(), "s-2").isOpen).toBe(true);
    expect(openUnsavedWork(unsavedId({ kind: "draft", backendId: LOCAL, sessionId: "s-1" }))).toBe(
        true,
    );
    expect(useUIStore.getState().activeProjectId).toBe("p1");
    expect(openUnsavedWork(unsavedId({ kind: "input", sessionId: "gone" }))).toBe(false);
});

test("the New Task dialog is there once the restart dialog closes", () => {
    useTaskCreationStore.setState({ newTaskOpen: true });
    expect(openUnsavedWork(unsavedId({ kind: "new-task" }))).toBe(true);
    useTaskCreationStore.setState({ newTaskOpen: false });
});
