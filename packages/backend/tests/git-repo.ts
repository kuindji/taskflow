import { mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { git } from "../src/services/git-helpers";

async function configure(repo: string): Promise<void> {
    await git(["config", "user.name", "Test"], repo);
    await git(["config", "user.email", "test@test.com"], repo);
    await git(["config", "commit.gpgsign", "false"], repo);
}

async function head(repo: string, ref = "HEAD"): Promise<string> {
    return (await git(["rev-parse", "--verify", ref], repo)).trim();
}

/** `main` with one commit in `repo`, a bare repository as its `origin`, and a second clone. */
async function createRepoWithOrigin() {
    const root = await realpath(await mkdtemp(join(tmpdir(), "taskflow-branches-")));
    const repo = join(root, "repo");
    const origin = join(root, "origin.git");
    const other = join(root, "other");
    let clock = Date.parse("2026-01-01T00:00:00Z") / 1000;

    /** Each commit is a minute newer than the one before. */
    async function commit(cwd: string, file: string, content: string): Promise<string> {
        await writeFile(join(cwd, file), content);
        await git(["add", "--", file], cwd);
        clock += 60;
        const date = `${clock} +0000`;
        const proc = Bun.spawn(["git", "commit", "-q", "-m", `${file}: ${content}`], {
            cwd,
            env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
            stderr: "pipe",
        });
        if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
        return head(cwd);
    }

    await git(["init", "-q", "--bare", "-b", "main", origin], root);
    await git(["init", "-q", "-b", "main", repo], root);
    await configure(repo);
    await commit(repo, "base.txt", "one\n");
    await git(["remote", "add", "origin", origin], repo);
    await git(["push", "-q", "-u", "origin", "main"], repo);
    await git(["clone", "-q", origin, other], root);
    await configure(other);

    return {
        root,
        repo,
        origin,
        other,
        commit,
        head,
        run: (...args: string[]) => git(args, repo),
        runOther: (...args: string[]) => git(args, other),
        remove: () => rm(root, { recursive: true, force: true }),
    };
}

type RepoWithOrigin = Awaited<ReturnType<typeof createRepoWithOrigin>>;

export { configure, createRepoWithOrigin, type RepoWithOrigin };
