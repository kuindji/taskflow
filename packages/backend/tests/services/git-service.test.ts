import { describe, it, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { GitService } from "../../src/services/git-service";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";

async function run(args: string[], cwd: string): Promise<void> {
    const proc = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
    await proc.exited;
}

describe("GitService", () => {
    let git: GitService;
    let repoDir: string;

    beforeEach(async () => {
        repoDir = await mkdtemp(join(tmpdir(), "taskflow-git-test-"));
        await run(["git", "init"], repoDir);
        await run(["git", "config", "user.email", "test@test.com"], repoDir);
        await run(["git", "config", "user.name", "Test"], repoDir);
        await writeFile(join(repoDir, "initial.txt"), "initial content");
        await run(["git", "add", "."], repoDir);
        await run(["git", "commit", "-m", "initial"], repoDir);
        git = new GitService();
    });

    afterEach(async () => {
        await rm(repoDir, { recursive: true, force: true });
    });

    it("gets status of clean repo", async () => {
        const status = await git.status(repoDir);
        expect(status.branch).toBeTruthy();
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("detects modified files", async () => {
        await writeFile(join(repoDir, "initial.txt"), "modified");
        const status = await git.status(repoDir);
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0].status).toBe("modified");
    });

    it("detects new untracked files", async () => {
        await writeFile(join(repoDir, "new.txt"), "new file");
        const status = await git.status(repoDir);
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0].status).toBe("untracked");
    });

    it("separates staged and unstaged files in status", async () => {
        await writeFile(join(repoDir, "initial.txt"), "modified");
        await writeFile(join(repoDir, "staged.txt"), "new content");
        await run(["git", "add", "staged.txt"], repoDir);

        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(1);
        expect(status.stagedFiles[0]).toMatchObject({
            path: "staged.txt",
            status: "new",
            staged: true,
        });
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0]).toMatchObject({
            path: "initial.txt",
            status: "modified",
            staged: false,
        });
    });

    it("shows partially staged file in both arrays", async () => {
        await writeFile(join(repoDir, "initial.txt"), "staged content");
        await run(["git", "add", "initial.txt"], repoDir);
        await writeFile(join(repoDir, "initial.txt"), "more changes after staging");

        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(1);
        expect(status.stagedFiles[0]).toMatchObject({
            path: "initial.txt",
            status: "modified",
            staged: true,
        });
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0]).toMatchObject({
            path: "initial.txt",
            status: "modified",
            staged: false,
        });
    });

    it("shows untracked files only in unstaged", async () => {
        await writeFile(join(repoDir, "untracked.txt"), "untracked");
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0]).toMatchObject({
            path: "untracked.txt",
            status: "untracked",
            staged: false,
        });
    });

    it("shows individual untracked files inside new directories", async () => {
        const { mkdir } = await import("fs/promises");
        await mkdir(join(repoDir, "new-dir"), { recursive: true });
        await writeFile(join(repoDir, "new-dir", "a.txt"), "aaa");
        await writeFile(join(repoDir, "new-dir", "b.txt"), "bbb");

        const status = await git.status(repoDir);
        const paths = status.unstagedFiles.map((f) => f.path).sort();
        expect(paths).toEqual(["new-dir/a.txt", "new-dir/b.txt"]);
        expect(status.unstagedFiles.every((f) => f.status === "untracked")).toBe(true);
    });

    it("gets diff", async () => {
        await writeFile(join(repoDir, "initial.txt"), "modified content");
        const diff = await git.diff(repoDir);
        expect(diff.files).toHaveLength(1);
        expect(diff.files[0].staged).toBe(false);
        expect(diff.files[0].diff).toContain("modified content");
    });

    it("gets diff for untracked files", async () => {
        await writeFile(join(repoDir, "new.txt"), "new file");
        const diff = await git.diff(repoDir);
        expect(diff.files).toHaveLength(1);
        expect(diff.files[0]).toMatchObject({
            path: "new.txt",
            additions: 1,
            deletions: 0,
            staged: false,
        });
        expect(diff.files[0].diff).toContain("new file");
    });

    it("gets diff for staged new files", async () => {
        await writeFile(join(repoDir, "staged.txt"), "staged file");
        await run(["git", "add", "staged.txt"], repoDir);
        const diff = await git.diff(repoDir);
        expect(diff.files).toHaveLength(1);
        expect(diff.files[0]).toMatchObject({
            path: "staged.txt",
            additions: 1,
            deletions: 0,
            staged: true,
        });
        expect(diff.files[0].diff).toContain("staged file");
    });

    it("gets diff for renamed files", async () => {
        await run(["git", "mv", "initial.txt", "renamed file.txt"], repoDir);
        const diff = await git.diff(repoDir);
        expect(diff.files).toHaveLength(1);
        expect(diff.files[0]).toMatchObject({
            path: "renamed file.txt",
            additions: 0,
            deletions: 0,
            staged: true,
        });
        expect(diff.files[0].diff).toContain("rename to renamed file.txt");
    });

    it("throws when the path is not a git repository", async () => {
        const nonRepoDir = await mkdtemp(join(tmpdir(), "taskflow-git-nonrepo-"));
        // Settled before the folder goes away: git may not have started in it yet.
        const failure = await git.status(nonRepoDir).then(
            () => null,
            (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(Error);
        await rm(nonRepoDir, { recursive: true, force: true });
    });

    it("reverts a modified file", async () => {
        await writeFile(join(repoDir, "initial.txt"), "modified");
        await git.revertFile(repoDir, { path: "initial.txt", status: "modified" });
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("parses renamed files with spaces using porcelain -z metadata", async () => {
        await run(["git", "mv", "initial.txt", "renamed file.txt"], repoDir);
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(1);
        expect(status.stagedFiles[0]).toMatchObject({
            status: "renamed",
            path: "renamed file.txt",
            previousPath: "initial.txt",
            staged: true,
        });
    });

    it("reverts an untracked file by removing it", async () => {
        await writeFile(join(repoDir, "scratch.txt"), "temporary");
        await git.revertFile(repoDir, { path: "scratch.txt", status: "untracked" });
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("reverts a renamed file", async () => {
        await run(["git", "mv", "initial.txt", "renamed file.txt"], repoDir);
        await git.revertFile(repoDir, {
            path: "renamed file.txt",
            previousPath: "initial.txt",
            status: "renamed",
        });
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("reverts the unstaged row of an edited rename", async () => {
        await run(["git", "mv", "initial.txt", "renamed file.txt"], repoDir);
        await writeFile(join(repoDir, "renamed file.txt"), "edited");
        const before = await git.status(repoDir);
        const row = before.unstagedFiles.find((file) => file.path === "renamed file.txt");
        expect(row).toMatchObject({ status: "modified", previousPath: "initial.txt" });
        if (!row) return;
        await git.revertFile(repoDir, row);
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("reverts a staged new file", async () => {
        await writeFile(join(repoDir, "staged.txt"), "new content");
        await run(["git", "add", "staged.txt"], repoDir);
        await git.revertFile(repoDir, { path: "staged.txt", status: "new" });
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("gets file diff for staged files", async () => {
        await writeFile(join(repoDir, "staged.txt"), "new content");
        await run(["git", "add", "staged.txt"], repoDir);
        const result = await git.diffFile(repoDir, "staged.txt");
        expect(result.staged).toContain("new content");
    });

    it("diffFile returns staged and unstaged diffs separately", async () => {
        await writeFile(join(repoDir, "initial.txt"), "staged content");
        await run(["git", "add", "initial.txt"], repoDir);
        await writeFile(join(repoDir, "initial.txt"), "more unstaged changes");

        const result = await git.diffFile(repoDir, "initial.txt");
        expect(result.staged).toContain("staged content");
        expect(result.unstaged).toContain("more unstaged changes");
    });

    it("diffFile returns only staged for fully staged file", async () => {
        await writeFile(join(repoDir, "initial.txt"), "staged only");
        await run(["git", "add", "initial.txt"], repoDir);

        const result = await git.diffFile(repoDir, "initial.txt");
        expect(result.staged).toContain("staged only");
        expect(result.unstaged).toBeUndefined();
    });

    it("diffFile returns only unstaged for untracked file", async () => {
        await writeFile(join(repoDir, "new.txt"), "untracked content");

        const result = await git.diffFile(repoDir, "new.txt");
        expect(result.staged).toBeUndefined();
        expect(result.unstaged).toContain("untracked content");
    });

    it("stages a single file", async () => {
        await writeFile(join(repoDir, "a.txt"), "aaa");
        await writeFile(join(repoDir, "b.txt"), "bbb");

        await git.stage(repoDir, "a.txt");
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(1);
        expect(status.stagedFiles[0].path).toBe("a.txt");
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0].path).toBe("b.txt");
    });

    it("stage treats brackets and wildcard characters as literal filenames", async () => {
        const selected = ["route[ab].txt", "wild*.txt", "question?.txt"];
        const siblings = ["routea.txt", "wild-other.txt", "questionx.txt"];
        for (const path of [...selected, ...siblings]) {
            await writeFile(join(repoDir, path), `original ${path}`);
        }
        await run(["git", "add", "-A"], repoDir);
        await run(["git", "commit", "-m", "literal fixtures"], repoDir);
        for (const path of [...selected, ...siblings]) {
            await writeFile(join(repoDir, path), `changed ${path}`);
        }

        for (const path of selected) await git.stage(repoDir, path);

        const status = await git.status(repoDir);
        expect(status.stagedFiles.map((file) => file.path).sort()).toEqual(selected.sort());
        expect(status.unstagedFiles.map((file) => file.path).sort()).toEqual(siblings.sort());
        for (const path of selected) {
            expect(await git.getFileContent(repoDir, path, "index")).toEqual({
                content: `changed ${path}`,
            });
        }
        for (const path of siblings) {
            expect(await git.getFileContent(repoDir, path, "index")).toEqual({
                content: `original ${path}`,
            });
        }
    });

    it("unstage changes only the selected literal path", async () => {
        const paths = ["route[ab].txt", "routea.txt"];
        for (const path of paths) await writeFile(join(repoDir, path), `original ${path}`);
        await run(["git", "add", "-A"], repoDir);
        await run(["git", "commit", "-m", "literal fixtures"], repoDir);
        for (const path of paths) await writeFile(join(repoDir, path), `changed ${path}`);
        await run(["git", "add", "-A"], repoDir);

        await git.unstage(repoDir, paths[0]);

        expect(await git.getFileContent(repoDir, paths[0], "index")).toEqual({
            content: `original ${paths[0]}`,
        });
        expect(await git.getFileContent(repoDir, paths[1], "index")).toEqual({
            content: `changed ${paths[1]}`,
        });
        expect((await git.status(repoDir)).stagedFiles.map((file) => file.path)).toEqual([
            paths[1],
        ]);
    });

    it("revert leaves wildcard-matching siblings unchanged", async () => {
        const paths = ["route[ab].txt", "routea.txt", "wild*.txt", "wild-other.txt"];
        for (const path of paths) await writeFile(join(repoDir, path), `original ${path}`);
        await run(["git", "add", "-A"], repoDir);
        await run(["git", "commit", "-m", "literal fixtures"], repoDir);
        for (const path of paths) await writeFile(join(repoDir, path), `changed ${path}`);
        await run(["git", "add", "-A"], repoDir);

        for (const path of [paths[0], paths[2]]) {
            await git.revertFile(repoDir, { path, status: "modified" });
            expect(await readFile(join(repoDir, path), "utf8")).toBe(`original ${path}`);
            expect(await git.getFileContent(repoDir, path, "index")).toEqual({
                content: `original ${path}`,
            });
        }
        for (const path of [paths[1], paths[3]]) {
            expect(await readFile(join(repoDir, path), "utf8")).toBe(`changed ${path}`);
            expect(await git.getFileContent(repoDir, path, "index")).toEqual({
                content: `changed ${path}`,
            });
        }
    });

    it("renamed file diffs include both literal paths", async () => {
        const previousPath = "old[ab].txt";
        const path = "new[ab].txt";
        await writeFile(join(repoDir, previousPath), "unique rename content\n");
        await writeFile(join(repoDir, "olda.txt"), "old sibling\n");
        await writeFile(join(repoDir, "newa.txt"), "new sibling\n");
        await run(["git", "add", "-A"], repoDir);
        await run(["git", "commit", "-m", "rename fixtures"], repoDir);
        await run(["git", "mv", "--", previousPath, path], repoDir);
        await writeFile(join(repoDir, "olda.txt"), "changed old sibling\n");
        await writeFile(join(repoDir, "newa.txt"), "changed new sibling\n");
        await run(["git", "add", "-A"], repoDir);

        const result = await git.diffFile(repoDir, path);

        expect(result.staged).toContain(`rename from ${previousPath}`);
        expect(result.staged).toContain(`rename to ${path}`);
        expect(result.staged).not.toContain("sibling");
    });

    it("untracked no-index diff still accepts exit code one", async () => {
        await writeFile(join(repoDir, "untracked[ab]*.txt"), "untracked literal content\n");

        const result = await git.diffFile(repoDir, "untracked[ab]*.txt");

        expect(result.staged).toBeUndefined();
        expect(result.unstaged).toContain("+untracked literal content");
    });

    it("stages all files", async () => {
        await writeFile(join(repoDir, "a.txt"), "aaa");
        await writeFile(join(repoDir, "b.txt"), "bbb");

        await git.stage(repoDir);
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(2);
        expect(status.unstagedFiles).toHaveLength(0);
    });

    it("unstages a single file", async () => {
        await writeFile(join(repoDir, "a.txt"), "aaa");
        await writeFile(join(repoDir, "b.txt"), "bbb");
        await run(["git", "add", "."], repoDir);

        await git.unstage(repoDir, "a.txt");
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(1);
        expect(status.stagedFiles[0].path).toBe("b.txt");
        expect(status.unstagedFiles).toHaveLength(1);
        expect(status.unstagedFiles[0].path).toBe("a.txt");
    });

    it("unstages both sides of a staged rename", async () => {
        await run(["git", "mv", "initial.txt", "renamed file.txt"], repoDir);
        await git.unstage(repoDir, "renamed file.txt");
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
    });

    it("unstages all files", async () => {
        await writeFile(join(repoDir, "a.txt"), "aaa");
        await writeFile(join(repoDir, "b.txt"), "bbb");
        await run(["git", "add", "."], repoDir);

        await git.unstage(repoDir);
        const status = await git.status(repoDir);
        expect(status.stagedFiles).toHaveLength(0);
        expect(status.unstagedFiles).toHaveLength(2);
    });

    it("reports ahead and behind counts relative to upstream", async () => {
        const remoteDir = await mkdtemp(join(tmpdir(), "taskflow-git-remote-"));
        await run(["git", "init", "--bare", "--initial-branch=main"], remoteDir);
        await run(["git", "remote", "add", "origin", remoteDir], repoDir);

        // An unpublished branch has nothing to count against
        let status = await git.status(repoDir);
        expect(status.hasUpstream).toBe(false);
        expect(status.ahead).toBe(0);

        await run(["git", "push", "-u", "origin", "HEAD"], repoDir);

        status = await git.status(repoDir);
        expect(status.hasUpstream).toBe(true);
        expect(status.ahead).toBe(0);
        expect(status.behind).toBe(0);

        await writeFile(join(repoDir, "initial.txt"), "ahead change");
        await run(["git", "commit", "-am", "ahead"], repoDir);

        status = await git.status(repoDir);
        expect(status.ahead).toBe(1);
        expect(status.behind).toBe(0);

        await rm(remoteDir, { recursive: true, force: true });
    });

    it("returns null branch for detached HEAD", async () => {
        await run(["git", "checkout", "--detach"], repoDir);
        const status = await git.status(repoDir);
        expect(status.branch).toBeNull();
    });

    it("fetch reports whether refs were updated", async () => {
        const remoteDir = await mkdtemp(join(tmpdir(), "taskflow-git-remote-"));
        const cloneDir = await mkdtemp(join(tmpdir(), "taskflow-git-clone-"));
        await run(["git", "init", "--bare", "--initial-branch=main"], remoteDir);
        await run(["git", "remote", "add", "origin", remoteDir], repoDir);
        await run(["git", "push", "-u", "origin", "HEAD:main"], repoDir);
        await run(["git", "clone", remoteDir, join(cloneDir, "repo")], cloneDir);
        const clonePath = join(cloneDir, "repo");

        // Nothing new on the remote — no ref updates
        expect(await git.fetch(clonePath)).toBe(false);

        // Push a new commit from the original repo, then fetch from the clone
        await writeFile(join(repoDir, "initial.txt"), "remote change");
        await run(["git", "commit", "-am", "remote change"], repoDir);
        await run(["git", "push", "origin", "HEAD:main"], repoDir);
        expect(await git.fetch(clonePath)).toBe(true);

        // The fetched ref moves the behind count without a pull
        const status = await git.status(clonePath);
        expect(status.behind).toBe(1);

        await rm(remoteDir, { recursive: true, force: true });
        await rm(cloneDir, { recursive: true, force: true });
    });

    it("creates a worktree", async () => {
        const wtPath = join(repoDir, ".worktrees", "test-branch");
        await git.createWorktree(repoDir, "test-branch", wtPath);
        const status = await git.status(wtPath);
        expect(status.branch).toBe("test-branch");
        // Cleanup
        await run(["git", "worktree", "remove", wtPath], repoDir);
    });
    it("a patch exactly 1 MiB is returned and one byte more returns tooLarge", async () => {
        const path = "boundary.txt";
        await writeFile(join(repoDir, path), "x\n");
        const baseline = await git.diffFile(repoDir, path);
        const overhead = Buffer.byteLength(baseline.unstaged!) - 2;
        await writeFile(join(repoDir, path), "x".repeat(1048576 - overhead - 1) + "\n");
        expect(Buffer.byteLength((await git.diffFile(repoDir, path)).unstaged!)).toBe(1048576);
        await writeFile(join(repoDir, path), "x".repeat(1048576 - overhead) + "\n");
        expect(await git.diffFile(repoDir, path)).toEqual({ state: "tooLarge" });
        const bulk = await git.diff(repoDir);
        expect(bulk.files).toEqual([
            { path, state: "tooLarge", diff: "", additions: 0, deletions: 0, staged: false },
        ]);
        expect((await git.getFileContentsForDiff(repoDir, path)).unstaged).toEqual({
            state: "tooLarge",
            limit: "diff",
        });
    });

    it("combined staged and unstaged patch bytes share the file cap", async () => {
        await writeFile(join(repoDir, "initial.txt"), "s".repeat(400000) + "\n");
        await git.stage(repoDir, "initial.txt");
        await writeFile(join(repoDir, "initial.txt"), "u".repeat(400000) + "\n");
        expect(await git.diffFile(repoDir, "initial.txt")).toEqual({ state: "tooLarge" });
        const content = await git.getFileContentsForDiff(repoDir, "initial.txt");
        expect(content.staged).toEqual({ state: "tooLarge", limit: "diff" });
        expect(content.unstaged).toEqual({ state: "tooLarge", limit: "diff" });
        expect((await git.diff(repoDir)).files.map((file) => file.state)).toEqual([
            "tooLarge",
            "tooLarge",
        ]);
    });

    it("shows a symlink's target path, not the linked file, as its working content", async () => {
        await symlink("initial.txt", join(repoDir, "link.md"));
        await mkdir(join(repoDir, "dir"));
        await symlink("dir", join(repoDir, "dir-link"));
        expect((await git.getFileContentsForDiff(repoDir, "link.md")).unstaged).toEqual({
            original: "",
            modified: "initial.txt",
        });
        expect((await git.getFileContentsForDiff(repoDir, "dir-link")).unstaged).toEqual({
            original: "",
            modified: "dir",
        });
    });

    it("blob limits do not become an empty side", async () => {
        const big = "x".repeat(5 * 1024 * 1024 + 1) + "\n";
        await writeFile(join(repoDir, "big.txt"), big);
        await git.stage(repoDir, "big.txt");
        await run(["git", "commit", "-m", "big base"], repoDir);
        await writeFile(join(repoDir, "big.txt"), big + "new line\n");
        // Small context patch, but both full contents exceed the preview limit.
        await writeFile(join(repoDir, "big.txt"), "new line\n" + big);
        expect(await git.getFileContent(repoDir, "big.txt", "HEAD")).toEqual({ state: "tooLarge" });
        expect((await git.getFileContentsForDiff(repoDir, "big.txt")).unstaged).toEqual({
            state: "tooLarge",
            limit: "diff",
        });
        await writeFile(join(repoDir, "binary.dat"), Buffer.from([120, 0, 121]));
        expect((await git.getFileContentsForDiff(repoDir, "binary.dat")).unstaged).toEqual({
            state: "binary",
        });
        expect(await git.getFileContent(repoDir, "missing", "HEAD")).toBeNull();
    });

    it("a conflicted file still previews its working copy", async () => {
        const base = (await git.getBranch(repoDir))!;
        await run(["git", "checkout", "-b", "other"], repoDir);
        await writeFile(join(repoDir, "initial.txt"), "other side");
        await run(["git", "commit", "-am", "other"], repoDir);
        await run(["git", "checkout", base], repoDir);
        await writeFile(join(repoDir, "initial.txt"), "base side");
        await run(["git", "commit", "-am", "base"], repoDir);
        await run(["git", "merge", "other"], repoDir);

        const result = await git.getFileContentsForDiff(repoDir, "initial.txt");

        expect(result.unstaged).toMatchObject({ original: "" });
        expect(result.unstaged?.modified).toContain("<<<<<<<");
        expect(await git.getFileContent(repoDir, "initial.txt", "index")).toBeNull();
    });

    it("bulk diffs read status once and diff a path in both lists once", async () => {
        await writeFile(join(repoDir, "initial.txt"), "staged change");
        await run(["git", "add", "initial.txt"], repoDir);
        await writeFile(join(repoDir, "initial.txt"), "unstaged change");
        await writeFile(join(repoDir, "other.txt"), "untracked");
        const status = spyOn(git, "status");
        const diffFile = spyOn(git, "diffFile");
        const result = await git.diff(repoDir);
        expect(status).toHaveBeenCalledTimes(1);
        expect(diffFile.mock.calls.map((call) => call[1]).sort()).toEqual([
            "initial.txt",
            "other.txt",
        ]);
        expect(result.files.map((file) => [file.path, file.staged])).toEqual([
            ["initial.txt", true],
            ["initial.txt", false],
            ["other.txt", false],
        ]);
        expect(result.files[0].diff).toContain("+staged change");
        expect(result.files[1].diff).toContain("+unstaged change");
    });

    it("bulk diffs never exceed four simultaneous file jobs", async () => {
        let active = 0;
        let peak = 0;
        const release: (() => void)[] = [];
        const files = Array.from({ length: 10 }, (_, i) => ({
            path: String(i),
            status: "modified" as const,
            staged: i < 5,
        }));
        spyOn(git, "status").mockResolvedValue({
            branch: "main",
            stagedFiles: files.slice(0, 5),
            unstagedFiles: files.slice(5),
            ahead: 0,
            behind: 0,
        });
        spyOn(git, "diffFile").mockImplementation(async (_repo, path) => {
            active++;
            peak = Math.max(peak, active);
            await new Promise<void>((resolve) => release.push(resolve));
            active--;
            return { staged: path, unstaged: path };
        });
        const pending = git.diff(repoDir);
        await Promise.resolve();
        await Promise.resolve();
        expect(active).toBe(4);
        while (release.length) {
            release.shift()!();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        }
        const result = await pending;
        expect(peak).toBe(4);
        expect(result.files.map((file) => file.path)).toEqual(files.map((file) => file.path));
    });

    it("blob binary detection counts raw bytes at the 8 KiB boundary", async () => {
        const bytes = Buffer.alloc(8193, 255);
        bytes[8192] = 0;
        await writeFile(join(repoDir, "bytes"), bytes);
        await git.stage(repoDir, "bytes");
        expect(await git.getFileContent(repoDir, "bytes", "index")).toEqual({
            content: bytes.toString(),
        });
        bytes[8191] = 0;
        await writeFile(join(repoDir, "bytes"), bytes);
        await git.stage(repoDir, "bytes");
        expect(await git.getFileContent(repoDir, "bytes", "index")).toEqual({ state: "binary" });
    });
    it("a patch cannot exceed its UTF-8 cap after decoding invalid source bytes", async () => {
        await writeFile(
            join(repoDir, "legacy.txt"),
            Buffer.concat([Buffer.alloc(400000, 255), Buffer.from("\n")]),
        );
        expect(await git.diffFile(repoDir, "legacy.txt")).toEqual({ state: "tooLarge" });
    });

    it("gives repo-root paths a real location for a project in a repo subfolder", async () => {
        const root = await realpath(repoDir);
        const project = join(root, "app");
        await mkdir(project);
        await writeFile(join(project, "tracked.txt"), "one");
        await run(["git", "add", "."], repoDir);
        await run(["git", "commit", "-m", "app"], repoDir);
        await writeFile(join(project, "tracked.txt"), "two");
        await writeFile(join(project, "new.txt"), "new");

        expect(await git.repoRoot(project)).toBe(root);
        const status = await git.status(project);
        expect(
            status.unstagedFiles.map(({ path, absolutePath }) => ({ path, absolutePath })),
        ).toEqual([
            { path: "app/tracked.txt", absolutePath: join(project, "tracked.txt") },
            { path: "app/new.txt", absolutePath: join(project, "new.txt") },
        ]);
    });

    it("unstages files before the first commit", async () => {
        const fresh = await mkdtemp(join(tmpdir(), "taskflow-git-unborn-"));
        try {
            await run(["git", "init"], fresh);
            await writeFile(join(fresh, "a.txt"), "a");
            await writeFile(join(fresh, "b.txt"), "b");
            await run(["git", "add", "."], fresh);

            await git.unstage(fresh, "a.txt");
            let status = await git.status(fresh);
            expect(status.stagedFiles.map((file) => file.path)).toEqual(["b.txt"]);

            await git.unstage(fresh);
            status = await git.status(fresh);
            expect(status.stagedFiles).toEqual([]);
            expect(status.unstagedFiles.map((file) => file.path)).toEqual(["a.txt", "b.txt"]);
        } finally {
            await rm(fresh, { recursive: true, force: true });
        }
    });

    it("publishes a new branch with no upstream on push and on commit-and-push", async () => {
        const remote = await mkdtemp(join(tmpdir(), "taskflow-git-remote-"));
        try {
            await run(["git", "init", "--bare"], remote);
            await run(["git", "remote", "add", "origin", remote], repoDir);
            // Git's defaults, whatever the machine's global config says
            await run(["git", "config", "push.default", "simple"], repoDir);
            await run(["git", "config", "push.autoSetupRemote", "false"], repoDir);
            const upstreamOf = (cwd: string) =>
                Bun.spawnSync(["git", "rev-parse", "--abbrev-ref", "@{upstream}"], { cwd })
                    .stdout.toString()
                    .trim();

            await run(["git", "checkout", "-b", "task/first"], repoDir);
            await git.push(repoDir);
            expect(upstreamOf(repoDir)).toBe("origin/task/first");

            await run(["git", "checkout", "-b", "task/second"], repoDir);
            await writeFile(join(repoDir, "initial.txt"), "changed");
            await git.commit(repoDir, "change", true);
            expect(upstreamOf(repoDir)).toBe("origin/task/second");

            // An existing upstream keeps plain push
            await writeFile(join(repoDir, "initial.txt"), "changed again");
            const { hash } = await git.commit(repoDir, "again", true);
            const remoteHead = Bun.spawnSync(["git", "rev-parse", "--short", "task/second"], {
                cwd: remote,
            })
                .stdout.toString()
                .trim();
            expect(remoteHead).toBe(hash);
        } finally {
            await rm(remote, { recursive: true, force: true });
        }
    });

    it("revertFile ignores spoofed untracked status for tracked or ignored files", async () => {
        await writeFile(join(repoDir, ".gitignore"), "secret.env\n");
        await run(["git", "add", ".gitignore"], repoDir);
        await run(["git", "commit", "-m", "ignore secret"], repoDir);
        await writeFile(join(repoDir, "secret.env"), "TOKEN=keep");

        // Spoofed untracked status on clean tracked file does not delete it
        await git.revertFile(repoDir, { path: "initial.txt", status: "untracked" });
        expect(await readFile(join(repoDir, "initial.txt"), "utf8")).toBe("initial content");

        // Spoofed untracked status on ignored file does not delete it
        await git.revertFile(repoDir, { path: "secret.env", status: "untracked" });
        expect(await readFile(join(repoDir, "secret.env"), "utf8")).toBe("TOKEN=keep");

        // Spoofed untracked status on modified tracked file restores it via git instead of rm -rf
        await writeFile(join(repoDir, "initial.txt"), "dirty");
        await git.revertFile(repoDir, { path: "initial.txt", status: "untracked" });
        expect(await readFile(join(repoDir, "initial.txt"), "utf8")).toBe("initial content");
    });

    it("revertFile removes an untracked nested git repository reported with a trailing slash", async () => {
        const nested = join(repoDir, "nested");
        await mkdir(nested);
        await run(["git", "init"], nested);
        await writeFile(join(nested, "a.txt"), "a");
        await run(["git", "add", "."], nested);
        await run(["git", "commit", "-m", "nested"], nested);

        await git.revertFile(repoDir, { path: "nested/", status: "untracked" });
        const status = await git.status(repoDir);
        expect(status.unstagedFiles).toHaveLength(0);
    });
});
