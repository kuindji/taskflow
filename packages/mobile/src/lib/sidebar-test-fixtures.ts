import type { Project, SessionRef, Task } from "@taskflow/shared";

export function makeProject(overrides: Partial<Project> & { id: string; name: string }): Project {
    return {
        path: `/src/${overrides.id}`,
        sessions: [],
        attributes: [],
        createdAt: "2026-12-16T00:00:00Z",
        ...overrides,
    };
}

export function makeTask(
    overrides: Partial<Task> & { id: string; projectId: string; title: string },
): Task {
    return {
        description: "",
        notes: "",
        worktree: { enabled: false, path: null, branch: null, pr: null },
        sessions: [],
        attributes: [],
        createdAt: "2026-12-16T10:00:00Z",
        status: "active",
        archivedAt: null,
        pinned: false,
        ...overrides,
    };
}

export function makeSession(
    overrides: Partial<SessionRef> & { id: string; type: SessionRef["type"] },
): SessionRef {
    return {
        label: overrides.type,
        createdAt: "2026-12-16T10:00:00Z",
        ...overrides,
    };
}
