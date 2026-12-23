import type { Project, SessionRef, Task } from "@taskflow/shared";
import { ownerKey } from "./session-owner";

export interface SessionVisibilityGate {
    instanceId: string;
    bootId: string;
    isPublishedLiveGeneration(
        sessionId: string,
        generation: string | undefined,
        ownerKey: string,
    ): boolean;
    getPriorInterruptedRef(sessionId: string, ownerKey: string): SessionRef | undefined;
}

let activeVisibilityGate: SessionVisibilityGate | null = null;

function registerSessionVisibilityGate(gate: SessionVisibilityGate | null): void {
    activeVisibilityGate = gate;
}

function filterOwnerSessions(
    sessions: SessionRef[],
    instanceId: string,
    key: string,
    gate: SessionVisibilityGate | null = activeVisibilityGate,
): SessionRef[] {
    const result: SessionRef[] = [];
    for (const session of sessions) {
        if (session.instance !== instanceId || session.internal) continue;

        if (
            gate &&
            gate.instanceId === instanceId &&
            session.bootId === gate.bootId &&
            (session.state === "live" || session.state === undefined)
        ) {
            if (session.mode === "sdk") {
                if (gate.isPublishedLiveGeneration(session.id, session.generation, key)) {
                    result.push(session);
                } else {
                    const prior = gate.getPriorInterruptedRef(session.id, key);
                    if (prior) {
                        result.push(prior);
                    }
                }
                continue;
            }
            const prior = gate.getPriorInterruptedRef(session.id, key);
            if (prior) {
                result.push(prior);
                continue;
            }
        }

        result.push(session);
    }
    return result;
}

function filterTaskSessions(
    task: Task,
    instanceId: string,
    gate?: SessionVisibilityGate | null,
): Task {
    return {
        ...task,
        sessions: filterOwnerSessions(
            task.sessions,
            instanceId,
            ownerKey({ taskId: task.id }),
            gate,
        ),
    };
}

function filterProjectSessions(
    project: Project,
    instanceId: string,
    gate?: SessionVisibilityGate | null,
): Project {
    return {
        ...project,
        sessions: filterOwnerSessions(
            project.sessions,
            instanceId,
            ownerKey({ projectId: project.id }),
            gate,
        ),
    };
}

function filterMasterSessions(
    sessions: SessionRef[],
    instanceId: string,
    gate?: SessionVisibilityGate | null,
): SessionRef[] {
    return filterOwnerSessions(sessions, instanceId, ownerKey({ master: true }), gate);
}

export {
    filterOwnerSessions,
    filterTaskSessions,
    filterProjectSessions,
    filterMasterSessions,
    registerSessionVisibilityGate,
};
