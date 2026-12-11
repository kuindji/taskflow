import type { TabScope } from "@taskflow/shared";

export function resolveTabScope(
    req: Request,
    kind: unknown,
    onError: (message: string) => Error,
): TabScope {
    const taskId = req.headers.get("x-taskflow-task-id");
    const projectId = req.headers.get("x-taskflow-project-id");
    if (kind === undefined || kind === null) {
        if (taskId) return { kind: "task", taskId };
        if (projectId) return { kind: "project", projectId };
        return { kind: "master" };
    }
    if (kind === "master") return { kind: "master" };
    if (kind === "task" && taskId) return { kind: "task", taskId };
    if (kind === "project" && projectId) return { kind: "project", projectId };
    throw onError("Missing scope: no task, project or master context");
}
