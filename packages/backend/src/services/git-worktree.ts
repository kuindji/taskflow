import { lstat, mkdir, readFile, realpath, writeFile } from "fs/promises";
import { dirname, join, parse, resolve } from "path";
import type { GitBranchEntry, GitRepoRefsResult, GitWorktreeEntry } from "@taskflow/shared";
import { git } from "./git-helpers";
import { removeWorktreeDirectorySafely } from "./worktree-removal";

async function createWorktree(
    repoPath: string,
    branch: string,
    worktreePath: string,
): Promise<void> {
    await mkdir(dirname(worktreePath), { recursive: true });
    await git(["worktree", "add", "-b", branch, worktreePath], repoPath);
}

async function branchExists(repoPath: string, branch: string): Promise<boolean> {
    const branches = await git(["branch", "--list", branch], repoPath, { readOnly: true });
    return branches.trim() !== "";
}

async function isBranchMerged(repoPath: string, branch: string): Promise<boolean> {
    // If the branch no longer exists, treat as already merged/cleaned up
    if (!(await branchExists(repoPath, branch))) {
        return true;
    }
    const output = await git(["branch", "--merged"], repoPath, { readOnly: true });
    return output.split("\n").some((line) => line.replace(/^[*+]?\s+/, "") === branch);
}

// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 32ecd717): apps/server/src/vcs/worktreeRemoval.ts
async function removeWorktree(
    repoPath: string,
    worktreePath: string,
    deps: {
        git?: typeof git;
        removeDirectory?: typeof removeWorktreeDirectorySafely;
        platform?: NodeJS.Platform;
        lstat?: typeof lstat;
    } = {},
): Promise<void> {
    const target = resolve(worktreePath);
    const run = deps.git ?? git;
    const inspect = deps.lstat ?? lstat;
    const platform = deps.platform ?? process.platform;
    const removeDirectory = deps.removeDirectory ?? removeWorktreeDirectorySafely;
    const normalize = (path: string): string => {
        const absolute = resolve(path);
        return platform === "win32" ? absolute.toLowerCase() : absolute;
    };
    async function canonical(path: string): Promise<string> {
        try {
            return normalize(await realpath(path));
        } catch (error) {
            if (isMissing(error)) return normalize(path);
            throw error;
        }
    }
    const targetCanonical = await canonical(target);
    async function samePath(path: string): Promise<boolean> {
        return normalize(path) === normalize(target) || (await canonical(path)) === targetCanonical;
    }
    const output = await run(["worktree", "list", "--porcelain", "-z"], repoPath, {
        readOnly: true,
    });
    const entries: Array<{ path: string; locked: boolean }> = [];
    for (const record of output.split("\0\0")) {
        const fields = record.split("\0");
        const pathField = fields.find((field) => field.startsWith("worktree "));
        if (!pathField) continue;
        entries.push({
            path: pathField.slice(9),
            locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
        });
    }
    if (entries[0] && (await samePath(entries[0].path))) {
        throw new Error("Refusing to remove the main worktree");
    }
    if (targetCanonical === normalize(parse(targetCanonical).root)) {
        throw new Error(`Refusing to remove a filesystem root: ${target}`);
    }
    const commonDir = resolve(
        repoPath,
        stripTerminator(await run(["rev-parse", "--git-common-dir"], repoPath, { readOnly: true })),
    );
    if (await samePath(commonDir)) {
        throw new Error(`Refusing to remove the common Git directory: ${target}`);
    }
    let entry: (typeof entries)[number] | undefined;
    for (const candidate of entries) {
        if (await samePath(candidate.path)) {
            entry = candidate;
            break;
        }
    }
    const unregistered = () => new Error(`Refusing to remove an unregistered worktree: ${target}`);
    const locked = () => new Error(`Refusing to remove a locked worktree: ${target}`);
    if (entry?.locked) throw locked();
    try {
        await inspect(target);
    } catch (error) {
        if (!isMissing(error)) throw error;
        await run(["worktree", "prune"], repoPath);
        return;
    }
    if (!entry) throw unregistered();

    // The linked .git file must name this repository's worktrees admin directory,
    // and that directory's gitdir must point back to this exact .git file.
    const gitFile = join(target, ".git");
    const gitFileInfo = await inspect(gitFile);
    if (!gitFileInfo.isFile() || gitFileInfo.isSymbolicLink()) throw unregistered();
    const contents = stripTerminator(await readFile(gitFile, "utf8"));
    if (!contents.startsWith("gitdir: ")) throw unregistered();
    const adminDir = resolve(target, contents.slice(8));
    if ((await canonical(dirname(adminDir))) !== (await canonical(join(commonDir, "worktrees"))))
        throw unregistered();
    const backlink = stripTerminator(await readFile(join(adminDir, "gitdir"), "utf8"));
    if ((await canonical(resolve(adminDir, backlink))) !== (await canonical(gitFile)))
        throw unregistered();
    let hasLock = true;
    try {
        await inspect(join(adminDir, "locked"));
    } catch (error) {
        if (!isMissing(error)) throw error;
        hasLock = false;
    }
    if (hasLock) throw locked();
    if (platform !== "win32") {
        try {
            await run(["worktree", "remove", "--force", "--", target], repoPath);
            return;
        } catch {
            // Git can remove .git before failing. Keep a retry verifiable.
            await writeFile(gitFile, `${contents}\n`).catch(() => {});
        }
        try {
            await inspect(target);
        } catch (error) {
            if (!isMissing(error)) throw error;
            await run(["worktree", "prune"], repoPath);
            return;
        }
    }
    await removeDirectory(target);
    await run(["worktree", "prune"], repoPath);
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function stripTerminator(output: string): string {
    return output.replace(/\r?\n$/, "");
}

async function deleteBranch(repoPath: string, branch: string): Promise<void> {
    await git(["branch", "-D", branch], repoPath);
}

function parsePorcelainWorktrees(output: string): GitWorktreeEntry[] {
    const entries: GitWorktreeEntry[] = [];
    for (const record of output.split("\0\0")) {
        if (!record) continue;
        const fields = record.split("\0").filter((field) => field.length > 0);
        const pathField = fields.find((field) => field.startsWith("worktree "));
        if (!pathField) continue;
        const headField = fields.find((field) => field.startsWith("HEAD "));
        const branchField = fields.find((field) => field.startsWith("branch "));
        const rawBranch = branchField ? branchField.slice(7) : null;
        const branch = rawBranch
            ? rawBranch.startsWith("refs/heads/")
                ? rawBranch.slice("refs/heads/".length)
                : rawBranch
            : null;
        entries.push({
            path: pathField.slice(9),
            head: headField ? headField.slice(5) : null,
            branch,
            isMain: entries.length === 0,
            bare: fields.includes("bare"),
            detached: fields.includes("detached"),
            locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
            prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
        });
    }
    return entries;
}

function parseForEachRefBranches(
    output: string,
    worktreeByBranch: ReadonlyMap<string, string>,
): GitBranchEntry[] {
    if (!output.trim()) return [];
    const branches: GitBranchEntry[] = [];
    for (const rawLine of output.split("\n")) {
        const line = rawLine.replace(/\r$/, "");
        if (!line) continue;
        const [rawRef, headMarker, commit, upstream, track] = line.split("\0");
        if (!rawRef) continue;
        const name = rawRef.startsWith("refs/heads/") ? rawRef.slice("refs/heads/".length) : rawRef;
        if (!name) continue;
        const trackStr = track ?? "";
        const aheadMatch = /\bahead (\d+)\b/.exec(trackStr);
        const behindMatch = /\bbehind (\d+)\b/.exec(trackStr);
        branches.push({
            name,
            isCurrent: headMarker === "*",
            commit: commit ?? "",
            upstream: upstream ? upstream : null,
            ahead: aheadMatch ? parseInt(aheadMatch[1], 10) || 0 : 0,
            behind: behindMatch ? parseInt(behindMatch[1], 10) || 0 : 0,
            upstreamGone: /\bgone\b/.test(trackStr),
            worktreePath: worktreeByBranch.get(name) ?? null,
        });
    }
    return branches;
}

async function listRepoRefs(repoPath: string, run: typeof git = git): Promise<GitRepoRefsResult> {
    let repoRoot: string | null = null;
    try {
        const topLevel = stripTerminator(
            await run(["rev-parse", "--show-toplevel"], repoPath, { readOnly: true }),
        );
        if (topLevel) repoRoot = topLevel;
    } catch {
        // Bare repositories fail --show-toplevel; check for a bare git context below.
    }
    if (!repoRoot) {
        try {
            const isBare = stripTerminator(
                await run(["rev-parse", "--is-bare-repository"], repoPath, { readOnly: true }),
            );
            if (isBare !== "true") {
                return { isGitRepo: false, repoRoot: null, worktrees: [], branches: [] };
            }
            repoRoot = stripTerminator(
                await run(["rev-parse", "--absolute-git-dir"], repoPath, { readOnly: true }),
            );
        } catch {
            return { isGitRepo: false, repoRoot: null, worktrees: [], branches: [] };
        }
    }
    if (!repoRoot) {
        return { isGitRepo: false, repoRoot: null, worktrees: [], branches: [] };
    }

    const [worktreeOutput, branchOutput] = await Promise.all([
        run(["worktree", "list", "--porcelain", "-z"], repoRoot, { readOnly: true }),
        run(
            [
                "for-each-ref",
                "--sort=-committerdate",
                "--format=%(refname)%00%(HEAD)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)",
                "refs/heads",
            ],
            repoRoot,
            { readOnly: true },
        ),
    ]);

    const worktrees = parsePorcelainWorktrees(worktreeOutput);
    const worktreeByBranch = new Map<string, string>();
    for (const wt of worktrees) {
        if (wt.branch && !worktreeByBranch.has(wt.branch)) {
            worktreeByBranch.set(wt.branch, wt.path);
        }
    }
    const branches = parseForEachRefBranches(branchOutput, worktreeByBranch);

    return {
        isGitRepo: true,
        repoRoot,
        worktrees,
        branches,
    };
}

export {
    createWorktree,
    branchExists,
    isBranchMerged,
    removeWorktree,
    deleteBranch,
    listRepoRefs,
    parsePorcelainWorktrees,
};
