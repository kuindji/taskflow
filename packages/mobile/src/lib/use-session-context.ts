import { useMobileStore } from "@taskflow/mobile-core";
import { useMemo } from "react";

import {
    findSessionContext,
    sessionPlace,
    type SessionContext,
    type SessionPlace,
} from "./session-lookup";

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

/** The project and branch of a session's context, kept up to date; null without a context. */
export function useSessionPlace(context: SessionContext | null): SessionPlace | null {
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const changeStats = useMobileStore((s) => s.changeStats);
    return useMemo(
        () => context && sessionPlace({ projects, tasks, changeStats }, context),
        [projects, tasks, changeStats, context],
    );
}
