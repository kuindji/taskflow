import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MSG } from "@taskflow/shared";
import { closeConnection, openConnection } from "@/lib/connection-registry";
import { isDialogOpen } from "@/lib/global-shortcuts";
import { overlayRects } from "@/lib/overlay-registry";
import { startTestServer, type TestServer } from "@/lib/test-ws-server";
import { useFileStore } from "@/stores/file-store";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore } from "@/stores/session-store";
import { useUIStore } from "@/stores/ui-store";
import { FileExplorer } from "./FileExplorer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const project = {
    backendId: "remote",
    id: "art",
    path: "/art",
    name: "art",
    sessions: [],
    attributes: [],
    createdAt: "2026-12-28T00:00:00.000Z",
};
const files = ["a.svg", "notes.md", "b #1.PNG"];
let root: Root;
let server: TestServer;
const originalUI = useUIStore.getState();
const originalProjects = useProjectStore.getState();
const originalSessions = useSessionStore.getState();
const originalFiles = useFileStore.getState();

beforeEach(async () => {
    server = startTestServer("remote", (type) => {
        if (type === MSG.FILE_LIST_DIR)
            return {
                entries: [
                    { name: "dir.png", path: "/art/dir.png", type: "directory" },
                    ...files.map((name) => ({ name, path: "/art/" + name, type: "file" })),
                ],
                gitignorePatterns: [],
            };
        if (type === MSG.SYSTEM_INFO) return { editors: [] };
        return { status: null };
    });
    await openConnection("remote", server.origin, "test-token");
    useUIStore.setState({
        activeProjectId: project.id,
        masterWorkspaceActive: false,
        focusedPanel: "fileexplorer",
    });
    useProjectStore.setState({ projects: [project] });
    useSessionStore.setState({ tabsByWorkspace: {} });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => root.render(<FileExplorer />));
    await act(async () => {
        for (let i = 0; i < 100 && !useFileStore.getState().tree; i++) await Bun.sleep(5);
    });
});

afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
    closeConnection("remote", "detach");
    server.stop();
    useFileStore.setState(originalFiles, true);
    useSessionStore.setState(originalSessions, true);
    useUIStore.setState(originalUI, true);
    useProjectStore.setState(originalProjects, true);
});

function click(name: string) {
    const row = [...document.querySelectorAll("span")].find((el) => el.textContent === name);
    if (!row) throw new Error("Missing file " + name);
    row.click();
}

const preview = () => document.querySelector<HTMLImageElement>('[role="dialog"] img');

test("clicking an image opens the workspace gallery at that file and skips folders and text", async () => {
    await act(async () => click("b #1.PNG"));
    expect(preview()?.src).toBe(
        server.origin + "/api/file/raw?path=%2Fart%2Fb%20%231.PNG&token=test-token",
    );
    expect(isDialogOpen()).toBe(true);
    expect(overlayRects()).toHaveLength(1);
    expect(document.querySelector("[data-lightbox-title]")?.textContent).toBe("b #1.PNG (2/2)");
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="Previous media"]')?.click(),
    );
    expect(preview()?.alt).toBe("a.svg");
    expect(useSessionStore.getState().tabsByWorkspace).toEqual({});
    await act(async () =>
        document.querySelector<HTMLButtonElement>('[aria-label="Close preview"]')?.click(),
    );
    expect(isDialogOpen()).toBe(false);
});

test("keyboard open previews SVG, and failed loads never offer the authenticated URL", async () => {
    act(() => useFileStore.getState().setFocusedPath("/art/a.svg"));
    await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true }));
    });
    expect(preview()?.alt).toBe("a.svg");
    await act(async () => {
        preview()?.dispatchEvent(new Event("error"));
    });
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(document.querySelector('[role="dialog"] a')).toBeNull();
});

test("non-images still open in the normal workspace tab", async () => {
    await act(async () => {
        click("notes.md");
        for (let i = 0; i < 100 && !useSessionStore.getState().tabsByWorkspace["project:art"]; i++)
            await Bun.sleep(5);
    });
    expect(useSessionStore.getState().tabsByWorkspace["project:art"]?.[0]).toMatchObject({
        type: "markdown",
        filePath: "/art/notes.md",
        mode: "preview",
    });
    expect(preview()).toBeNull();
});

test("a linked folder lists its children under their resolved paths", async () => {
    const tree = useFileStore.getState().tree;
    if (!tree?.children) throw new Error("Missing tree");
    act(() =>
        useFileStore.setState({
            tree: {
                ...tree,
                children: tree.children?.map((node) => ({
                    ...node,
                    path: "/resolved/" + node.name,
                })),
            },
        }),
    );
    await act(async () => click("b #1.PNG"));
    expect(document.querySelector("[data-lightbox-title]")?.textContent).toBe("b #1.PNG (2/2)");
});

test("the SVG context menu can still open the source for editing", async () => {
    const row = [...document.querySelectorAll("span")].find((el) => el.textContent === "a.svg");
    await act(async () => {
        row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const edit = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (el) => el.textContent === "Open in Editor",
    );
    if (!edit) throw new Error("Missing Open in Editor");
    await act(async () => {
        edit.click();
        for (let i = 0; i < 100 && !useSessionStore.getState().tabsByWorkspace["project:art"]; i++)
            await Bun.sleep(5);
    });
    expect(useSessionStore.getState().tabsByWorkspace["project:art"]?.[0]).toMatchObject({
        type: "editor",
        filePath: "/art/a.svg",
    });
    expect(preview()).toBeNull();
});

test("Windows backslash paths show only the filename in the lightbox title", async () => {
    const tree = useFileStore.getState().tree;
    if (!tree?.children) throw new Error("Missing tree");
    act(() =>
        useFileStore.setState({
            tree: {
                ...tree,
                children: tree.children?.map((node) => ({
                    ...node,
                    path: "C:\\art\\" + node.name,
                })),
            },
        }),
    );
    await act(async () => click("b #1.PNG"));
    expect(document.querySelector("[data-lightbox-title]")?.textContent).toBe("b #1.PNG (2/2)");
});
