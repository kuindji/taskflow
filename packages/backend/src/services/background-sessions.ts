import { savedModeLaunch } from "@taskflow/shared";
import type { FlowRunnerDeps } from "./flow-runner";
import { resolveScheduleLaunch } from "./schedule-launch";
import { SYSTEM_PROMPT_ADDON, type SchedulerDeps } from "./scheduler-service";
import type { createSessionLifecycle } from "./session-lifecycle";

interface BackgroundSessionDeps {
    lifecycle: Pick<
        ReturnType<typeof createSessionLifecycle>,
        "createSession" | "createSessionWithMeta" | "closeManagedSession" | "startInternalChat"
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

/** How the scheduler starts and ends its hidden sessions. */
function scheduleSessions({
    lifecycle,
    track,
    shellPath,
    onExit,
    ...launchDeps
}: BackgroundSessionDeps & Parameters<typeof resolveScheduleLaunch>[1]): Pick<
    SchedulerDeps,
    "spawnSession" | "closeSession"
> {
    return {
        spawnSession: async (schedule) => {
            const { prompt, sessionType, sessionMode, agentOptions } = await resolveScheduleLaunch(
                schedule,
                launchDeps,
            );
            const isShell = sessionType === "shell";
            const { sessionId, mode } = await lifecycle.createSessionWithMeta({
                ...savedModeLaunch(sessionMode, sessionType),
                owner: { projectId: schedule.projectId },
                type: sessionType,
                shell: isShell ? shellPath : undefined,
                label: `[Scheduled] ${schedule.name}`,
                prompt,
                systemPrompt: isShell ? undefined : SYSTEM_PROMPT_ADDON,
                agentOptions,
                internal: true,
                onSessionExited: (id, exitCode) => track(onExit(id, exitCode)),
            });
            return {
                sessionId,
                isShell,
                // A terminal has its prompt already.
                ...(mode === "sdk" && {
                    start: () => lifecycle.startInternalChat(sessionId, prompt),
                }),
            };
        },
        closeSession: (sessionId, opts) => track(lifecycle.closeManagedSession(sessionId, opts)),
    };
}

export { flowSessions, scheduleSessions };
