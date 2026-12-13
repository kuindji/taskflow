import {
    MSG,
    type AgentLaunchOptions,
    type ProjectListResponse,
    type SdkAgentType,
    type SessionCreateResponse,
    type SessionRef,
    type TaskListResponse,
} from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui";
import { useMobileStore } from "../store/mobile-store";

export type MobileSessionOwner = { taskId: string } | { projectId: string };

export interface LaunchSdkSessionParams {
    owner: MobileSessionOwner;
    projectId?: string;
    agentType: SdkAgentType;
    agentOptions?: AgentLaunchOptions;
    /**
     * Session IDs already present on the owner before the first attempt.
     * When `reconcileFirst` is true (e.g. retrying after a dropped connection or lost reply),
     * we refresh the owner's live sessions first and adopt any newly created live SDK session
     * matching `agentType` instead of issuing a duplicate `SESSION_CREATE`.
     */
    knownSessionIds?: ReadonlySet<string>;
    reconcileFirst?: boolean;
}

export interface LaunchSdkSessionResult {
    sessionId: string;
    reconciled: boolean;
}

function findNewlyCreatedSdkSession(
    sessions: readonly SessionRef[],
    agentType: SdkAgentType,
    knownSessionIds?: ReadonlySet<string>,
): SessionRef | undefined {
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
        const session = sessions[i];
        if (
            session.mode === "sdk" &&
            session.type === agentType &&
            session.state !== "interrupted" &&
            (!knownSessionIds || !knownSessionIds.has(session.id))
        ) {
            return session;
        }
    }
    return undefined;
}

export async function launchOrReconcileSdkSession(
    transport: SdkTransport,
    params: LaunchSdkSessionParams,
): Promise<LaunchSdkSessionResult> {
    if (params.reconcileFirst) {
        if ("taskId" in params.owner) {
            const targetTaskId = params.owner.taskId;
            const res = await transport.sendRequest<TaskListResponse>(MSG.TASK_LIST, {
                ...(params.projectId ? { projectId: params.projectId } : {}),
            });
            const latestTask = (res.tasks ?? []).find((candidate) => candidate.id === targetTaskId);
            if (latestTask) {
                useMobileStore.getState().upsertTask(latestTask);
                const existing = findNewlyCreatedSdkSession(
                    latestTask.sessions,
                    params.agentType,
                    params.knownSessionIds,
                );
                if (existing) {
                    return { sessionId: existing.id, reconciled: true };
                }
            }
        } else {
            const targetProjectId = params.owner.projectId;
            const res = await transport.sendRequest<ProjectListResponse>(MSG.PROJECT_LIST, {});
            const latestProject = (res.projects ?? []).find(
                (candidate) => candidate.id === targetProjectId,
            );
            if (latestProject) {
                useMobileStore.getState().applyEvent({
                    type: MSG.PROJECT_UPDATED,
                    payload: latestProject,
                });
                const existing = findNewlyCreatedSdkSession(
                    latestProject.sessions,
                    params.agentType,
                    params.knownSessionIds,
                );
                if (existing) {
                    return { sessionId: existing.id, reconciled: true };
                }
            }
        }
    }

    // Mobile never passes cwd; backend resolves cwd from the active task/project owner.
    const created = await transport.sendRequest<SessionCreateResponse>(MSG.SESSION_CREATE, {
        ...params.owner,
        type: params.agentType,
        mode: "sdk",
        ...(params.agentOptions ? { agentOptions: params.agentOptions } : {}),
    });
    return { sessionId: created.sessionId, reconciled: false };
}
