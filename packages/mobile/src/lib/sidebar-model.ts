import type { MobileSessionOwner, MobileStoreState } from "@taskflow/mobile-core";
import {
    aggregateDisplayStatus,
    displaySessionStatus,
    getFailedWorktreeRecovery,
    getWorktreeState,
    sortTasksByCreatedAtDesc,
    type ChangeStats,
    type DisplaySessionStatus,
    type FailedWorktreeRecovery,
    type Project,
    type SdkPendingAttentionKind,
    type SessionRef,
    type SessionStatus,
    type Task,
} from "@taskflow/shared";

export const PROJECT_WORKSPACE_PREFIX = "project:";
export const MASTER_WORKSPACE_ID = "master";
export const MASTER_WORKSPACE_TITLE = "Master Workspace";

/** A pill's dot: `input` is an SDK session with open requests (see `displaySessionStatus`). */
export type PillStatus = DisplaySessionStatus | "idle";

export interface PillModel {
    sessionId: string;
    type: SessionRef["type"];
    label: string;
    mode: "sdk" | "cli";
    state: "live" | "interrupted" | "resuming";
    status: PillStatus;
    pending: number;
    pendingKind: SdkPendingAttentionKind | null;
}

export interface GitBadgeModel {
    failed: boolean;
    branch: string | null;
    behind: number;
    additions: number;
    deletions: number;
}

type ProjectGitBadgeMode = "hidden" | "behind" | "diff" | "combined";

/** Resolves the 4 desktop ProjectGroup git badge display modes for a project checkout. */
export function projectGitBadgeMode(git: GitBadgeModel | null): ProjectGitBadgeMode {
    if (!git || git.failed) return "hidden";
    const hasBehind = git.behind > 0;
    const hasDiff = git.additions > 0 || git.deletions > 0;
    if (!hasBehind && !hasDiff) return "hidden";
    if (hasBehind && hasDiff) return "combined";
    return hasBehind ? "behind" : "diff";
}

export interface WorkspaceModel {
    id: string;
    kind: "project" | "task" | "master";
    /** Null for the master workspace. */
    projectId: string | null;
    taskId: string | null;
    title: string;
    description: string;
    git: GitBadgeModel | null;
    recovery: FailedWorktreeRecovery | null;
    pills: PillModel[];
    pinnedSeparatorBefore: boolean;
}

/** The task, project or master workspace that a workspace's sessions belong to. */
export function workspaceOwner(workspace: WorkspaceModel): MobileSessionOwner {
    if (workspace.kind === "master") return { master: true };
    return workspace.projectId !== null && workspace.kind === "project"
        ? { projectId: workspace.projectId }
        : { taskId: workspace.taskId ?? workspace.id };
}

export interface ProjectSection {
    projectId: string;
    name: string;
    branch: string | null;
    taskCount: number;
    aggregate: PillStatus;
    workspace: WorkspaceModel;
    tasks: WorkspaceModel[];
}

type SidebarInput = Pick<
    MobileStoreState,
    | "projects"
    | "tasks"
    | "archivedTasks"
    | "changeStats"
    | "sessionStatuses"
    | "pendingCountsBySession"
    | "pendingKindBySession"
> & {
    showArchivedProjects?: boolean;
};

function buildPills(
    sessions: readonly SessionRef[],
    sessionStatuses: Record<string, SessionStatus>,
    pendingCountsBySession: Record<string, number>,
    pendingKindBySession: Record<string, SdkPendingAttentionKind>,
): PillModel[] {
    return sessions.map((session) => {
        const mode: "sdk" | "cli" = session.mode === "sdk" ? "sdk" : "cli";
        const state: "live" | "interrupted" | "resuming" = session.state ?? "live";
        const isLiveSdk = mode === "sdk" && state !== "interrupted";
        const pending = isLiveSdk ? (pendingCountsBySession[session.id] ?? 0) : 0;
        const status: PillStatus =
            state === "interrupted"
                ? "idle"
                : (displaySessionStatus(sessionStatuses[session.id], mode, pending) ?? "idle");
        const pendingKind =
            isLiveSdk && pending > 0 ? (pendingKindBySession[session.id] ?? null) : null;
        return {
            sessionId: session.id,
            type: session.type,
            label: session.label,
            mode,
            state,
            status,
            pending,
            pendingKind,
        };
    });
}

function buildTaskGitBadge(task: Task, stats: ChangeStats | null): GitBadgeModel | null {
    const failed = getWorktreeState(task.worktree) === "failed";
    if (failed) {
        return {
            failed: true,
            branch: task.worktree.branch ?? null,
            behind: 0,
            additions: 0,
            deletions: 0,
        };
    }
    if (!task.worktree.enabled && !stats) {
        return null;
    }
    return {
        failed: false,
        branch: task.worktree.branch ?? stats?.branch ?? null,
        behind: stats?.behind ?? 0,
        additions: stats?.additions ?? 0,
        deletions: stats?.deletions ?? 0,
    };
}

function buildProjectGitBadge(stats: ChangeStats | null): GitBadgeModel | null {
    if (!stats) return null;
    return {
        failed: false,
        branch: stats.branch,
        behind: stats.behind,
        additions: stats.additions,
        deletions: stats.deletions,
    };
}

function aggregateStatus(pills: readonly PillModel[]): PillStatus {
    return (
        aggregateDisplayStatus(
            pills.map((pill) => (pill.status === "idle" ? undefined : pill.status)),
        ) ?? "idle"
    );
}

/** Projects shown in the sidebar and available as New Task targets. */
export function getSelectableProjects(
    projects: readonly Project[],
    tasks: readonly Task[],
): Project[] {
    const projectsWithActiveTasks = new Set<string>();
    for (const task of tasks) {
        if (task.status === "active" && !task.parentId) {
            projectsWithActiveTasks.add(task.projectId);
        }
    }
    return projects.filter(
        (project) =>
            !project.hidden ||
            projectsWithActiveTasks.has(project.id) ||
            project.sessions.length > 0,
    );
}

/** Ids of the archived (hidden) projects omitted from the default sidebar view. */
export function archivedProjectIds(
    projects: readonly Project[],
    tasks: readonly Task[],
): ReadonlySet<string> {
    const archived = new Set(projects.map((project) => project.id));
    for (const { id } of getSelectableProjects(projects, tasks)) archived.delete(id);
    return archived;
}

/** The master workspace's row; null while its sessions aren't known (see `masterSessions`). */
export function buildMasterWorkspace(
    input: Pick<
        MobileStoreState,
        "masterSessions" | "sessionStatuses" | "pendingCountsBySession" | "pendingKindBySession"
    >,
): WorkspaceModel | null {
    if (input.masterSessions === null) return null;
    return {
        id: MASTER_WORKSPACE_ID,
        kind: "master",
        projectId: null,
        taskId: null,
        title: MASTER_WORKSPACE_TITLE,
        description: "",
        git: null,
        recovery: null,
        pills: buildPills(
            input.masterSessions,
            input.sessionStatuses,
            input.pendingCountsBySession,
            input.pendingKindBySession,
        ),
        pinnedSeparatorBefore: false,
    };
}

export function buildSidebar(input: SidebarInput): ProjectSection[] {
    const {
        projects,
        tasks,
        archivedTasks,
        changeStats,
        sessionStatuses,
        pendingCountsBySession,
        pendingKindBySession,
        showArchivedProjects = false,
    } = input;

    const topLevelActiveByProject = new Map<string, Task[]>();
    const failedSubtasksByParent = new Map<string, Task[]>();
    for (const task of tasks) {
        if (task.parentId) {
            if (getWorktreeState(task.worktree) === "failed") {
                const list = failedSubtasksByParent.get(task.parentId);
                if (list) list.push(task);
                else failedSubtasksByParent.set(task.parentId, [task]);
            }
            continue;
        }
        if (task.status !== "active") continue;
        const list = topLevelActiveByProject.get(task.projectId);
        if (list) list.push(task);
        else topLevelActiveByProject.set(task.projectId, [task]);
    }
    for (const task of archivedTasks) {
        if (task.parentId && getWorktreeState(task.worktree) === "failed") {
            const list = failedSubtasksByParent.get(task.parentId);
            if (list) list.push(task);
            else failedSubtasksByParent.set(task.parentId, [task]);
        }
    }

    const visibleProjects = showArchivedProjects
        ? projects
        : getSelectableProjects(projects, tasks);
    const sections: ProjectSection[] = [];
    for (const project of visibleProjects) {
        const rawProjectTasks = topLevelActiveByProject.get(project.id) ?? [];
        const sortedTasks = sortTasksByCreatedAtDesc(rawProjectTasks);
        const projectStats = changeStats[project.id] ?? null;
        const projectPills = buildPills(
            project.sessions,
            sessionStatuses,
            pendingCountsBySession,
            pendingKindBySession,
        );
        const projectGit = buildProjectGitBadge(projectStats);
        const projectWorkspace: WorkspaceModel = {
            id: `${PROJECT_WORKSPACE_PREFIX}${project.id}`,
            kind: "project",
            projectId: project.id,
            taskId: null,
            title: project.name,
            description: "",
            git: projectGit,
            recovery: null,
            pills: projectPills,
            pinnedSeparatorBefore: false,
        };

        const taskWorkspaces: WorkspaceModel[] = sortedTasks.map((task, index) => {
            const prev = index > 0 ? sortedTasks[index - 1] : null;
            const trimmedTitle = task.title.trim();
            const trimmedDescription = task.description.trim();
            const title = trimmedTitle || trimmedDescription || "Untitled";
            const description = trimmedTitle ? trimmedDescription : "";
            const stats = changeStats[task.id] ?? null;
            const failedSubtasks = failedSubtasksByParent.get(task.id) ?? [];
            return {
                id: task.id,
                kind: "task",
                projectId: task.projectId,
                taskId: task.id,
                title,
                description,
                git: buildTaskGitBadge(task, stats),
                recovery: getFailedWorktreeRecovery(task, [task], failedSubtasks),
                pills: buildPills(
                    task.sessions,
                    sessionStatuses,
                    pendingCountsBySession,
                    pendingKindBySession,
                ),
                pinnedSeparatorBefore: prev?.pinned === true && !task.pinned,
            };
        });

        const allPills = [...projectPills, ...taskWorkspaces.flatMap((t) => t.pills)];
        sections.push({
            projectId: project.id,
            name: project.name,
            branch: projectStats?.branch ?? null,
            taskCount: taskWorkspaces.length,
            aggregate: aggregateStatus(allPills),
            workspace: projectWorkspace,
            tasks: taskWorkspaces,
        });
    }

    return sections;
}

/** A workspace (master, project or top-level task) in the sidebar, with its project's name. */
export function findWorkspace(
    sections: readonly ProjectSection[],
    master: WorkspaceModel | null,
    workspaceId: string | null,
): { workspace: WorkspaceModel; projectName: string } | null {
    if (!workspaceId) return null;
    if (master?.id === workspaceId) return { workspace: master, projectName: "" };
    for (const section of sections) {
        if (section.workspace.id === workspaceId) {
            return { workspace: section.workspace, projectName: section.name };
        }
        for (const task of section.tasks) {
            if (task.id === workspaceId) {
                return { workspace: task, projectName: section.name };
            }
        }
    }
    return null;
}

/** The id of the sidebar workspace that shows this session as a pill, if any. */
export function workspaceOfSession(
    sections: readonly ProjectSection[],
    master: WorkspaceModel | null,
    sessionId: string,
): string | null {
    const workspaces = sections.flatMap((section) => [section.workspace, ...section.tasks]);
    if (master) workspaces.push(master);
    const shows = (workspace: WorkspaceModel) =>
        workspace.pills.some((pill) => pill.sessionId === sessionId);
    return workspaces.find(shows)?.id ?? null;
}

export function buildArchivedList(
    archivedTasks: readonly Task[],
    projects: readonly Project[],
): { projectName: string; task: Task }[] {
    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const topLevel = sortTasksByCreatedAtDesc(archivedTasks.filter((task) => !task.parentId));
    return topLevel.map((task) => ({
        projectName: projectNameById.get(task.projectId) ?? "Unknown project",
        task,
    }));
}

export function sessionRowLabel(pill: PillModel): { text: string; tone: "warning" | "muted" } {
    if (pill.mode === "cli") return { text: "terminal", tone: "muted" };
    if (pill.state === "interrupted") return { text: "interrupted", tone: "muted" };
    if (pill.status === "working") return { text: "working", tone: "muted" };
    if (pill.status === "initializing") return { text: "starting", tone: "muted" };
    if (pill.status === "input" || pill.status === "attention") {
        if (pill.pendingKind === "approval") return { text: "needs approval", tone: "warning" };
        if (pill.pendingKind === "question") return { text: "has a question", tone: "warning" };
        if (pill.pendingKind === "plan") return { text: "plan ready", tone: "warning" };
        if (pill.status === "input") return { text: "needs input", tone: "warning" };
        return { text: "your turn", tone: "muted" };
    }
    return { text: "idle", tone: "muted" };
}

/** A CLI session's live activity for its card (the sidebar tags every CLI row "terminal"). */
export function cliActivityLabel(pill: PillModel): { text: string; tone: "warning" | "muted" } {
    return sessionRowLabel({ ...pill, mode: "sdk" });
}

/** The CLI session card's text: this app can only show where the session runs and its state. */
export function cliCardText(
    pill: PillModel,
    machineLabel: string,
    workspaceTitle: string,
): { heading: string; body: string; status: { text: string; tone: "warning" | "muted" } | null } {
    if (pill.state === "interrupted") {
        return {
            heading: "Stopped",
            body: `${pill.type}'s terminal closed when Taskflow on ${machineLabel} restarted. Open ${workspaceTitle} on the Mac to resume it.`,
            status: null,
        };
    }
    if (pill.state === "resuming") {
        return {
            heading: `Resuming on ${machineLabel}`,
            body: `${pill.type} is starting again in a terminal tab on ${machineLabel}.`,
            status: null,
        };
    }
    return {
        heading: `Running in a terminal on ${machineLabel}`,
        body: `${pill.type} runs in a terminal tab on ${machineLabel}, so this app can only show its status. Open ${workspaceTitle} on the Mac to type into it.`,
        status: cliActivityLabel(pill),
    };
}

/** Accessible summary for a sidebar task card or project workspace, including pill statuses. */
export function workspaceAccessibilityLabel(workspace: WorkspaceModel, extra?: string): string {
    const parts: string[] = [workspace.title];
    if (extra) parts.push(extra);
    if (workspace.git?.failed) parts.push("worktree setup failed");
    for (const pill of workspace.pills) {
        parts.push(`${pill.type}, ${sessionRowLabel(pill).text}`);
    }
    return parts.join(", ");
}

function aggregateStatusLabel(status: PillStatus): string {
    if (status === "input") return "needs input";
    if (status === "attention") return "needs attention";
    if (status === "working") return "working";
    if (status === "initializing") return "starting";
    return "idle";
}

/** Accessible summary for a project row, announcing the aggregate dot status when folded. */
export function projectAccessibilityLabel(section: ProjectSection, folded: boolean): string {
    const countLabel = `${section.taskCount} ${section.taskCount === 1 ? "task" : "tasks"}`;
    const hasAnyPills =
        section.workspace.pills.length > 0 || section.tasks.some((t) => t.pills.length > 0);
    const extra =
        folded && hasAnyPills
            ? `${countLabel}, ${aggregateStatusLabel(section.aggregate)}`
            : countLabel;
    return workspaceAccessibilityLabel(section.workspace, extra);
}

/** Accessible label for an iPad workspace tab, including attention status and pending count. */
export function tabAccessibilityLabel(pill: PillModel): string {
    const parts = [`${pill.type} ${pill.label}`, sessionRowLabel(pill).text];
    if (pill.pending > 0) parts.push(`${pill.pending} pending`);
    return parts.join(", ");
}
