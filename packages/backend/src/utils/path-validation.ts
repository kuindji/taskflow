import type { TaskStore } from "../services/task-store";
import type { Project } from "@taskflow/shared";
import { lstat, realpath } from "fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "path";
import { config } from "../config";

function isWithinRoot(candidatePath: string, rootPath: string): boolean {
    return candidatePath === rootPath || candidatePath.startsWith(`${rootPath}${sep}`);
}

async function listWorkspaceRoots(taskStore: TaskStore): Promise<string[]> {
    const [projects, tasks] = await Promise.all([taskStore.listProjects(), taskStore.listTasks()]);
    const roots = new Set<string>();

    for (const project of projects) {
        roots.add(await realpath(project.path).catch(() => resolve(project.path)));
    }
    for (const task of tasks) {
        if (task.worktree.enabled && task.worktree.path) {
            const worktreePath = task.worktree.path;
            roots.add(await realpath(worktreePath).catch(() => resolve(worktreePath)));
        }
    }

    return Array.from(roots);
}

async function resolveWorkspacePath(path: string): Promise<string> {
    return realpath(path).catch(async () => {
        const parentPath = await realpath(dirname(path)).catch(() => resolve(dirname(path)));
        return resolve(parentPath, basename(path));
    });
}

// The entry itself, not what it points to: a symlink resolves to its own
// location (parent resolved), so deleting or renaming it touches only the link.
async function resolveWorkspaceEntry(path: string): Promise<string> {
    const absolutePath = resolve(path);
    const parentPath = await realpath(dirname(absolutePath)).catch(() => dirname(absolutePath));
    return resolve(parentPath, basename(absolutePath));
}

/**
 * Whether a resolved path is the folder with the owner's keys or inside it. A
 * project can contain Taskflow's config folder, but no file view shows a key.
 */
async function isInSecretsDir(resolvedPath: string): Promise<boolean> {
    const [secretsDir, spelledPath] = await Promise.all([
        resolveWorkspacePath(config.secretsDir),
        // An entry keeps its name as typed, which a case-insensitive volume may
        // find in another spelling. A symlink is still the link, not its target.
        lstat(resolvedPath).then(
            (info) => (info.isSymbolicLink() ? resolvedPath : realpath(resolvedPath)),
            () => resolvedPath,
        ),
    ]);
    return isWithinRoot(spelledPath, secretsDir);
}

/** Where the folder with the owner's keys is below `path`, or null when `path` doesn't contain it. */
export async function findSecretsDirBelow(path: string): Promise<string | null> {
    const [root, secretsDir] = await Promise.all([
        resolveWorkspacePath(path),
        resolveWorkspacePath(config.secretsDir),
    ]);
    // Not `isWithinRoot`: the root folder `/` ends with a separator of its own.
    const below = relative(root, secretsDir);
    return below === "" || below.split(sep)[0] === ".." || isAbsolute(below) ? null : below;
}

function outsideWorkspaces(path: string): Error {
    return new Error(`Path is outside known workspaces: ${path}`);
}

async function assertKnownWorkspace(
    roots: string[],
    resolvedPath: string,
    path: string,
): Promise<void> {
    if (
        !roots.some((root) => isWithinRoot(resolvedPath, root)) ||
        (await isInSecretsDir(resolvedPath))
    ) {
        throw outsideWorkspaces(path);
    }
}

/** Project owning a path: a task worktree's project first, else the deepest project root. */
export async function findProjectForPath(
    taskStore: TaskStore,
    path: string,
): Promise<Project | null> {
    const resolvedPath = await resolveWorkspacePath(path);
    for (const task of await taskStore.listTasks()) {
        const worktreePath = task.worktree.enabled ? task.worktree.path : null;
        if (!worktreePath) continue;
        const root = await realpath(worktreePath).catch(() => resolve(worktreePath));
        if (isWithinRoot(resolvedPath, root)) return taskStore.getProject(task.projectId);
    }
    let best: Project | null = null;
    let bestLength = -1;
    for (const project of await taskStore.listProjects()) {
        const root = await realpath(project.path).catch(() => resolve(project.path));
        if (isWithinRoot(resolvedPath, root) && root.length > bestLength) {
            best = project;
            bestLength = root.length;
        }
    }
    return best;
}

async function assertMutableResolvedPath(
    taskStore: TaskStore,
    path: string,
    resolvePath: (path: string) => Promise<string>,
): Promise<string> {
    const [roots, resolvedPath] = await Promise.all([
        listWorkspaceRoots(taskStore),
        resolvePath(path),
    ]);
    await assertKnownWorkspace(roots, resolvedPath, path);
    if (roots.includes(resolvedPath)) {
        throw new Error("Cannot modify workspace root");
    }
    return resolvedPath;
}

/** A path whose contents get written; symlinks are followed to their target. */
export async function assertMutableWorkspacePath(
    taskStore: TaskStore,
    path: string,
): Promise<string> {
    return assertMutableResolvedPath(taskStore, path, resolveWorkspacePath);
}

/** An entry that gets deleted or renamed; a symlink is the link, not its target. */
export async function assertMutableWorkspaceEntry(
    taskStore: TaskStore,
    path: string,
): Promise<string> {
    const entry = await assertMutableResolvedPath(taskStore, path, resolveWorkspaceEntry);
    // Moving a folder above the keys would take them out of the folder that is
    // kept out of file views; deleting it would delete them.
    const isLink = await lstat(entry).then(
        (info) => info.isSymbolicLink(),
        () => false,
    );
    if (!isLink && (await findSecretsDirBelow(entry)) !== null) throw outsideWorkspaces(path);
    return entry;
}

export async function assertWorkspacePath(taskStore: TaskStore, path: string): Promise<string> {
    const [roots, resolvedPath] = await Promise.all([
        listWorkspaceRoots(taskStore),
        resolveWorkspacePath(path),
    ]);
    await assertKnownWorkspace(roots, resolvedPath, path);
    return resolvedPath;
}

export async function assertWorkspaceRepo(taskStore: TaskStore, repoPath: string): Promise<string> {
    const [roots, resolvedRepoPath] = await Promise.all([
        listWorkspaceRoots(taskStore),
        realpath(repoPath).catch(() => resolve(repoPath)),
    ]);
    if (!roots.some((root) => isWithinRoot(resolvedRepoPath, root))) {
        throw new Error(`Repository is outside known workspaces: ${repoPath}`);
    }
    return resolvedRepoPath;
}

export function assertRepoFilePath(repoPath: string, filePath: string): void {
    const resolvedFilePath = resolve(repoPath, filePath);
    if (!isWithinRoot(resolvedFilePath, repoPath)) {
        throw new Error(`File path is outside repository: ${filePath}`);
    }
}

export function assertWorktreePath(repoPath: string, worktreePath: string): string {
    const worktreesRoot = resolve(repoPath, ".worktrees");
    const resolvedWorktreePath = resolve(worktreePath);
    if (!isWithinRoot(resolvedWorktreePath, worktreesRoot)) {
        throw new Error(`Worktree path must be inside ${worktreesRoot}`);
    }
    return resolvedWorktreePath;
}
