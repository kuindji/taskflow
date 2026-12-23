import type { ProjectSection, WorkspaceModel } from "./sidebar-model";

export interface WorkspaceSelection {
    expandedId: string | null;
    selectedId: string | null;
    activeTabByWorkspace: Record<string, string>;
    foldedProjects: string[];
}

export const INITIAL_WORKSPACE_SELECTION: WorkspaceSelection = {
    expandedId: null,
    selectedId: null,
    activeTabByWorkspace: {},
    foldedProjects: [],
};

export type SelectionAction =
    | { type: "toggle-expand"; workspaceId: string }
    | { type: "expand"; workspaceId: string }
    | { type: "select"; workspaceId: string }
    | { type: "select-tab"; workspaceId: string; sessionId: string }
    | { type: "toggle-fold"; projectId: string }
    | { type: "unfold"; projectId: string }
    | { type: "sync-layout"; to: "compact" | "split"; sections: readonly ProjectSection[] }
    | { type: "prune"; sections: ProjectSection[]; master: WorkspaceModel | null };

export function reduceSelection(
    state: WorkspaceSelection,
    action: SelectionAction,
): WorkspaceSelection {
    switch (action.type) {
        case "toggle-expand":
            return {
                ...state,
                expandedId: state.expandedId === action.workspaceId ? null : action.workspaceId,
            };
        case "expand":
            if (state.expandedId === action.workspaceId) return state;
            return {
                ...state,
                expandedId: action.workspaceId,
            };
        case "select":
            return {
                ...state,
                selectedId: action.workspaceId,
            };
        case "select-tab":
            if (state.activeTabByWorkspace[action.workspaceId] === action.sessionId) return state;
            return {
                ...state,
                activeTabByWorkspace: {
                    ...state.activeTabByWorkspace,
                    [action.workspaceId]: action.sessionId,
                },
            };
        case "toggle-fold": {
            const exists = state.foldedProjects.includes(action.projectId);
            return {
                ...state,
                foldedProjects: exists
                    ? state.foldedProjects.filter((id) => id !== action.projectId)
                    : [...state.foldedProjects, action.projectId],
            };
        }
        case "unfold": {
            if (!state.foldedProjects.includes(action.projectId)) return state;
            return {
                ...state,
                foldedProjects: state.foldedProjects.filter((id) => id !== action.projectId),
            };
        }
        case "sync-layout": {
            if (action.to === "compact") {
                let nextFolded = state.foldedProjects;
                if (state.selectedId !== null) {
                    for (const section of action.sections) {
                        if (
                            section.tasks.some((task) => task.id === state.selectedId) &&
                            nextFolded.includes(section.projectId)
                        ) {
                            nextFolded = nextFolded.filter((id) => id !== section.projectId);
                        }
                    }
                }
                if (state.expandedId === state.selectedId && nextFolded === state.foldedProjects) {
                    return state;
                }
                return {
                    ...state,
                    expandedId: state.selectedId,
                    foldedProjects: nextFolded,
                };
            }
            let nextSelectedId = state.expandedId;
            if (nextSelectedId !== null) {
                for (const section of action.sections) {
                    if (
                        section.tasks.some((task) => task.id === nextSelectedId) &&
                        state.foldedProjects.includes(section.projectId)
                    ) {
                        nextSelectedId = null;
                        break;
                    }
                }
            }
            if (state.selectedId === nextSelectedId) {
                return state;
            }
            return { ...state, selectedId: nextSelectedId };
        }
        case "prune": {
            const projectIds = new Set<string>();
            const workspaceSessions = new Map<string, Set<string>>();
            if (action.master) {
                workspaceSessions.set(
                    action.master.id,
                    new Set(action.master.pills.map((p) => p.sessionId)),
                );
            }
            for (const section of action.sections) {
                projectIds.add(section.projectId);
                workspaceSessions.set(
                    section.workspace.id,
                    new Set(section.workspace.pills.map((p) => p.sessionId)),
                );
                for (const task of section.tasks) {
                    workspaceSessions.set(task.id, new Set(task.pills.map((p) => p.sessionId)));
                }
            }

            const nextExpandedId =
                state.expandedId && workspaceSessions.has(state.expandedId)
                    ? state.expandedId
                    : null;
            const nextSelectedId =
                state.selectedId && workspaceSessions.has(state.selectedId)
                    ? state.selectedId
                    : null;
            const nextFolded = state.foldedProjects.filter((id) => projectIds.has(id));

            let tabsChanged = false;
            const nextTabs: Record<string, string> = {};
            for (const [workspaceId, sessionId] of Object.entries(state.activeTabByWorkspace)) {
                const sessions = workspaceSessions.get(workspaceId);
                if (sessions && sessions.has(sessionId)) {
                    nextTabs[workspaceId] = sessionId;
                } else {
                    tabsChanged = true;
                }
            }

            if (
                nextExpandedId === state.expandedId &&
                nextSelectedId === state.selectedId &&
                nextFolded.length === state.foldedProjects.length &&
                !tabsChanged
            ) {
                return state;
            }

            return {
                expandedId: nextExpandedId,
                selectedId: nextSelectedId,
                activeTabByWorkspace: tabsChanged ? nextTabs : state.activeTabByWorkspace,
                foldedProjects:
                    nextFolded.length === state.foldedProjects.length
                        ? state.foldedProjects
                        : nextFolded,
            };
        }
    }
}

export function activeTabFor(state: WorkspaceSelection, workspace: WorkspaceModel): string | null {
    const stored = state.activeTabByWorkspace[workspace.id];
    if (stored && workspace.pills.some((pill) => pill.sessionId === stored)) {
        return stored;
    }
    const waiting =
        workspace.pills.find((pill) => pill.status === "input") ??
        workspace.pills.find((pill) => pill.status === "attention");
    if (waiting) return waiting.sessionId;
    return workspace.pills[0]?.sessionId ?? null;
}

/**
 * Default project for New Task based on the currently visible workspace.
 * In compact mode, an expanded task whose project was folded is hidden and not used as a default.
 */
export function defaultProjectIdForSelection(
    sections: readonly ProjectSection[],
    selection: WorkspaceSelection,
    regular: boolean,
): string | undefined {
    const activeId = regular ? selection.selectedId : selection.expandedId;
    if (!activeId) return undefined;
    for (const section of sections) {
        if (section.workspace.id === activeId) return section.projectId;
        if (section.tasks.some((task) => task.id === activeId)) {
            if (!regular && selection.foldedProjects.includes(section.projectId)) {
                return undefined;
            }
            return section.projectId;
        }
    }
    return undefined;
}
