import { useProjectStore } from "@/stores/project-store";
import { selectedArchivedTask, useTaskStore } from "@/stores/task-store";
import { useUIStore } from "@/stores/ui-store";
import { usePrimaryBackend } from "./usePrimaryBackend";

/**
 * The machine the open workspace belongs to. Master workspace belongs to
 * primary. The single place the pane layer reads its target from — everything
 * outside a workspace (sidebar rows, background work) must carry its own.
 */
export function useWorkspaceBackend(): string | null {
    const masterWorkspaceActive = useUIStore((s) => s.masterWorkspaceActive);
    const activeProjectId = useUIStore((s) => s.activeProjectId);
    const archivedSelected = useTaskStore((s) => selectedArchivedTask(s) !== null);
    const activeTaskProjectId = useTaskStore((s) => {
        if (!s.activeTaskId) return null;
        return s.tasks.find((t) => t.id === s.activeTaskId)?.projectId ?? null;
    });
    const targetProjectId = activeTaskProjectId ?? activeProjectId;
    const projectBackendId = useProjectStore((s) =>
        targetProjectId
            ? (s.projects.find((p) => p.id === targetProjectId)?.backendId ?? null)
            : null,
    );
    const primaryId = usePrimaryBackend();

    if (masterWorkspaceActive) return primaryId;
    if (archivedSelected) return null;
    return projectBackendId;
}
