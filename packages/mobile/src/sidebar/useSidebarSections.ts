import { useMobileStore } from "@taskflow/mobile-core";
import { parseSdkSessionKey, useSdkSessionStore } from "@taskflow/session-ui/core";
import { useMemo } from "react";

import { useConnection } from "../connection/useConnection";
import {
    buildMasterWorkspace,
    buildSidebar,
    type ProjectSection,
    type WorkspaceModel,
} from "../lib/sidebar-model";

/** When the owner last typed in each listed unsent answer, by session id. */
function useUnsentSince(): Record<string, string> {
    const { backendId } = useConnection();
    const byKey = useSdkSessionStore((s) => s.unsentSinceBySession);
    return useMemo(() => {
        const bySession: Record<string, string> = {};
        for (const [key, since] of Object.entries(byKey)) {
            const chat = parseSdkSessionKey(key);
            if (chat.backendId === backendId) bySession[chat.sessionId] = since;
        }
        return bySession;
    }, [byKey, backendId]);
}

/** What a pill shows, live from the store. */
function usePillInput() {
    const sessionStatuses = useMobileStore((s) => s.sessionStatuses);
    const sessionOutcomes = useMobileStore((s) => s.sessionOutcomes);
    const pendingCountsBySession = useMobileStore((s) => s.pendingCountsBySession);
    const pendingKindBySession = useMobileStore((s) => s.pendingKindBySession);
    const pendingSinceBySession = useMobileStore((s) => s.pendingSinceBySession);
    const pendingApprovalBySession = useMobileStore((s) => s.pendingApprovalBySession);
    const unsentSince = useUnsentSince();

    return useMemo(
        () => ({
            sessionStatuses,
            sessionOutcomes,
            pendingCountsBySession,
            pendingKindBySession,
            pendingSinceBySession,
            pendingApprovalBySession,
            unsentSince,
        }),
        [
            sessionStatuses,
            sessionOutcomes,
            pendingCountsBySession,
            pendingKindBySession,
            pendingSinceBySession,
            pendingApprovalBySession,
            unsentSince,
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
