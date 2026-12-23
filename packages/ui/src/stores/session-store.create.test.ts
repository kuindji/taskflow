import { beforeEach, describe, expect, it } from "bun:test";
import type { SessionRef, Task } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import { BackendDetachedError, closeConnection, openConnection } from "@/lib/connection-registry";
import { startTestServer } from "@/lib/test-ws-server";
import { useProjectStore } from "./project-store";
import { useSessionStore } from "./session-store";

const target: Task = {
    id: "target",
    projectId: "p1",
    title: "Target",
    description: "",
    notes: "",
    worktree: { enabled: true, path: "/repo/.worktrees/target", branch: "task/target", pr: null },
    sessions: [],
    attributes: [],
    createdAt: "2026-10-03T00:00:00.000Z",
    status: "active",
    archivedAt: null,
    pinned: false,
};

const movedIn: SessionRef = {
    id: "moved-in",
    type: "claude",
    label: "Claude",
    createdAt: "2026-10-03T00:00:00.000Z",
    state: "live",
};

beforeEach(() => {
    useSessionStore.setState({ tabsByWorkspace: {}, activeTabByWorkspace: {} });
});

describe("createSession", () => {
    it("lets syncs place the owner's sessions after a targeted create fails", async () => {
        const error = await useSessionStore
            .getState()
            .createSession(
                { taskId: "target", backendId: "detached" },
                "editor",
                "nvim: a.ts",
                undefined,
                undefined,
                undefined,
                { editorId: "nvim", filePath: "/repo/a.ts" },
                undefined,
                "task:target:right",
            )
            .then(
                () => null,
                (reason: unknown) => reason,
            );
        expect(error).toBeInstanceOf(BackendDetachedError);

        useSessionStore.getState().syncWithTasks("local", [{ ...target, sessions: [movedIn] }]);

        expect(
            useSessionStore.getState().tabsByWorkspace["task:target"]?.map((t) => t.sessionId),
        ).toEqual(["moved-in"]);
    });

    it("leaves the archived projects once an agent has taken its project out of them", async () => {
        let hidden = true;
        const project = {
            id: "p1",
            name: "P",
            path: "/repo",
            sessions: [],
            attributes: [],
            createdAt: "2026-10-03T00:00:00.000Z",
            hidden: true,
            backendId: "remote",
        };
        const server = startTestServer("remote", (type, payload) => {
            if (type === MSG.SESSION_CREATE) {
                hidden = (payload as { type: string }).type === "shell";
                return { sessionId: "new" };
            }
            return { projects: [{ ...project, hidden }] };
        });
        await openConnection("remote", server.origin);
        const shown = () => useProjectStore.getState().showArchivedProjects;
        const create = async (type: "shell" | "claude") => {
            useProjectStore.setState({ projects: [project], showArchivedProjects: true });
            await useSessionStore
                .getState()
                .createSession({ projectId: "p1", backendId: "remote" }, type, type);
        };
        try {
            await create("shell");
            expect(shown()).toBe(true);
            await create("claude");
            expect(shown()).toBe(false);
        } finally {
            closeConnection("remote", "detach");
            server.stop();
            useProjectStore.setState({ projects: [], showArchivedProjects: false });
        }
    });
});
