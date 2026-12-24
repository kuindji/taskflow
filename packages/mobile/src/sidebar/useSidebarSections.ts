import { useMobileStore } from "@taskflow/mobile-core";
import { useMemo } from "react";

import {
    buildMasterWorkspace,
    buildSidebar,
    type ProjectSection,
    type WorkspaceModel,
} from "../lib/sidebar-model";

/** What a pill shows, live from the store. */
function usePillInput() {
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const sessionOutcomes = useMobileStore((s) => s.sessionOutcomes);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const pendingKindBySession = useMobileStore((s) => s.pendingKindBySession);
    const pendingSinceBySession = useMobileStore((s) => s.pendingSinceBySession);

    return useMemo(
        () => ({
            sessionStatuses,
            sessionOutcomes,
            pendingCountsBySession,
            pendingKindBySession,
            pendingSinceBySession,
        }),
        [
            sessionStatuses,
            sessionOutcomes,
            pendingCountsBySession,
            pendingKindBySession,
            pendingSinceBySession,
        ],
    );
}

/** The sidebar's projects and tasks with their sessions, live from the store. */
export function useSidebarSections(showArchivedProjects = false): ProjectSection[] {
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const changeStats = useMobileStore((s) => s.changeStats);
    const pillInput = usePillInput();

    return useMemo(
        () =>
            buildSidebar({
                projects,
                tasks,
                archivedTasks,
                changeStats,
                ...pillInput,
                showArchivedProjects,
            }),
        [projects, tasks, archivedTasks, changeStats, pillInput, showArchivedProjects],
    );
}

/** The master workspace with its sessions, live from the store; null while they aren't known. */
export function useMasterWorkspace(): WorkspaceModel | null {
    const masterSessions = useMobileStore((s) => s.masterSessions);
    const pillInput = usePillInput();
    return useMemo(
        () => buildMasterWorkspace({ ...pillInput, masterSessions }),
        [masterSessions, pillInput],
    );
}
