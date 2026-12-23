import { useMobileStore } from "@taskflow/mobile-core";
import { useMemo } from "react";

import { buildSidebar, type ProjectSection } from "../lib/sidebar-model";

/** The sidebar's projects and tasks with their sessions, live from the store. */
export function useSidebarSections(showArchivedProjects = false): ProjectSection[] {
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const archivedTasks = useMobileStore((s) => s.archivedTasks);
    const changeStats = useMobileStore((s) => s.changeStats);
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const sessionOutcomes = useMobileStore((s) => s.sessionOutcomes);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const pendingKindBySession = useMobileStore((s) => s.pendingKindBySession);
    const pendingSinceBySession = useMobileStore((s) => s.pendingSinceBySession);

    return useMemo(
        () =>
            buildSidebar({
                projects,
                tasks,
                archivedTasks,
                changeStats,
                sessionStatuses,
                sessionOutcomes,
                pendingCountsBySession,
                pendingKindBySession,
                pendingSinceBySession,
                showArchivedProjects,
            }),
        [
            projects,
            tasks,
            archivedTasks,
            changeStats,
            sessionStatuses,
            sessionOutcomes,
            pendingCountsBySession,
            pendingKindBySession,
            pendingSinceBySession,
            showArchivedProjects,
        ],
    );
}
