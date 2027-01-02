import type { BrowserTabService } from "../services/browser-tab-service";
import type { SimTabService } from "../services/sim/sim-tab-service";
import { getFlowRunOwnerId, MSG } from "@taskflow/shared";
import type {
    Project,
    ProjectAddPayload,
    ProjectForkPayload,
    ProjectRemovePayload,
    ProjectReorderPayload,
    ProjectUpdatePayload,
    WsEvent,
} from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { TaskStore } from "../services/task-store";
import type { GitService } from "../services/git-service";
import type { ChangeTracker } from "../services/change-tracker";
import type { FlowStore } from "../services/flow-store";
import type { FlowRunner } from "../services/flow-runner";
import type { WikiIndexService } from "../services/wiki-index";
import type { OwnerRemovalOptions } from "../services/session-lifecycle";
import { mkdir, rm } from "fs/promises";
import { dirname, join, resolve } from "path";
import { filterProjectSessions } from "../services/instance-filter";
import { config } from "../config";
import { expandHomePath } from "../services/platform";
import { mergeProjectAgentAccounts } from "../services/agent-accounts";

function slugify(branch: string): string {
    return branch
        .toLowerCase()
        .replace(/[/ ]/g, "-")
        .replace(/[^a-z0-9\-.]/g, "");
}

function isSafeForkFolderName(name: string): boolean {
    return (
        name.length > 0 &&
        name !== "." &&
        name !== ".." &&
        !name.includes("/") &&
        !name.includes("\\") &&
        !name.includes("\0")
    );
}

export function registerProjectHandlers(
    router: Router,
    store: TaskStore,
    gitService: GitService,
    browserTabService: Pick<BrowserTabService, "closeForOwner">,
    closeSession?: (sessionId: string) => void,
    changeTracker?: ChangeTracker,
    broadcast?: (event: WsEvent) => void,
    withProjectRemoval?: <T>(
        projectId: string,
        work: () => Promise<T>,
        opts?: Pick<OwnerRemovalOptions, "beforeLocks">,
    ) => Promise<T>,
    simTabService?: Pick<SimTabService, "closeForOwner">,
    flowStore?: FlowStore,
    flowRunner?: FlowRunner,
    wikiIndex?: Pick<WikiIndexService, "evict">,
): void {
    async function failActiveFlowsForProject(projectId: string): Promise<void> {
        if (!flowStore || !flowRunner) return;
        const [activeTasks, archivedTasks, activeRuns] = await Promise.all([
            store.listTasks(projectId),
            store.listArchived(),
            flowStore.getAllActiveRuns(),
        ]);
        const ownerIds = new Set<string>([projectId]);
        for (const task of activeTasks) ownerIds.add(task.id);
        for (const task of archivedTasks) {
            if (task.projectId === projectId) ownerIds.add(task.id);
        }
        for (const run of activeRuns) {
            const ownerId = getFlowRunOwnerId(run);
            if (ownerIds.has(ownerId)) {
                await flowRunner.failFlowByIds(ownerId, run.flowId);
            }
        }
    }

    async function runWithProjectRemoval<T>(
        projectId: string,
        work: () => Promise<T>,
        opts?: Pick<OwnerRemovalOptions, "beforeLocks">,
    ): Promise<T> {
        if (withProjectRemoval) return withProjectRemoval(projectId, work, opts);
        await opts?.beforeLocks?.();
        return store.withProjectRemovalLock(projectId, work);
    }
    router.register(MSG.PROJECT_LIST, async () => {
        const projects = await store.listProjects();
        return { projects: projects.map((p) => filterProjectSessions(p, config.instanceId)) };
    });

    router.register(MSG.PROJECT_ADD, async (payload) => {
        const { name, path: rawPath } = payload as ProjectAddPayload;
        const path = expandHomePath(rawPath);
        let resolvedName = name;
        if (!resolvedName) {
            const segments = path.split("/").filter(Boolean).slice(-2).join("/");
            const branch = await gitService.getBranch(path).catch(() => null);
            resolvedName = branch ? `${segments} (${branch})` : segments;
        }
        const project = await store.addProject({ name: resolvedName, path });
        changeTracker?.track(project.id, project.path);
        const filtered = filterProjectSessions(project, config.instanceId);
        broadcast?.({ type: MSG.PROJECT_CREATED, payload: filtered });
        return filtered;
    });

    router.register(MSG.PROJECT_REMOVE, async (payload) => {
        const { id } = payload as ProjectRemovePayload;
        return runWithProjectRemoval(
            id,
            async () => {
                const project = await store.getProject(id);
                const tasks = await store.listTasks(id);
                for (const session of project?.sessions ?? []) {
                    closeSession?.(session.id);
                }
                for (const task of tasks) {
                    for (const session of task.sessions) {
                        closeSession?.(session.id);
                    }
                }
                await store.removeProject(id);
                await browserTabService.closeForOwner({ projectId: id });
                for (const task of tasks)
                    await browserTabService.closeForOwner({ taskId: task.id });
                await simTabService?.closeForOwner({
                    projectId: id,
                    taskIds: tasks.map((task) => task.id),
                });
                changeTracker?.untrack(id);
                for (const task of tasks) changeTracker?.untrack(task.id);
                if (project?.path) wikiIndex?.evict(project.path);
                for (const task of tasks) {
                    if (task.worktree?.path) wikiIndex?.evict(task.worktree.path);
                }
                broadcast?.({ type: MSG.PROJECT_REMOVED, payload: { id } });
                return { success: true };
            },
            { beforeLocks: () => failActiveFlowsForProject(id) },
        );
    });

    router.register(MSG.PROJECT_UPDATE, async (payload) => {
        const {
            id,
            name,
            path,
            hidden,
            defaultInitCommand,
            prompt,
            linkedProjects,
            agentAccounts,
        } = payload as ProjectUpdatePayload;
        const hasDefaultInitCommand = Object.prototype.hasOwnProperty.call(
            payload,
            "defaultInitCommand",
        );
        const hasPrompt = Object.prototype.hasOwnProperty.call(payload, "prompt");
        const hasLinkedProjects = Object.prototype.hasOwnProperty.call(payload, "linkedProjects");
        const hasAgentAccounts = agentAccounts !== undefined;
        if (
            !name &&
            !path &&
            hidden === undefined &&
            !hasDefaultInitCommand &&
            !hasPrompt &&
            !hasLinkedProjects &&
            !hasAgentAccounts
        ) {
            throw new Error("At least one updatable field must be provided");
        }
        const updates: Partial<
            Pick<
                Project,
                | "name"
                | "path"
                | "hidden"
                | "defaultInitCommand"
                | "prompt"
                | "linkedProjects"
                | "agentAccounts"
            >
        > = {};
        if (name) updates.name = name;
        if (path) updates.path = path;
        if (hidden !== undefined) updates.hidden = hidden;
        if (hasDefaultInitCommand) {
            updates.defaultInitCommand =
                typeof defaultInitCommand === "string" ? defaultInitCommand : undefined;
        }
        if (hasPrompt) {
            updates.prompt = typeof prompt === "string" ? prompt : undefined;
        }
        if (hasLinkedProjects) {
            updates.linkedProjects = linkedProjects;
        }
        const previousPath = path ? (await store.getProject(id))?.path : undefined;
        // Merging inside the updater keeps read-merge-write under the store's
        // projects lock, so two overlapping patches (the panel fires one per
        // dropdown) can't clobber each other's override.
        const updated = await store.updateProject(id, (project) =>
            hasAgentAccounts
                ? {
                      ...updates,
                      agentAccounts: mergeProjectAgentAccounts(
                          project.agentAccounts,
                          agentAccounts,
                      ),
                  }
                : updates,
        );
        if (path) {
            if (previousPath && previousPath !== path) {
                wikiIndex?.evict(previousPath);
            }
            changeTracker?.untrack(id);
            changeTracker?.track(id, path);
        }
        if (hidden === true && simTabService) {
            const tasks = await store.listTasks(id);
            await simTabService.closeForOwner({
                projectId: id,
                taskIds: tasks.map((task) => task.id),
            });
        }
        const filtered = filterProjectSessions(updated, config.instanceId);
        broadcast?.({ type: MSG.PROJECT_UPDATED, payload: filtered });
        return filtered;
    });

    router.register(MSG.PROJECT_REORDER, async (payload) => {
        const { orderedIds } = payload as ProjectReorderPayload;
        const projects = await store.reorderProjects(orderedIds);
        broadcast?.({ type: MSG.PROJECT_REORDERED, payload: { orderedIds } });
        return { projects: projects.map((p) => filterProjectSessions(p, config.instanceId)) };
    });

    router.register(MSG.PROJECT_FORK, async (payload) => {
        const { projectId, branch, folderName } = payload as ProjectForkPayload;

        const project = await store.getProject(projectId);
        if (!project) {
            throw new Error("Project not found");
        }

        const derivedFolder = folderName?.trim() || slugify(branch);
        if (!isSafeForkFolderName(derivedFolder)) {
            throw new Error("Invalid folder name");
        }

        const parentDir = resolve(dirname(project.path));
        const targetPath = join(parentDir, derivedFolder);
        if (resolve(dirname(targetPath)) !== parentDir) {
            throw new Error("Invalid folder name");
        }

        const currentBranch = await gitService.getBranch(project.path);
        if (!currentBranch) {
            throw new Error("Could not determine current branch");
        }

        const remoteUrl = await gitService.getRemoteUrl(project.path);

        // Atomically reserve target directory so we never delete a pre-existing folder on failure.
        try {
            await mkdir(targetPath);
        } catch (err) {
            if (err instanceof Error && "code" in err && err.code === "EEXIST") {
                throw new Error(`Folder already exists: ${targetPath}`, { cause: err });
            }
            throw err;
        }

        // Clone and set up — clean up on failure
        try {
            await gitService.clone(project.path, targetPath, currentBranch);
            await gitService.createBranch(targetPath, branch);
            if (remoteUrl) {
                await gitService.setRemoteUrl(targetPath, remoteUrl);
            }
        } catch (err) {
            // Clean up partial clone
            await rm(targetPath, { recursive: true, force: true }).catch(() => {});
            throw err;
        }

        // Derive name same as PROJECT_ADD handler
        const segments = targetPath.split("/").filter(Boolean).slice(-2).join("/");
        const newName = `${segments} (${branch})`;

        const newProject = await store.addProject({ name: newName, path: targetPath });
        changeTracker?.track(newProject.id, newProject.path);
        const filtered = filterProjectSessions(newProject, config.instanceId);
        broadcast?.({ type: MSG.PROJECT_CREATED, payload: filtered });

        return { project: filtered, targetPath, branch };
    });
}
