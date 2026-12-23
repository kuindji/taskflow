import { useMobileStore } from "@taskflow/mobile-core";
import { useMemo } from "react";

import { findSessionContext, type SessionContext } from "./session-lookup";

/** The session's ref and workspace, kept up to date; null while no list has it. */
export function useSessionContext(sessionId: string): SessionContext | null {
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const masterSessions = useMobileStore((s) => s.masterSessions);
    return useMemo(
        () => findSessionContext({ projects, tasks, masterSessions }, sessionId),
        [projects, tasks, masterSessions, sessionId],
    );
}
