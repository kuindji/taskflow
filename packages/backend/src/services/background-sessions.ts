import { savedModeLaunch } from "@taskflow/shared";
import type { FlowRunnerDeps } from "./flow-runner";
import type { createSessionLifecycle } from "./session-lifecycle";

interface BackgroundSessionDeps {
    lifecycle: Pick<
        ReturnType<typeof createSessionLifecycle>,
        "createSession" | "closeManagedSession"
    >;
    /** Counts work nobody awaits, so a restart waits for it. */
    track: (work: Promise<void>) => void;
    /** The shell that shell steps and schedules run in. */
    shellPath: string | undefined;
    onExit: (sessionId: string, exitCode: number) => Promise<void>;
}

/** How the flow runner starts and ends the session of a step. */
function flowSessions({
    lifecycle,
    track,
    shellPath,
    onExit,
}: BackgroundSessionDeps): Pick<FlowRunnerDeps, "spawnSession" | "closeSession"> {
    return {
        spawnSession: ({ owner, sessionType, sessionMode, flowId, actionEntryId, ...launch }) =>
            lifecycle.createSession({
                ...launch,
                ...savedModeLaunch(sessionMode, sessionType),
                owner: owner.taskId
                    ? { taskId: owner.taskId }
                    : owner.master
                      ? { master: true }
                      : { projectId: owner.projectId },
                type: sessionType,
                shell: sessionType === "shell" ? shellPath : undefined,
                flow: { flowId, actionEntryId },
                onSessionExited: (sessionId, exitCode) => track(onExit(sessionId, exitCode)),
            }),
        // Not awaited: the runner holds its owner lock, which the exit needs too.
        closeSession: (sessionId, opts) => track(lifecycle.closeManagedSession(sessionId, opts)),
    };
}

export { flowSessions };
