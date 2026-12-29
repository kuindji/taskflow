import { GIT_LOG_MAX_LIMIT, MSG } from "@taskflow/shared";
import type {
    GitStatusPayload,
    GitDiffPayload,
    GitDiffFilePayload,
    GitDiffFileContentPayload,
    GitLogPayload,
    GitCommitFilesPayload,
    GitCommitDiffFilePayload,
    GitRevertFilePayload,
    GitWorktreeCreatePayload,
    GitRepoRefsPayload,
    GitBranchesPayload,
    GitBranchStatesPayload,
    GitBranchDeletePreviewPayload,
    GitBranchDeletePayload,
    GitCommitPayload,
    GitPullPayload,
    GitFetchPayload,
    GitPushPayload,
    GitCreatePrPayload,
    GitCheckPrPayload,
    GitStagePayload,
    GitUnstagePayload,
    GitGenerateCommitMsgPayload,
} from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { GitService } from "../services/git-service";
import type { BranchService } from "../services/branch-service";
import type { TaskStore } from "../services/task-store";
import type { ChangeTracker } from "../services/change-tracker";
import type { BuiltinActionRunner } from "../services/builtin-action-runner";
import { filterTaskSessions } from "../services/instance-filter";
import { config } from "../config";
import {
    assertWorkspaceRepo,
    assertRepoFilePath,
    assertWorktreePath,
    findProjectForPath,
} from "../utils/path-validation";

interface GitHandlerDeps {
    router: Router;
    git: GitService;
    branches: BranchService;
    taskStore: TaskStore;
    broadcast: (message: { type: string; payload: unknown }) => void;
    builtinActionRunner: BuiltinActionRunner;
    changeTracker?: ChangeTracker;
}

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,64}$/i;

function assertCommitHash(hash: string): string {
    if (!COMMIT_HASH_PATTERN.test(hash)) {
        throw new Error("Invalid commit hash");
    }
    return hash;
}

export function registerGitHandlers(deps: GitHandlerDeps): void {
    const { router, git, branches, taskStore, broadcast, builtinActionRunner, changeTracker } =
        deps;

    /**
     * File paths in status, diffs and history are relative to the working
     * tree root, which sits above a project opened from a repository subfolder.
     */
    const resolveRepoRoot = async (path: string) =>
        git.repoRoot(await assertWorkspaceRepo(taskStore, path));

    const tellRefsChanged = (payload: { projectId?: string } = {}) =>
        broadcast({ type: MSG.GIT_REPO_REFS_CHANGED, payload });

    /** Runs what moves branches. A failure can have moved some: a commit whose push failed. */
    const moveBranches = async <T>(repoPath: string, work: () => Promise<T>): Promise<T> => {
        try {
            return await work();
        } finally {
            changeTracker?.invalidate(repoPath);
            tellRefsChanged();
        }
    };

    router.register(MSG.GIT_STATUS, async (payload) => {
        const { path } = payload as GitStatusPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        return { status: await git.status(repoPath) };
    });

    router.register(MSG.GIT_DIFF, async (payload) => {
        const { path } = payload as GitDiffPayload;
        const repoPath = await resolveRepoRoot(path);
        return { diff: await git.diff(repoPath) };
    });

    router.register(MSG.GIT_DIFF_FILE, async (payload) => {
        const { repoPath: rawRepoPath, filePath } = payload as GitDiffFilePayload;
        const repoPath = await resolveRepoRoot(rawRepoPath);
        assertRepoFilePath(repoPath, filePath);
        return await git.diffFile(repoPath, filePath);
    });

    router.register(MSG.GIT_DIFF_FILE_CONTENT, async (payload) => {
        const { repoPath: rawRepoPath, filePath } = payload as GitDiffFileContentPayload;
        const repoPath = await resolveRepoRoot(rawRepoPath);
        assertRepoFilePath(repoPath, filePath);
        return await git.getFileContentsForDiff(repoPath, filePath);
    });

    router.register(MSG.GIT_LOG, async (payload) => {
        const { repoPath: rawRepoPath, limit, skip } = payload as GitLogPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, rawRepoPath);
        const safeLimit = Math.min(Math.max(limit ?? 100, 1), GIT_LOG_MAX_LIMIT);
        const safeSkip = Math.max(skip ?? 0, 0);
        return await git.log(repoPath, safeLimit, safeSkip);
    });

    router.register(MSG.GIT_COMMIT_FILES, async (payload) => {
        const { repoPath: rawRepoPath, hash } = payload as GitCommitFilesPayload;
        const repoPath = await resolveRepoRoot(rawRepoPath);
        return await git.commitFiles(repoPath, assertCommitHash(hash));
    });

    router.register(MSG.GIT_COMMIT_DIFF_FILE, async (payload) => {
        const {
            repoPath: rawRepoPath,
            hash,
            path,
            previousPath,
        } = payload as GitCommitDiffFilePayload;
        const repoPath = await resolveRepoRoot(rawRepoPath);
        assertRepoFilePath(repoPath, path);
        if (previousPath) {
            assertRepoFilePath(repoPath, previousPath);
        }
        return await git.commitDiffFile(repoPath, assertCommitHash(hash), path, previousPath);
    });

    router.register(MSG.GIT_REVERT_FILE, async (payload) => {
        const {
            repoPath: rawRepoPath,
            filePath,
            status,
            previousPath,
        } = payload as GitRevertFilePayload;
        const workspacePath = await assertWorkspaceRepo(taskStore, rawRepoPath);
        const repoPath = await git.repoRoot(workspacePath);
        assertRepoFilePath(repoPath, filePath);
        if (previousPath) {
            assertRepoFilePath(repoPath, previousPath);
        }
        await git.revertFile(repoPath, { path: filePath, status, previousPath });
        changeTracker?.invalidate(workspacePath);
        return { success: true };
    });

    router.register(MSG.GIT_STAGE, async (payload) => {
        const { repoPath: rawRepoPath, filePath } = payload as GitStagePayload;
        const workspacePath = await assertWorkspaceRepo(taskStore, rawRepoPath);
        const repoPath = await git.repoRoot(workspacePath);
        if (filePath) assertRepoFilePath(repoPath, filePath);
        await git.stage(repoPath, filePath);
        changeTracker?.invalidate(workspacePath);
        return { success: true };
    });

    router.register(MSG.GIT_UNSTAGE, async (payload) => {
        const { repoPath: rawRepoPath, filePath } = payload as GitUnstagePayload;
        const workspacePath = await assertWorkspaceRepo(taskStore, rawRepoPath);
        const repoPath = await git.repoRoot(workspacePath);
        if (filePath) assertRepoFilePath(repoPath, filePath);
        await git.unstage(repoPath, filePath);
        changeTracker?.invalidate(workspacePath);
        return { success: true };
    });

    router.register(MSG.GIT_WORKTREE_CREATE, async (payload) => {
        const { repoPath: rawRepoPath, branch, path } = payload as GitWorktreeCreatePayload;
        const repoPath = await assertWorkspaceRepo(taskStore, rawRepoPath);
        const worktreePath = assertWorktreePath(repoPath, path);
        await git.createWorktree(repoPath, branch, worktreePath);
        tellRefsChanged();
        return { success: true };
    });

    router.register(MSG.GIT_REPO_REFS, async (payload) => {
        const { path } = payload as GitRepoRefsPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        return git.listRepoRefs(repoPath);
    });

    router.register(MSG.GIT_BRANCHES, async (payload) => {
        const { projectId, fetch } = payload as GitBranchesPayload;
        return branches.list(projectId, fetch === true);
    });

    router.register(MSG.GIT_BRANCH_STATES, async (payload) => {
        const { projectId } = payload as GitBranchStatesPayload;
        return branches.states(projectId);
    });

    router.register(MSG.GIT_BRANCH_DELETE_PREVIEW, async (payload) => {
        const { projectId, branch } = payload as GitBranchDeletePreviewPayload;
        return branches.deletePreview(projectId, branch);
    });

    router.register(MSG.GIT_BRANCH_DELETE, async (payload) => {
        const request = payload as GitBranchDeletePayload;
        try {
            await branches.deleteBranch(request);
        } finally {
            // Also after a failure: a part may be gone, or the list was out of date.
            tellRefsChanged({ projectId: request.projectId });
        }
        return { success: true };
    });

    router.register(MSG.GIT_PULL, async (payload) => {
        const { path } = payload as GitPullPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        await moveBranches(repoPath, () => git.pull(repoPath));
        return { success: true };
    });

    router.register(MSG.GIT_FETCH, async (payload) => {
        const { path } = payload as GitFetchPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        await moveBranches(repoPath, () => git.fetch(repoPath));
        return { success: true };
    });

    router.register(MSG.GIT_PUSH, async (payload) => {
        const { path } = payload as GitPushPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        await moveBranches(repoPath, () => git.push(repoPath));
        return { success: true };
    });

    router.register(MSG.GIT_COMMIT, async (payload) => {
        const { path, message, push, includeUnstaged } = payload as GitCommitPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        return moveBranches(repoPath, () =>
            git.commit(repoPath, message, push, includeUnstaged ?? true),
        );
    });

    router.register(MSG.GIT_GENERATE_COMMIT_MSG, async (payload) => {
        const { path, includeUnstaged } = payload as GitGenerateCommitMsgPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        const project = await findProjectForPath(taskStore, repoPath);
        const repoRoot = await git.repoRoot(repoPath);
        const message = await git.generateCommitMessage(repoRoot, includeUnstaged ?? true, (diff) =>
            builtinActionRunner.runHeadless(
                "builtin:commit-message",
                { diff },
                { cwd: repoPath, project },
            ),
        );
        return { message };
    });

    router.register(MSG.GIT_CREATE_PR, async (payload) => {
        const { path, title, body, taskId } = payload as GitCreatePrPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        const result = await git.createPr(repoPath, title, body);

        if (taskId) {
            try {
                const updated = await taskStore.updateTask(taskId, (task) => ({
                    worktree: {
                        ...task.worktree,
                        pr: result,
                    },
                }));
                broadcast({
                    type: MSG.TASK_UPDATED,
                    payload: filterTaskSessions(updated, config.instanceId),
                });
            } catch {
                // Don't fail the PR creation if task update fails
            }
        }

        return result;
    });

    router.register(MSG.GIT_CHECK_PR, async (payload) => {
        const { path, branch } = payload as GitCheckPrPayload;
        const repoPath = await assertWorkspaceRepo(taskStore, path);
        return git.checkBranchPr(repoPath, branch);
    });
}
