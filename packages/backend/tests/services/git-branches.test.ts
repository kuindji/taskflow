import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rename, rm, writeFile } from "fs/promises";
import { join } from "path";
import { git } from "../../src/services/git-helpers";
import { fetchOrigin, readBranches, readBranchStates } from "../../src/services/git-branches";
import { expectRejects } from "../expect-rejects";
import { configure, createRepoWithOrigin, type RepoWithOrigin } from "../git-repo";

let r: RepoWithOrigin;
beforeEach(async () => {
    r = await createRepoWithOrigin();
});
afterEach(async () => {
    await r.remove();
});

async function read(path = r.repo) {
    const result = await readBranches(path);
    if (!result) throw new Error("Expected a git repository");
    return result;
}
async function readOne(name: string) {
    return (await read()).branches.find((branch) => branch.name === name);
}

describe("readBranches", () => {
    test("one row for a branch that is local, on origin, or both", async () => {
        await r.run("checkout", "-q", "-b", "local-only");
        const localOnly = await r.commit(r.repo, "a.txt", "a");
        await r.run("checkout", "-q", "-b", "both", "main");
        const bothOrigin = await r.commit(r.repo, "b.txt", "b");
        await r.run("push", "-q", "origin", "both");
        const bothLocal = await r.commit(r.repo, "b.txt", "b2");
        await r.runOther("checkout", "-q", "-b", "origin-only");
        const originOnly = await r.commit(r.other, "c.txt", "c");
        await r.runOther("push", "-q", "origin", "origin-only");
        await r.run("fetch", "-q", "origin");

        const { branches } = await read();
        expect(branches.map(({ name, local, origin }) => ({ name, local, origin }))).toEqual([
            { name: "origin-only", local: null, origin: originOnly },
            { name: "both", local: bothLocal, origin: bothOrigin },
            { name: "local-only", local: localOnly, origin: null },
            { name: "main", local: await r.head(r.repo, "main"), origin: await r.head(r.origin) },
        ]);
    });

    test("counts what is not pushed and not pulled", async () => {
        await r.run("checkout", "-q", "-b", "topic");
        await r.run("push", "-q", "origin", "topic");
        await r.runOther("fetch", "-q");
        await r.runOther("checkout", "-q", "topic");
        await r.commit(r.other, "o.txt", "o");
        await r.runOther("push", "-q", "origin", "topic");
        await r.commit(r.repo, "l.txt", "1");
        await r.commit(r.repo, "l.txt", "2");
        await r.run("fetch", "-q", "origin");

        expect(await readOne("topic")).toMatchObject({ toPush: 2, toPull: 1 });
        expect(await readOne("main")).toMatchObject({ toPush: 0, toPull: 0 });
    });

    test("the newer copy's date counts, newest first, and origin/HEAD is no branch", async () => {
        await r.run("branch", "stale");
        await r.run("push", "-q", "origin", "stale");
        await r.run("checkout", "-q", "-b", "middle");
        await r.commit(r.repo, "m.txt", "m");
        await r.runOther("fetch", "-q");
        await r.runOther("checkout", "-q", "stale");
        await r.commit(r.other, "s.txt", "s");
        await r.runOther("push", "-q", "origin", "stale");
        await r.run("fetch", "-q", "origin");
        await r.run("remote", "set-head", "origin", "main");

        const { branches } = await read();
        expect(branches.map((branch) => branch.name)).toEqual(["stale", "middle", "main"]);
        expect(Date.parse(branches[0].committedAt)).toBeGreaterThan(
            Date.parse(branches[1].committedAt),
        );
    });

    test("the base is origin's default branch, else main, else what is checked out", async () => {
        expect((await read()).base).toBe("main");
        await r.run("branch", "develop");
        await r.run("push", "-q", "origin", "develop");
        await r.run("remote", "set-head", "origin", "develop");
        expect((await read()).base).toBe("develop");

        const plain = join(r.root, "plain");
        await git(["init", "-q", "-b", "trunk", plain], r.root);
        await configure(plain);
        await r.commit(plain, "a.txt", "a");
        expect((await read(plain)).base).toBe("trunk");
        await git(["branch", "master"], plain);
        expect((await read(plain)).base).toBe("master");
        await git(["branch", "main"], plain);
        expect((await read(plain)).base).toBe("main");
    });

    test("a default branch of origin that is gone is not the base", async () => {
        await r.run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
        expect((await read()).base).toBe("main");
    });

    test("a branch has its worktree until the folder is gone", async () => {
        const path = join(r.root, "linked");
        await r.run("worktree", "add", "-q", "-b", "topic", path);
        expect((await readOne("topic"))?.worktreePath).toBe(path);
        expect((await readOne("main"))?.worktreePath).toBe(r.repo);
        await rm(path, { recursive: true });
        expect((await readOne("topic"))?.worktreePath).toBeNull();
    });

    for (const [name, start] of [
        ["a rebase", ["rebase", "main"]],
        ["a rebase with patches", ["rebase", "--apply", "main"]],
    ] as const) {
        test(`a worktree stopped in ${name} still has its branch`, async () => {
            const path = join(r.root, "linked");
            await r.run("worktree", "add", "-q", "-b", "topic", path);
            await r.commit(path, "base.txt", "theirs\n");
            await r.commit(r.repo, "base.txt", "ours\n");
            await expectRejects(git([...start], path));

            const { branches, worktrees } = await read();
            expect(branches.find((branch) => branch.name === "topic")?.worktreePath).toBe(path);
            expect(worktrees.find((worktree) => worktree.path === path)?.branch).toBe("topic");
        });
    }

    test("a worktree in the middle of a bisect still has its branch", async () => {
        const path = join(r.root, "linked");
        await r.run("worktree", "add", "-q", "-b", "topic", path);
        for (const content of ["1", "2", "3", "4"]) await r.commit(path, "b.txt", content);
        await git(["bisect", "start", "topic", "main"], path);
        expect((await git(["branch", "--show-current"], path)).trim()).toBe("");
        expect((await readOne("topic"))?.worktreePath).toBe(path);
    });

    test("a detached worktree has no branch", async () => {
        const path = join(r.root, "linked");
        await r.run("worktree", "add", "-q", "--detach", path);
        const worktree = (await read()).worktrees.find((entry) => entry.path === path);
        expect(worktree).toMatchObject({ branch: null, head: await r.head(r.repo) });
    });

    test("a bisect or rebase that began without a branch leaves the worktree detached", async () => {
        const path = join(r.root, "linked");
        await r.run("worktree", "add", "-q", "--detach", path);
        for (const content of ["1", "2", "3", "4"]) await r.commit(path, "b.txt", content);
        await git(["bisect", "start", "HEAD", "main"], path);
        const readLinked = async () =>
            (await read()).worktrees.find((entry) => entry.path === path)?.branch;
        expect(await readLinked()).toBeNull();
        await git(["bisect", "reset"], path);
        await r.commit(path, "base.txt", "theirs\n");
        await r.commit(r.repo, "base.txt", "ours\n");
        await expectRejects(git(["rebase", "main"], path));
        expect(await readLinked()).toBeNull();
    });

    test("a tag of the same name changes nothing", async () => {
        const tagged = await r.head(r.repo);
        await r.run("tag", "topic");
        await r.run("checkout", "-q", "-b", "topic");
        const local = await r.commit(r.repo, "t.txt", "t");
        await r.run("push", "-q", "origin", "refs/heads/topic", "refs/tags/topic");
        expect(local).not.toBe(tagged);
        expect(await readOne("topic")).toMatchObject({ local, origin: local, toPush: 0 });
    });

    test("a plain folder is no repository, and one without commits has no branches", async () => {
        const plain = join(r.root, "plain");
        await mkdir(plain);
        expect(await readBranches(plain)).toBeNull();
        await git(["init", "-q", "-b", "main"], plain);
        expect((await read(plain)).branches).toEqual([]);
    });
});

describe("fetchOrigin", () => {
    test("finds new branches and drops deleted ones", async () => {
        await r.run("push", "-q", "origin", "main:old");
        await r.run("fetch", "-q", "origin");
        await r.runOther("push", "-q", "origin", "main:new", ":old");
        expect(await fetchOrigin(r.repo)).toBe(true);
        expect((await read()).branches.map((branch) => branch.name).sort()).toEqual([
            "main",
            "new",
        ]);
    });

    test("keeps local tags with fetch.pruneTags", async () => {
        await r.run("tag", "mine");
        await r.run("config", "fetch.pruneTags", "true");
        expect(await fetchOrigin(r.repo)).toBe(true);
        expect((await r.run("tag")).trim()).toBe("mine");
    });

    test("a configured refspec moves no local branch", async () => {
        await r.run("branch", "release");
        const before = await r.head(r.repo, "refs/heads/release");
        await r.runOther("checkout", "-q", "-b", "release");
        const pushed = await r.commit(r.other, "r.txt", "r");
        await r.runOther("push", "-q", "origin", "release");
        await r.run(
            "config",
            "--add",
            "remote.origin.fetch",
            "+refs/heads/release:refs/heads/release",
        );
        expect(await fetchOrigin(r.repo)).toBe(true);
        expect(await readOne("release")).toMatchObject({ local: before, origin: pushed });
    });

    test("a single-branch clone gets every branch and the changed default branch", async () => {
        await r.run("push", "-q", "origin", "main:develop");
        const single = join(r.root, "single");
        await git(["clone", "-q", "--single-branch", r.origin, single], r.root);
        expect((await read(single)).base).toBe("main");
        await git(["symbolic-ref", "HEAD", "refs/heads/develop"], r.origin);

        expect(await fetchOrigin(single)).toBe(true);
        const { base, branches } = await read(single);
        expect(base).toBe("develop");
        expect(branches.map((branch) => branch.name).sort()).toEqual(["develop", "main"]);
    });

    test("false when origin can't be reached, null without one", async () => {
        await rename(r.origin, join(r.root, "moved.git"));
        expect(await fetchOrigin(r.repo)).toBe(false);
        await r.run("remote", "remove", "origin");
        expect(await fetchOrigin(r.repo)).toBeNull();
    });
});

describe("readBranchStates", () => {
    async function states() {
        return readBranchStates(r.repo, await read());
    }
    /** A branch from `main` with one commit per content, then back to `main`. */
    async function branch(name: string, file: string, contents: string[]) {
        await r.run("checkout", "-q", "-b", name, "main");
        for (const content of contents) await r.commit(r.repo, file, content);
        await r.run("checkout", "-q", "main");
    }
    async function squash(name: string) {
        await r.run("merge", "-q", "--squash", name);
        await r.run("commit", "-q", "-m", `squash ${name}`);
    }

    test("merged by a merge commit, by fast-forward and by squash", async () => {
        await branch("forward", "f.txt", ["f"]);
        await r.run("merge", "-q", "--ff-only", "forward");
        await branch("commit", "c.txt", ["c"]);
        await r.run("merge", "-q", "--no-ff", "-m", "merge", "commit");
        await branch("squashed", "s.txt", ["1", "2"]);
        await squash("squashed");
        await r.commit(r.repo, "later.txt", "later");

        expect(await states()).toEqual({
            forward: { merged: true },
            commit: { merged: true },
            squashed: { merged: true },
        });
    });

    test("a squash whose lines main changed again shows its counts", async () => {
        await branch("squashed", "s.txt", ["1", "2"]);
        await squash("squashed");
        await r.commit(r.repo, "s.txt", "3");
        expect(await states()).toEqual({ squashed: { merged: false, ahead: 2, behind: 2 } });
    });

    test("counts what is ahead and behind", async () => {
        await branch("topic", "t.txt", ["t"]);
        await r.commit(r.repo, "m.txt", "1");
        await r.commit(r.repo, "m.txt", "2");
        expect(await states()).toEqual({ topic: { merged: false, ahead: 1, behind: 2 } });
    });

    test("the version of the base with fewer commits ahead counts", async () => {
        // Local main has the first commit, which origin's doesn't.
        await r.commit(r.repo, "m.txt", "1");
        await branch("topic", "t.txt", ["t"]);
        expect(await states()).toEqual({ topic: { merged: false, ahead: 1, behind: 0 } });
    });

    test("merged into either version of main is merged", async () => {
        await branch("into-local", "l.txt", ["l"]);
        await r.run("merge", "-q", "--no-ff", "-m", "merge", "into-local");
        await r.runOther("checkout", "-q", "-b", "into-origin");
        await r.commit(r.other, "o.txt", "o");
        await r.runOther("push", "-q", "origin", "into-origin", "into-origin:main");
        await r.run("fetch", "-q", "origin");
        expect(await states()).toEqual({
            "into-local": { merged: true },
            "into-origin": { merged: true },
        });
    });

    test("not merged while origin's copy has one more commit", async () => {
        await branch("topic", "t.txt", ["t"]);
        await r.run("push", "-q", "origin", "topic");
        await r.run("merge", "-q", "--no-ff", "-m", "merge", "topic");
        await r.runOther("fetch", "-q");
        await r.runOther("checkout", "-q", "topic");
        await r.commit(r.other, "t.txt", "more");
        await r.runOther("push", "-q", "origin", "topic");
        await r.run("fetch", "-q", "origin");
        expect(await states()).toEqual({ topic: { merged: false, ahead: 0, behind: 1 } });
    });

    test("a conflict is not merged and touches no files", async () => {
        await branch("topic", "base.txt", ["theirs\n"]);
        await r.commit(r.repo, "base.txt", "ours\n");
        expect(await states()).toEqual({ topic: { merged: false, ahead: 1, behind: 1 } });
        expect(await r.run("status", "--porcelain")).toBe("");
    });

    test("a tag named like the base changes nothing", async () => {
        await branch("topic", "t.txt", ["t"]);
        await r.run("tag", "main", "topic");
        expect(await states()).toEqual({ topic: { merged: false, ahead: 1, behind: 0 } });
    });

    test("no state when the check fails", async () => {
        await branch("topic", "t.txt", ["t"]);
        const repo = await read();
        const missing = "1".repeat(40);
        expect(
            await readBranchStates(r.repo, {
                ...repo,
                branches: repo.branches.map((entry) =>
                    entry.name === "topic" ? { ...entry, local: missing } : entry,
                ),
            }),
        ).toEqual({});
    });
});

test("a file in the way of git's folder is no repository", async () => {
    const folder = join(r.root, "broken");
    await mkdir(folder);
    await writeFile(join(folder, ".git"), "gitdir: /nowhere/at/all\n");
    expect(await readBranches(folder)).toBeNull();
});
