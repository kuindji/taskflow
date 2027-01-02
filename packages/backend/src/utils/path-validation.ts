import type { TaskStore } from "../services/task-store";
import type { Project } from "@taskflow/shared";
import { lstat, readlink, realpath } from "fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "path";
import { config } from "../config";

const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";
const MAX_SYMLINK_HOPS = 16;

function normalizeForComparison(p: string): string {
    return CASE_INSENSITIVE_FS ? p.toLowerCase() : p;
}

function isWithinRoot(candidatePath: string, rootPath: string): boolean {
    return candidatePath === rootPath || candidatePath.startsWith(`${rootPath}${sep}`);
}

function isWithinRootCaseAware(candidatePath: string, rootPath: string): boolean {
    const candidate = normalizeForComparison(candidatePath);
    const root = normalizeForComparison(rootPath);
    return candidate === root || candidate.startsWith(`${root}${sep}`);
}

async function listWorkspaceRoots(taskStore: TaskStore): Promise<string[]> {
    const [projects, tasks] = await Promise.all([taskStore.listProjects(), taskStore.listTasks()]);
    const rawPaths: string[] = [];
    for (const project of projects) {
        rawPaths.push(project.path);
    }
    for (const task of tasks) {
        if (task.worktree.enabled && task.worktree.path) {
            rawPaths.push(task.worktree.path);
        }
    }
    const resolved = await Promise.all(rawPaths.map((p) => realpath(p).catch(() => resolve(p))));
    return Array.from(new Set(resolved));
}

async function resolveWorkspacePath(path: string, depth = 0): Promise<string> {
    if (depth > MAX_SYMLINK_HOPS) {
        throw new Error(`Too many levels of symbolic links: ${path}`);
    }
    let current = resolve(path);
    const tail: string[] = [];

    while (true) {
        try {
            const real = await realpath(current);
            return tail.length > 0 ? resolve(real, ...tail) : real;
        } catch {
            // `realpath` fails for missing paths, dangling symlinks, or non-directory ancestors.
        }

        try {
            const info = await lstat(current);
            if (info.isSymbolicLink()) {
                const target = await readlink(current);
                const parentReal = await resolveWorkspacePath(dirname(current), depth + 1);
                const resolvedTarget = resolve(parentReal, target);
                const next = tail.length > 0 ? resolve(resolvedTarget, ...tail) : resolvedTarget;
                return await resolveWorkspacePath(next, depth + 1);
            }
        } catch {
            // Entry does not exist yet; continue walking up to find the deepest existing ancestor.
        }

        const parent = dirname(current);
        if (parent === current) {
            return tail.length > 0 ? resolve(current, ...tail) : current;
        }
        tail.unshift(basename(current));
        current = parent;
    }
}

// The entry itself, not what it points to: a symlink resolves to its own
// location (parent resolved), so deleting or renaming it touches only the link.
async function resolveWorkspaceEntry(path: string): Promise<string> {
    const absolutePath = resolve(path);
    const parentPath = await resolveWorkspacePath(dirname(absolutePath));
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
    return isWithinRootCaseAware(spelledPath, secretsDir);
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

export async function assertRepoFilePath(repoPath: string, filePath: string): Promise<string> {
    if (filePath.length === 0) {
        throw new Error(`File path is outside repository: ${filePath}`);
    }
    const resolvedRoot = await resolveWorkspacePath(repoPath);
    const rawTarget = resolve(resolvedRoot, filePath);
    if (
        !isWithinRootCaseAware(rawTarget, resolvedRoot) ||
        normalizeForComparison(rawTarget) === normalizeForComparison(resolvedRoot)
    ) {
        throw new Error(`File path is outside repository: ${filePath}`);
    }
    const resolvedEntry = await resolveWorkspaceEntry(rawTarget);
    if (
        !isWithinRootCaseAware(resolvedEntry, resolvedRoot) ||
        normalizeForComparison(resolvedEntry) === normalizeForComparison(resolvedRoot)
    ) {
        throw new Error(`File path is outside repository: ${filePath}`);
    }
    const rel = relative(resolvedRoot, resolvedEntry);
    if (rel.split(sep).some((segment) => normalizeForComparison(segment) === ".git")) {
        throw new Error(`File path is inside .git directory: ${filePath}`);
    }
    if (await isInSecretsDir(resolvedEntry)) {
        throw new Error(`File path is outside repository: ${filePath}`);
    }
    const isLink = await lstat(resolvedEntry).then(
        (info) => info.isSymbolicLink(),
        () => false,
    );
    if (!isLink && (await findSecretsDirBelow(resolvedEntry)) !== null) {
        throw new Error(`File path is outside repository: ${filePath}`);
    }
    return resolvedEntry;
}

export function assertWorktreePath(repoPath: string, worktreePath: string): string {
    const worktreesRoot = resolve(repoPath, ".worktrees");
    const resolvedWorktreePath = resolve(worktreePath);
    if (!isWithinRoot(resolvedWorktreePath, worktreesRoot)) {
        throw new Error(`Worktree path must be inside ${worktreesRoot}`);
    }
    return resolvedWorktreePath;
}
