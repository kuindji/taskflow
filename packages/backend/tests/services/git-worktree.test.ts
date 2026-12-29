import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "fs/promises";
import { join, parse } from "path";
import { tmpdir } from "os";
import { fetchOrigin } from "../../src/services/git-branches";
import { git } from "../../src/services/git-helpers";
import { GitService } from "../../src/services/git-service";
import {
    addWorktreeForBranch,
    fastForwardToOrigin,
    findBranchWorktree,
    listRepoRefs,
    removeWorktree,
} from "../../src/services/git-worktree";
import { expectRejects } from "../expect-rejects";
import { configure, createRepoWithOrigin, type RepoWithOrigin } from "../git-repo";

describe("safe linked worktree removal", () => {
    let root: string;
    let repo: string;
    let linked: string;
    beforeEach(async () => {
        root = await realpath(await mkdtemp(join(tmpdir(), "taskflow-worktree-")));
        repo = join(root, "repo");
        linked = join(root, "linked");
        await mkdir(repo);
        await git(["init"], repo);
        await git(
            [
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@test.com",
                "commit",
                "--allow-empty",
                "-m",
                "initial",
            ],
            repo,
        );
        await git(["worktree", "add", "-b", "linked", "--", linked], repo);
    });
    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it("refuses the main worktree without invoking a remover", async () => {
        let calls = 0;
        await expectRejects(
            removeWorktree(repo, repo, {
                removeDirectory: async () => {
                    calls++;
                },
            }),
            "Refusing to remove the main worktree",
        );
        expect(calls).toBe(0);
        expect(await Bun.file(join(repo, ".git", "HEAD")).exists()).toBe(true);
    });
    it("refuses an existing foreign or unregistered directory", async () => {
        for (const target of [join(root, "unregistered"), join(root, "foreign")]) {
            await mkdir(target);
            if (target.endsWith("foreign")) await git(["init"], target);
            await writeFile(join(target, "sentinel"), "safe");
            await expectRejects(
                removeWorktree(repo, target),
                `Refusing to remove an unregistered worktree: ${target}`,
            );
            expect(await readFile(join(target, "sentinel"), "utf8")).toBe("safe");
        }
    });
    it("refuses a locked linked worktree", async () => {
        await git(["worktree", "lock", linked], repo);
        await expectRejects(
            removeWorktree(repo, linked),
            `Refusing to remove a locked worktree: ${linked}`,
        );
        expect(await Bun.file(join(linked, ".git")).exists()).toBe(true);
    });
    it("registered paths containing spaces and newlines match exactly", async () => {
        const unusual = join(root, "space and\nnewline");
        await git(["worktree", "move", linked, unusual], repo);
        await removeWorktree(repo, join(unusual, "..", "space and\nnewline"));
        expect(await Bun.file(join(unusual, ".git")).exists()).toBe(false);
        expect(await git(["worktree", "list", "--porcelain", "-z"], repo)).not.toContain(unusual);
    });
    it("matches a canonical existing directory through its parent alias", async () => {
        const alias = join(root, "alias");
        await symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
        await removeWorktree(repo, join(alias, "linked"));
        expect(await Bun.file(join(linked, ".git")).exists()).toBe(false);
    });
    it("already absent worktree is pruned", async () => {
        await rm(linked, { recursive: true });
        await removeWorktree(repo, linked);
        expect(await git(["worktree", "list", "--porcelain", "-z"], repo)).not.toContain(linked);
        await removeWorktree(repo, join(root, "never-existed"));
    });
    it("failed git removal safely deletes the registered directory then prunes", async () => {
        const calls: string[][] = [];
        await removeWorktree(repo, linked, {
            git: async (args, cwd, options) => {
                calls.push(args);
                if (args[0] === "worktree" && args[1] === "remove")
                    throw new Error("forced Git failure");
                return git(args, cwd, options);
            },
        });
        expect(await Bun.file(join(linked, ".git")).exists()).toBe(false);
        expect(calls.at(-1)).toEqual(["worktree", "prune"]);
        if (process.platform !== "win32")
            expect(calls).toContainEqual(["worktree", "remove", "--force", "--", linked]);
    });
    it("Windows removes files before pruning without asking Git to remove", async () => {
        const calls: string[] = [];
        await removeWorktree(repo, linked, {
            platform: "win32",
            removeDirectory: async () => {
                calls.push("files");
                await rm(linked, { recursive: true });
            },
            git: async (args, cwd, options) => {
                if (args[0] === "worktree" && args[1] === "remove")
                    throw new Error("unsafe Git remove");
                if (args[1] === "prune") calls.push("prune");
                return git(args, cwd, options);
            },
        });
        expect(calls).toEqual(["files", "prune"]);
    });
    it("invalid admin backlink refuses fallback filesystem removal", async () => {
        const admin = (await readFile(join(linked, ".git"), "utf8")).trim().slice(8);
        await writeFile(join(admin, "gitdir"), join(root, "foreign", ".git"));
        let removed = false;
        await expectRejects(
            removeWorktree(repo, linked, {
                removeDirectory: async () => {
                    removed = true;
                },
            }),
            `Refusing to remove an unregistered worktree: ${linked}`,
        );
        expect(removed).toBe(false);
    });
    it("refuses roots and the common Git directory before removal", async () => {
        for (const [path, message] of [
            [parse(repo).root, "Refusing to remove a filesystem root"],
            [join(repo, ".git"), "Refusing to remove the common Git directory"],
        ] as const) {
            let removed = false;
            await expectRejects(
                removeWorktree(repo, path, {
                    removeDirectory: async () => {
                        removed = true;
                    },
                }),
                message,
            );
            expect(removed).toBe(false);
        }
    });
    it("fallback preserves an outside sentinel linked from the worktree", async () => {
        const outside = join(root, "outside");
        await mkdir(outside);
        await writeFile(join(outside, "sentinel"), "safe");
        await symlink(
            outside,
            join(linked, "outside"),
            process.platform === "win32" ? "junction" : "dir",
        );
        await removeWorktree(repo, linked, {
            git: async (args, cwd, options) => {
                if (args[0] === "worktree" && args[1] === "remove")
                    throw new Error("forced Git failure");
                return git(args, cwd, options);
            },
        });
        expect(await readFile(join(outside, "sentinel"), "utf8")).toBe("safe");
    });
    it("fallback keeps the backlink when filesystem deletion fails", async () => {
        const original = await readFile(join(linked, ".git"), "utf8");
        await expectRejects(
            removeWorktree(repo, linked, {
                git: async (args, cwd, options) => {
                    if (args[0] === "worktree" && args[1] === "remove") {
                        await rm(join(linked, ".git"));
                        throw new Error("partial Git removal");
                    }
                    return git(args, cwd, options);
                },
                removeDirectory: async () => {
                    throw new Error("open file");
                },
            }),
            "open file",
        );
        expect(await readFile(join(linked, ".git"), "utf8")).toBe(original);
    });
    it("stat permission errors are not treated as an absent worktree", async () => {
        await expectRejects(
            removeWorktree(repo, linked, {
                lstat: async () => {
                    throw new Error("permission denied");
                },
            }),
            "permission denied",
        );
        expect(await Bun.file(join(linked, ".git")).exists()).toBe(true);
    });
});

describe("listRepoRefs", () => {
    let root: string;
    let repo: string;

    beforeEach(async () => {
        root = await realpath(await mkdtemp(join(tmpdir(), "taskflow-refs-")));
        repo = join(root, "repo");
        await mkdir(repo);
        await git(["init", "-b", "main"], repo);
        await git(
            [
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@test.com",
                "commit",
                "--allow-empty",
                "-m",
                "initial",
            ],
            repo,
        );
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it("returns isGitRepo: false for a non-git directory", async () => {
        const plain = join(root, "plain");
        await mkdir(plain);
        const result = await listRepoRefs(plain);
        expect(result).toEqual({
            isGitRepo: false,
            repoRoot: null,
            worktrees: [],
            branches: [],
        });
    });

    it("lists all local branches and worktrees including detached, locked, and prunable entries", async () => {
        const wt1 = join(root, "wt-task");
        const wtDetached = join(root, "wt-detached");
        const wtMissing = join(root, "wt-missing");

        await git(["branch", "standalone-branch"], repo);
        await git(["worktree", "add", "-b", "task/alpha", "--", wt1], repo);
        await git(["worktree", "lock", wt1], repo);
        await git(["worktree", "add", "--detach", "--", wtDetached], repo);
        await git(["worktree", "add", "-b", "stale-branch", "--", wtMissing], repo);
        await rm(wtMissing, { recursive: true, force: true });

        const result = await listRepoRefs(repo);
        expect(result.isGitRepo).toBe(true);
        expect(result.repoRoot).toBe(repo);

        expect(result.worktrees).toHaveLength(4);
        expect(result.worktrees[0]).toMatchObject({
            path: repo,
            branch: "main",
            isMain: true,
            locked: false,
            prunable: false,
            detached: false,
        });
        expect(result.worktrees.find((w) => w.path === wt1)).toMatchObject({
            branch: "task/alpha",
            isMain: false,
            locked: true,
            prunable: false,
        });
        expect(result.worktrees.find((w) => w.path === wtDetached)).toMatchObject({
            branch: null,
            isMain: false,
            detached: true,
        });
        expect(result.worktrees.find((w) => w.path === wtMissing)).toMatchObject({
            branch: "stale-branch",
            isMain: false,
            prunable: true,
        });

        const branchByName = new Map(result.branches.map((b) => [b.name, b]));
        expect(branchByName.get("main")).toMatchObject({
            isCurrent: true,
            worktreePath: repo,
        });
        expect(branchByName.get("task/alpha")).toMatchObject({
            isCurrent: false,
            worktreePath: wt1,
        });
        expect(branchByName.get("standalone-branch")).toMatchObject({
            isCurrent: false,
            worktreePath: null,
        });
        expect(branchByName.get("stale-branch")).toMatchObject({
            isCurrent: false,
            worktreePath: wtMissing,
        });
    });

    it("handles an unborn repository with no commits yet", async () => {
        const emptyRepo = join(root, "empty");
        await mkdir(emptyRepo);
        await git(["init", "-b", "main"], emptyRepo);

        const result = await listRepoRefs(emptyRepo);
        expect(result.isGitRepo).toBe(true);
        expect(result.repoRoot).toBe(emptyRepo);
        expect(result.worktrees).toHaveLength(1);
        expect(result.worktrees[0]?.isMain).toBe(true);
        expect(result.branches).toEqual([]);
    });

    it("joins worktrees using canonical branch names even when a tag shares the branch name", async () => {
        const wtRelease = join(root, "wt-release");
        await git(["worktree", "add", "-b", "release", "--", wtRelease], repo);
        await git(["tag", "release"], repo);

        const result = await listRepoRefs(repo);
        const branch = result.branches.find((b) => b.name === "release");
        expect(branch).toBeDefined();
        expect(branch?.worktreePath).toBe(wtRelease);
    });

    it("lists worktrees and branches for bare repositories", async () => {
        const bareRepo = join(root, "bare.git");
        const linkedWt = join(root, "bare-wt");
        await git(["clone", "--bare", repo, bareRepo], root);
        await git(["worktree", "add", "-b", "feat/bare", "--", linkedWt], bareRepo);

        const result = await listRepoRefs(bareRepo);
        expect(result.isGitRepo).toBe(true);
        expect(result.repoRoot).toBe(bareRepo);
        expect(result.worktrees).toHaveLength(2);
        expect(result.worktrees[0]).toMatchObject({ path: bareRepo, isMain: true, bare: true });
        expect(result.worktrees[1]).toMatchObject({
            path: linkedWt,
            branch: "feat/bare",
            isMain: false,
        });
        expect(result.branches.find((b) => b.name === "feat/bare")?.worktreePath).toBe(linkedWt);
    });
});

describe("a worktree on an existing branch", () => {
    let r: RepoWithOrigin;
    let path: string;
    beforeEach(async () => {
        r = await createRepoWithOrigin();
        path = join(r.repo, ".worktrees", "topic");
    });
    afterEach(async () => {
        await r.remove();
    });

    /** `topic` with one commit of its own, only on origin. Returns that commit. */
    async function pushTopic(): Promise<string> {
        await r.runOther("checkout", "-q", "-b", "topic");
        const pushed = await r.commit(r.other, "topic.txt", "one");
        await r.runOther("push", "-q", "origin", "topic");
        return pushed;
    }
    async function output(cwd: string, ...args: string[]): Promise<string> {
        return (await git(args, cwd)).trim();
    }
    async function exists(folder: string): Promise<boolean> {
        return lstat(folder).then(
            () => true,
            () => false,
        );
    }

    it("creates the local branch of one that is only on origin, and tracks it", async () => {
        const pushed = await pushTopic();
        await fetchOrigin(r.repo);

        await addWorktreeForBranch(r.repo, "topic", path);

        expect(await r.head(path)).toBe(pushed);
        expect(await output(path, "branch", "--show-current")).toBe("topic");
        expect(await output(path, "rev-parse", "--abbrev-ref", "topic@{upstream}")).toBe(
            "origin/topic",
        );
    });

    it("tracks origin in a clone that was made for a single branch", async () => {
        await pushTopic();
        const single = join(r.root, "single");
        await git(["clone", "-q", "--single-branch", r.origin, single], r.root);
        await configure(single);
        await fetchOrigin(single);
        const folder = join(single, ".worktrees", "topic");

        await addWorktreeForBranch(single, "topic", folder);

        expect(await output(folder, "rev-parse", "--abbrev-ref", "topic@{upstream}")).toBe(
            "origin/topic",
        );
        await r.commit(folder, "topic.txt", "two");
        expect(await new GitService().status(folder)).toMatchObject({ branch: "topic", ahead: 1 });
    });

    it("leaves the configured refspecs alone when they cover the branch", async () => {
        await pushTopic();
        await fetchOrigin(r.repo);
        const before = await r.run("config", "--get-all", "remote.origin.fetch");
        await addWorktreeForBranch(r.repo, "topic", path);
        expect(await r.run("config", "--get-all", "remote.origin.fetch")).toBe(before);
    });

    it("fast-forwards a branch that is behind origin", async () => {
        await pushTopic();
        await fetchOrigin(r.repo);
        await r.run("branch", "topic", "origin/topic");
        await r.commit(r.other, "topic.txt", "two");
        const pushed = await r.commit(r.other, "topic.txt", "three");
        await r.runOther("push", "-q", "origin", "topic");
        await fetchOrigin(r.repo);

        await addWorktreeForBranch(r.repo, "topic", path);
        await fastForwardToOrigin(path, "topic");

        expect(await r.head(path)).toBe(pushed);
        expect(await output(path, "branch", "--show-current")).toBe("topic");
        expect(await output(path, "status", "--porcelain")).toBe("");
    });

    it("leaves a branch alone that is ahead, has diverged, or is not on origin", async () => {
        await pushTopic();
        await fetchOrigin(r.repo);
        await addWorktreeForBranch(r.repo, "topic", path);
        const ahead = await r.commit(path, "local.txt", "one");
        await fastForwardToOrigin(path, "topic");
        expect(await r.head(path)).toBe(ahead);

        await r.commit(r.other, "topic.txt", "two");
        await r.runOther("push", "-q", "origin", "topic");
        await fetchOrigin(r.repo);
        await fastForwardToOrigin(path, "topic");
        expect(await r.head(path)).toBe(ahead);

        await r.run("branch", "local-only");
        const localPath = join(r.repo, ".worktrees", "local-only");
        await addWorktreeForBranch(r.repo, "local-only", localPath);
        await fastForwardToOrigin(localPath, "local-only");
        expect(await r.head(localPath)).toBe(await r.head(r.repo));
    });

    it("is not misled by a branch on origin below the same name", async () => {
        await r.run("branch", "topic");
        await r.runOther("push", "-q", "origin", "main:topic/sub");
        await fetchOrigin(r.repo);
        await addWorktreeForBranch(r.repo, "topic", path);
        await fastForwardToOrigin(path, "topic");
        expect(await r.head(path)).toBe(await r.head(r.repo));
    });

    it("checks out the branch, not a tag of the same name", async () => {
        await r.run("tag", "topic");
        await r.run("checkout", "-q", "-b", "topic");
        const own = await r.commit(r.repo, "topic.txt", "one");
        await r.run("checkout", "-q", "main");

        await addWorktreeForBranch(r.repo, "topic", path);
        await fastForwardToOrigin(path, "topic");

        expect(await r.head(path)).toBe(own);
        expect(await output(path, "branch", "--show-current")).toBe("topic");
    });

    it("works when the old folder of the branch, or of the new path, was deleted by hand", async () => {
        const old = join(r.repo, ".worktrees", "old");
        await r.run("worktree", "add", "-q", "-b", "topic", old);
        await r.run("worktree", "add", "-q", "-b", "other", path);
        await rm(old, { recursive: true });
        await rm(path, { recursive: true });

        await addWorktreeForBranch(r.repo, "topic", path);

        expect(await output(path, "branch", "--show-current")).toBe("topic");
    });

    it("refuses a branch that is checked out elsewhere, and leaves no folder", async () => {
        const mine = join(r.repo, ".worktrees", "mine");
        await r.run("worktree", "add", "-q", "-b", "topic", mine);
        await expectRejects(addWorktreeForBranch(r.repo, "topic", path), /topic/);
        expect(await exists(path)).toBe(false);
        expect(await exists(mine)).toBe(true);
    });

    it("finds the worktree of a branch", async () => {
        await r.run("worktree", "add", "-q", "-b", "topic", path);
        await r.run("branch", "free");
        expect(await findBranchWorktree(r.repo, "topic")).toBe(path);
        expect(await findBranchWorktree(r.repo, "main")).toBe(r.repo);
        expect(await findBranchWorktree(r.repo, "free")).toBeNull();
        await rm(path, { recursive: true });
        expect(await findBranchWorktree(r.repo, "topic")).toBeNull();
    });
});
