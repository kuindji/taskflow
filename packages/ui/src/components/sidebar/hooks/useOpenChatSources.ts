import { useMemo } from "react";
import { useSdkSessionStore } from "@taskflow/session-ui/core";
import { MASTER_WORKSPACE_KEY } from "@/hooks/useActiveWorkspace";
import { useLiveBackendIds } from "@/hooks/useLiveBackendIds";
import { useBackendStore } from "@/stores/backend-store";
import { useProjectStore } from "@/stores/project-store";
import { useSessionStore } from "@/stores/session-store";
import { useTaskStore } from "@/stores/task-store";
import type { AttentionSources } from "../attention-rows";

/** What the Attention list and the chat list are built from, live from the stores. */
function useOpenChatSources(): AttentionSources {
    const projects = useProjectStore((s) => s.projects);
    const tasks = useTaskStore((s) => s.tasks);
    const masterLeft = useSessionStore((s) => s.tabsByWorkspace[MASTER_WORKSPACE_KEY]);
    const masterRight = useSessionStore((s) => s.tabsByWorkspace[`${MASTER_WORKSPACE_KEY}:right`]);
    const sessionStatus = useSessionStore((s) => s.sessionStatus);
    const pending = useSessionStore((s) => s.pendingRequestsBySession);
    const outcomes = useSessionStore((s) => s.sdkOutcomes);
    const unsentSince = useSdkSessionStore((s) => s.unsentSinceBySession);
    const machines = useBackendStore((s) => s.machines);
    const primaryId = useBackendStore((s) => s.primaryId);
    const liveIds = useLiveBackendIds();
    return useMemo(
        () => ({
            projects,
            tasks,
            masterTabs: [...(masterLeft ?? []), ...(masterRight ?? [])],
            primaryId,
            liveIds,
            machines,
            sessionStatus,
            pending,
            outcomes,
            unsentSince,
        }),
        [
            projects,
            tasks,
            masterLeft,
            masterRight,
            primaryId,
            liveIds,
            machines,
            sessionStatus,
            pending,
            outcomes,
            unsentSince,
        ],
    );
}

export { useOpenChatSources };
