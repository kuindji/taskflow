import { readFile } from "fs/promises";
import { join, resolve } from "path";
import type { GitBranch, GitBranchState, GitWorktreeEntry } from "@taskflow/shared";
import { realFolder } from "../utils/real-folder";
import { git, GitQueryLimitError } from "./git-helpers";
import { listWorktrees } from "./git-worktree";

const LOCAL = "refs/heads/";
const ORIGIN = "refs/remotes/origin/";
/** Branches that are compared at the same time. */
const MAX_COMPARED = 4;

interface RepoBranch extends Omit<GitBranch, "hold"> {
    worktreePath: string | null;
}

interface RepoBranches {
    base: string | null;
    /** Newest commit first. */
    branches: RepoBranch[];
    /** Those whose folder exists; `branch` is also set while a rebase or bisect has it. */
    worktrees: GitWorktreeEntry[];
}

function query(args: string[], repoPath: string): Promise<string> {
    return git(args, repoPath, { readOnly: true });
}

/** null when git refuses. Running out of time says nothing, so that still throws. */
async function queryOrNull(args: string[], repoPath: string): Promise<string | null> {
    try {
        return await query(args, repoPath);
    } catch (error) {
        if (error instanceof GitQueryLimitError) throw error;
        return null;
    }
}

function succeeds(args: string[], repoPath: string): Promise<boolean> {
    return query(args, repoPath).then(
        () => true,
        () => false,
    );
}

async function mapLimited<T, R>(items: readonly T[], map: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    const queue = items.entries();
    const work = async () => {
        for (const [index, item] of queue) results[index] = await map(item);
    };
    await Promise.all(Array.from({ length: MAX_COMPARED }, work));
    return results;
}

/** Commits that only `left` has, and that only `right` has. */
async function countApart(
    repoPath: string,
    left: string,
    right: string,
): Promise<{ left: number; right: number }> {
    if (left === right) return { left: 0, right: 0 };
    const output = await query(
        ["rev-list", "--left-right", "--count", `${left}...${right}`],
        repoPath,
    );
    const [onlyLeft, onlyRight] = output.trim().split(/\s+/).map(Number);
    return { left: onlyLeft, right: onlyRight };
}

/** Real path of the common git directory: the same for every project in one repository. */
async function repoIdentity(repoPath: string): Promise<string | null> {
    const output = await queryOrNull(["rev-parse", "--git-common-dir"], repoPath);
    return output === null ? null : realFolder(resolve(repoPath, output.replace(/\r?\n$/, "")));
}

/** The branch that a rebase or a bisect took off a worktree and will put back. */
async function branchInProgress(worktreePath: string): Promise<string | null> {
    const gitDir = await queryOrNull(["rev-parse", "--absolute-git-dir"], worktreePath);
    if (gitDir === null) return null;
    for (const file of ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"]) {
        const content = await readFile(join(gitDir.trim(), file), "utf8").catch(() => null);
        if (content === null) continue;
        // A rebase writes the full name, a bisect the short one. Neither is a branch
        // when it began on a detached HEAD.
        const name = content.trim();
        return name.startsWith(LOCAL) ? name.slice(LOCAL.length) : name;
    }
    return null;
}

async function readWorktrees(
    repoPath: string,
    branches: { has(name: string): boolean },
): Promise<GitWorktreeEntry[]> {
    const present = (await listWorktrees(repoPath)).filter((entry) => !entry.prunable);
    return Promise.all(
        present.map(async (entry) => {
            const branch = entry.detached ? await branchInProgress(entry.path) : null;
            return branch !== null && branches.has(branch) ? { ...entry, branch } : entry;
        }),
    );
}

/** The folder that has a branch, also while a rebase or bisect does, if that folder exists. */
async function findBranchWorktree(repoPath: string, branch: string): Promise<string | null> {
    const worktrees = await readWorktrees(repoPath, new Set([branch]));
    return worktrees.find((entry) => entry.branch === branch)?.path ?? null;
}

async function readRefs(repoPath: string) {
    const output = await query(
        [
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)",
            LOCAL,
            ORIGIN,
        ],
        repoPath,
    );
    const refs = new Map<string, Pick<GitBranch, "local" | "origin" | "committedAt">>();
    for (const line of output.split("\n")) {
        const [ref, hash, date] = line.split("\0");
        if (!ref || ref === `${ORIGIN}HEAD`) continue;
        const isLocal = ref.startsWith(LOCAL);
        const name = ref.slice((isLocal ? LOCAL : ORIGIN).length);
        const known = refs.get(name) ?? { local: null, origin: null, committedAt: date };
        refs.set(name, {
            ...known,
            [isLocal ? "local" : "origin"]: hash,
            committedAt:
                Date.parse(date) > Date.parse(known.committedAt) ? date : known.committedAt,
        });
    }
    return refs;
}

/** null when `repoPath` is not in a git repository. */
async function readBranches(repoPath: string): Promise<RepoBranches | null> {
    if ((await queryOrNull(["rev-parse", "--git-dir"], repoPath)) === null) return null;
    const refs = await readRefs(repoPath);
    const [originHead, worktrees] = await Promise.all([
        queryOrNull(["symbolic-ref", "--quiet", `${ORIGIN}HEAD`], repoPath),
        readWorktrees(repoPath, refs),
    ]);

    const defaultRef = originHead?.trim() ?? "";
    const base =
        [defaultRef.startsWith(ORIGIN) ? defaultRef.slice(ORIGIN.length) : "", "main", "master"]
            // `origin/HEAD` can name a branch that is gone.
            .find((name) => refs.has(name)) ??
        worktrees.find((entry) => entry.isMain)?.branch ??
        null;

    const branches = await mapLimited([...refs], async ([name, ref]): Promise<RepoBranch> => {
        const apart =
            ref.local && ref.origin
                ? await countApart(repoPath, ref.local, ref.origin)
                : { left: 0, right: 0 };
        return {
            name,
            ...ref,
            toPush: apart.left,
            toPull: apart.right,
            worktreePath: worktrees.find((entry) => entry.branch === name)?.path ?? null,
        };
    });
    branches.sort((a, b) => Date.parse(b.committedAt) - Date.parse(a.committedAt));
    return { base, branches, worktrees };
}

/** Every commit is in a version of the base, or merging into it would change nothing. */
async function isMerged(repoPath: string, copy: string, bases: string[]): Promise<boolean> {
    for (const base of bases) {
        if (await succeeds(["merge-base", "--is-ancestor", copy, base], repoPath)) return true;
    }
    for (const base of bases) {
        // Exits with 1 on a conflict.
        const merged = await query(["merge-tree", "--write-tree", base, copy], repoPath).catch(
            () => null,
        );
        if (merged === null) continue;
        const tree = await query(["rev-parse", `${base}^{tree}`], repoPath).catch(() => null);
        if (tree !== null && merged.split("\n")[0] === tree.trim()) return true;
    }
    return false;
}

async function readState(
    repoPath: string,
    branch: RepoBranch,
    bases: string[],
): Promise<GitBranchState | null> {
    const copies = [...new Set([branch.local, branch.origin])].filter((copy) => copy !== null);
    let merged = true;
    for (const copy of copies) merged = merged && (await isMerged(repoPath, copy, bases));
    if (merged) return { merged };
    try {
        const counts = [];
        for (const base of bases) counts.push(await countApart(repoPath, base, copies[0]));
        const nearest = counts.reduce((best, next) => (next.right < best.right ? next : best));
        return { merged, ahead: nearest.right, behind: nearest.left };
    } catch {
        return null;
    }
}

/** How each branch stands to the base. A branch whose check fails is left out. */
async function readBranchStates(
    repoPath: string,
    repo: RepoBranches,
): Promise<Record<string, GitBranchState>> {
    const base = repo.branches.find((branch) => branch.name === repo.base);
    if (!base) return {};
    const bases = [...new Set([base.local, base.origin])].filter((copy) => copy !== null);
    const others = repo.branches.filter((branch) => branch !== base);
    const states = await mapLimited(others, (branch) => readState(repoPath, branch, bases));
    return Object.fromEntries(
        others.flatMap(({ name }, index) => {
            const state = states[index];
            return state ? [[name, state]] : [];
        }),
    );
}

/** Whether origin answered; null when there is none. */
async function fetchOrigin(repoPath: string): Promise<boolean | null> {
    if ((await queryOrNull(["remote", "get-url", "origin"], repoPath)) === null) return null;
    // Spelled out, because what is configured can move local branches, leave out
    // branches, or make `--prune` delete local tags.
    const fetched = await succeeds(
        ["fetch", "--prune", "--no-tags", "--refmap=", "origin", `+${LOCAL}*:${ORIGIN}*`],
        repoPath,
    );
    if (!fetched) return false;
    await succeeds(["remote", "set-head", "origin", "--auto"], repoPath);
    return true;
}

export { fetchOrigin, findBranchWorktree, readBranches, readBranchStates, repoIdentity };
