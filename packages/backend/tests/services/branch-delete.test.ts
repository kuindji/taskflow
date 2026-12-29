import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "fs";
import { chmod, writeFile } from "fs/promises";
import { join } from "path";
import type { GitBranchDeletePayload, GitBranchDeletePreview, Project } from "@taskflow/shared";
import { createBranchService } from "../../src/services/branch-service";
import { git } from "../../src/services/git-helpers";
import { GitService } from "../../src/services/git-service";
import { TaskStore } from "../../src/services/task-store";
import { expectRejects } from "../expect-rejects";
import { createRepoWithOrigin, type RepoWithOrigin } from "../git-repo";

// Each one runs dozens of git commands.
setDefaultTimeout(30_000);

type Choice = Partial<GitBranchDeletePayload["remove"]>;

const EVERYTHING = { worktree: true, local: true, origin: true };
const CHANGED = 'Branch "topic" has changed. Nothing was deleted.';
const UNREACHED = "Could not reach origin. Nothing was deleted.";

let r: RepoWithOrigin;
let store: TaskStore;
let project: Project;
let service: ReturnType<typeof createBranchService>;
/** Where `addWorktree` puts it. */
let worktree: string;

beforeEach(async () => {
    r = await createRepoWithOrigin();
    const data = join(r.root, "data");
    store = new TaskStore({
        projectsFile: join(data, "projects.json"),
        tasksDir: join(data, "tasks"),
        archiveDir: join(data, "archive"),
        sessionLogsDir: join(data, "session-logs"),
        taskLogsDir: join(data, "task-logs"),
    });
    await store.init();
    project = await store.addProject({ name: "repo", path: r.repo });
    service = createBranchService({ taskStore: store });
    worktree = join(r.repo, ".worktrees", "topic");
});
afterEach(async () => {
    await r.remove();
});

/** `topic` with commits of its own, the first `pushed` of them on origin, too. */
async function createTopic(commits: number, pushed = commits): Promise<void> {
    await r.run("checkout", "-q", "-b", "topic");
    for (let index = 1; index <= commits; index += 1) {
        await r.commit(r.repo, `topic${index}.txt`, "topic\n");
        if (index === pushed) await r.run("push", "-q", "-u", "origin", "topic");
    }
    await r.run("checkout", "-q", "main");
}

const addWorktree = () => r.run("worktree", "add", "-q", worktree, "topic");
const inWorktree = (...args: string[]) => git(args, worktree);

async function loseOrigin(): Promise<void> {
    await r.run("remote", "set-url", "origin", join(r.root, "gone.git"));
}

/** Runs a script on origin before it accepts a push. */
async function onPush(script: string): Promise<void> {
    const hooks = join(r.origin, "hooks");
    const hook = join(hooks, "pre-receive");
    // Without this, git in the script would work on origin.
    const prepare = "unset $(git rev-parse --local-env-vars)";
    await writeFile(hook, `#!/bin/sh\nset -e\n${prepare}\n${script}\n`);
    await chmod(hook, 0o755);
    await git(["config", "core.hooksPath", hooks], r.origin);
}

function exists(repo: string, ref: string): Promise<boolean> {
    return git(["show-ref", "--verify", ref], repo).then(
        () => true,
        () => false,
    );
}

async function left() {
    return {
        worktree: existsSync(worktree),
        local: await exists(r.repo, "refs/heads/topic"),
        origin: await exists(r.origin, "refs/heads/topic"),
    };
}

const preview = () => service.deletePreview(project.id, "topic");

function request(
    { local, origin, originReached, worktree: tree, lost }: GitBranchDeletePreview,
    choice: Choice,
): GitBranchDeletePayload {
    const remove = { worktree: false, local: false, origin: false, ...choice };
    const chosen = remove.local
        ? remove.origin
            ? lost.both
            : lost.local
        : remove.origin
          ? lost.origin
          : 0;
    return {
        projectId: project.id,
        branch: "topic",
        remove,
        seen: {
            local,
            origin,
            originReached,
            changedFiles: tree?.changedFiles ?? 0,
            lost: chosen,
        },
    };
}

/** Deletes what the dialog would, right after it was opened. */
async function remove(choice: Choice): Promise<void> {
    await service.deleteBranch(request(await preview(), choice));
}

describe("what deleting a branch would lose", () => {
    test("nothing of a merged one", async () => {
        await createTopic(2);
        await r.run("merge", "-q", "--no-ff", "-m", "merge", "topic");
        expect(await preview()).toEqual({
            local: await r.head(r.repo, "topic"),
            origin: await r.head(r.origin, "topic"),
            originReached: true,
            merged: true,
            worktree: null,
            lost: { local: 0, origin: 0, both: 0 },
        });
    });

    test("nothing of a squash-merged one", async () => {
        await createTopic(2, 0);
        await r.run("merge", "-q", "--squash", "topic");
        await r.run("commit", "-q", "-m", "squashed");
        expect(await preview()).toMatchObject({
            merged: true,
            lost: { local: 0, origin: 0, both: 0 },
        });
    });

    test("only what no copy that stays has", async () => {
        await createTopic(3);
        expect(await preview()).toMatchObject({
            merged: false,
            lost: { local: 0, origin: 0, both: 3 },
        });
    });

    test("what was not pushed", async () => {
        await createTopic(3, 2);
        expect(await preview()).toMatchObject({ lost: { local: 1, origin: 0, both: 3 } });
    });

    test("all of a branch that is only here", async () => {
        await createTopic(2, 0);
        expect(await preview()).toMatchObject({
            origin: null,
            lost: { local: 2, origin: 0, both: 2 },
        });
    });

    test("all of a branch that is only on origin", async () => {
        await createTopic(2);
        await r.run("branch", "-q", "-D", "topic");
        expect(await preview()).toMatchObject({
            local: null,
            lost: { local: 0, origin: 2, both: 2 },
        });
    });

    test("nothing on origin counts as safe while it is out of reach", async () => {
        await createTopic(3);
        await loseOrigin();
        expect(await preview()).toMatchObject({ originReached: false, lost: { local: 3 } });
    });

    test("neither does origin's main then", async () => {
        await createTopic(3);
        await r.runOther("fetch", "-q");
        await r.runOther("merge", "-q", "--no-ff", "-m", "merge", "origin/topic");
        await r.runOther("push", "-q", "origin", "main");
        expect(await preview()).toMatchObject({ merged: true, lost: { local: 0 } });
        await loseOrigin();
        expect(await preview()).toMatchObject({
            originReached: false,
            merged: false,
            lost: { local: 3 },
        });
    });

    test("a copy that someone else deleted on origin is gone", async () => {
        await createTopic(3);
        await r.runOther("push", "-q", "origin", ":topic");
        expect(await preview()).toMatchObject({ origin: null, lost: { local: 3 } });
    });

    test("a repository without origin", async () => {
        await createTopic(1, 0);
        await r.run("remote", "remove", "origin");
        expect(await preview()).toMatchObject({ originReached: null, lost: { local: 1 } });
    });

    test("the changed files of its worktree, each once", async () => {
        await createTopic(1);
        await addWorktree();
        await writeFile(join(worktree, "topic1.txt"), "staged\n");
        await inWorktree("add", "topic1.txt");
        await writeFile(join(worktree, "topic1.txt"), "and changed again\n");
        await writeFile(join(worktree, "new.txt"), "new\n");
        expect((await preview()).worktree).toEqual({ path: worktree, changedFiles: 2 });
    });

    test("an unknown branch", async () => {
        await expectRejects(preview(), 'Branch "topic" was not found');
    });
});

describe("deleting a branch", () => {
    test("removes exactly what was chosen", async () => {
        await createTopic(2);
        await addWorktree();
        await remove({ origin: true });
        expect(await left()).toEqual({ worktree: true, local: true, origin: false });
        expect(await exists(r.repo, "refs/remotes/origin/topic")).toBe(false);

        await remove({ worktree: true });
        expect(await left()).toEqual({ worktree: false, local: true, origin: false });
        const { branches } = await service.list(project.id, false);
        expect(branches.find(({ name }) => name === "topic")?.hold).toBeNull();

        await r.run("push", "-q", "-u", "origin", "topic");
        await remove({ local: true });
        expect(await left()).toEqual({ worktree: false, local: false, origin: true });
        const settings = await git(["config", "--get-regexp", "^branch\\.topic\\."], r.repo, {
            allowExitCodes: [1],
        });
        expect(settings).toBe("");
    });

    test("removes all three at once", async () => {
        await createTopic(2, 1);
        await addWorktree();
        await writeFile(join(worktree, "new.txt"), "new\n");
        await remove(EVERYTHING);
        expect(await left()).toEqual({ worktree: false, local: false, origin: false });
        expect(await exists(r.repo, "refs/heads/main")).toBe(true);
    });

    test("forgets origin's copy in a clone made for a single branch", async () => {
        await createTopic(1);
        await r.run("config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main");
        await remove({ origin: true });
        expect(await left()).toMatchObject({ local: true, origin: false });
        expect(await exists(r.repo, "refs/remotes/origin/topic")).toBe(false);
    });

    test("leaves a tag of the same name", async () => {
        await createTopic(1);
        await r.run("tag", "topic", "main");
        await r.run("push", "-q", "origin", "refs/tags/topic");
        await remove({ local: true, origin: true });
        expect(await left()).toMatchObject({ local: false, origin: false });
        expect(await exists(r.repo, "refs/tags/topic")).toBe(true);
        expect(await exists(r.origin, "refs/tags/topic")).toBe(true);
    });

    test("works on what is here while origin is out of reach, once that was said", async () => {
        await createTopic(2);
        await loseOrigin();
        await remove({ local: true });
        expect(await left()).toMatchObject({ local: false, origin: true });
    });
});

describe("a branch is left alone", () => {
    async function expectRefused(payload: GitBranchDeletePayload, message: string): Promise<void> {
        const before = await left();
        await expectRejects(service.deleteBranch(payload), message);
        expect(await left()).toEqual(before);
    }

    test("when origin has a new commit", async () => {
        await createTopic(1);
        const seen = await preview();
        await r.runOther("fetch", "-q");
        await r.runOther("checkout", "-q", "topic");
        await r.commit(r.other, "theirs.txt", "theirs\n");
        await r.runOther("push", "-q", "origin", "topic");
        await expectRefused(request(seen, { local: true, origin: true }), CHANGED);
        await expectRefused(request(seen, { local: true }), CHANGED);
    });

    test("when it has a new commit or changed file here", async () => {
        await createTopic(1);
        await addWorktree();
        const seen = await preview();
        await writeFile(join(worktree, "new.txt"), "new\n");
        await expectRefused(request(seen, EVERYTHING), CHANGED);
        await expectRefused(request(seen, { worktree: true }), CHANGED);
        await r.commit(worktree, "new.txt", "new\n");
        await expectRefused(request(seen, EVERYTHING), CHANGED);
    });

    test("when the main branch no longer has its commits", async () => {
        await createTopic(2);
        const before = await r.head(r.repo);
        await r.run("merge", "-q", "--no-ff", "-m", "merge", "topic");
        const seen = await preview();
        expect(seen.lost.both).toBe(0);
        await r.run("reset", "-q", "--hard", before);
        await expectRefused(request(seen, { local: true, origin: true }), CHANGED);
    });

    test("when the request doesn't say what was seen", async () => {
        await createTopic(1, 0);
        const payload = request(await preview(), { local: true });
        for (const missing of ["lost", "changedFiles", "local", "origin"]) {
            const seen = { ...payload.seen, [missing]: undefined };
            await expectRefused({ ...payload, seen } as GitBranchDeletePayload, CHANGED);
        }
    });

    test("when origin can't be reached any more", async () => {
        await createTopic(1);
        const seen = await preview();
        await loseOrigin();
        await expectRefused(request(seen, { local: true }), UNREACHED);
        await expectRefused(request(await preview(), { origin: true }), UNREACHED);
    });

    test("when nothing is chosen, or something that isn't there", async () => {
        await createTopic(1, 0);
        const seen = await preview();
        for (const choice of [{}, { origin: true }, { worktree: true, local: true }]) {
            await expectRefused(request(seen, choice), "Nothing to delete");
        }
    });

    test("when its worktree would stay, or is locked", async () => {
        await createTopic(1);
        await addWorktree();
        const seen = await preview();
        await expectRefused(
            request(seen, { local: true, origin: true }),
            `Branch "topic" is checked out in ${worktree}`,
        );
        await r.run("worktree", "lock", worktree);
        await expectRefused(request(seen, EVERYTHING), `The worktree ${worktree} is locked`);
    });

    test("when its worktree is in the middle of a rebase", async () => {
        await createTopic(2);
        await addWorktree();
        await inWorktree("-c", "sequence.editor=sed -i.bak s/pick/edit/", "rebase", "-i", "main");
        const message = `The worktree ${worktree} is in the middle of a rebase`;
        const choices = [EVERYTHING, { worktree: true }, { origin: true }];
        const seen = await preview();
        expect(seen.worktree).toEqual({ path: worktree, changedFiles: 0 });
        for (const choice of choices) await expectRefused(request(seen, choice), message);

        await writeFile(join(worktree, "topic1.txt"), "amended\n");
        await inWorktree("commit", "-q", "-a", "--amend", "--no-edit");
        const amended = await preview();
        expect(amended.worktree).toEqual({ path: worktree, changedFiles: 0 });
        for (const choice of choices) await expectRefused(request(amended, choice), message);
    });

    test("when its worktree is in the middle of a bisect", async () => {
        await createTopic(3);
        await addWorktree();
        await inWorktree("bisect", "start", "topic", "main");
        await expectRefused(
            request(await preview(), EVERYTHING),
            `The worktree ${worktree} is in the middle of a bisect`,
        );
    });

    test("when a task has it, active or archived", async () => {
        await createTopic(1);
        const seen = await preview();
        const task = await store.createTask({
            projectId: project.id,
            title: "Topic",
            description: "",
            worktree: { enabled: true, path: null, branch: "topic", pr: null },
        });
        const payload = request(seen, { local: true, origin: true });
        await expectRefused(payload, 'Branch "topic" is used by the task "Topic"');
        await store.archiveTask(task.id);
        await expectRefused(payload, 'Branch "topic" is used by the archived task "Topic"');
        await expectRejects(preview(), 'Branch "topic" is used by the archived task "Topic"');
    });

    test("when it is the main branch or the main checkout has it", async () => {
        await createTopic(1);
        const seen = await preview();
        await r.run("checkout", "-q", "topic");
        const payload = request(seen, { local: true, origin: true });
        await expectRefused(payload, `Branch "topic" is checked out in ${r.repo}`);
        await expectRefused(
            { ...payload, branch: "main" },
            'Branch "main" is the project\'s main branch',
        );
        expect(await exists(r.repo, "refs/heads/main")).toBe(true);
        expect(await exists(r.origin, "refs/heads/main")).toBe(true);
    });
});

describe("a deletion that fails on the way", () => {
    test("leaves everything here when origin refuses", async () => {
        await createTopic(1);
        await addWorktree();
        await onPush("echo 'not today' >&2; exit 1");
        const deletion = remove(EVERYTHING);
        await expectRejects(deletion, /^Nothing was deleted here\. .*could not be deleted: /);
        await expectRejects(deletion, "not today");
        expect(await left()).toEqual({ worktree: true, local: true, origin: true });
    });

    test("leaves everything here when origin doesn't answer in time, and lets others go on", async () => {
        service = createBranchService({ taskStore: store, pushTimeoutMs: 300 });
        await createTopic(1);
        await addWorktree();
        await onPush("sleep 3");
        await expectRejects(
            remove(EVERYTHING),
            "Could not confirm that origin deleted the branch. Nothing was deleted here.",
        );
        expect(await left()).toMatchObject({ worktree: true, local: true });
        expect(await service.exclusive(project.id, async () => "next")).toBe("next");
    });

    test("keeps the worktree when something new is in it after the push", async () => {
        const message = "Deleted on origin. The worktree could not be removed: ";
        for (const script of [
            `git -C "$tree" commit -q --allow-empty -m new`,
            `touch "$tree/new.txt"`,
            `git -C "$tree" checkout -q --detach`,
            `git -C "$tree" -c sequence.editor="sed -i.bak s/pick/edit/" rebase -q -i --force-rebase main`,
        ]) {
            await createTopic(1);
            await addWorktree();
            await onPush(`tree="${worktree}"\n${script}`);
            await expectRejects(remove(EVERYTHING), message);
            expect(await left()).toEqual({ worktree: true, local: true, origin: false });
            await r.run("worktree", "remove", "--force", worktree);
            await r.run("branch", "-q", "-D", "topic");
            await onPush("exit 0");
        }
    });

    test("keeps the local branch when the main branch lost its commits during the push", async () => {
        await createTopic(2);
        const before = await r.head(r.repo);
        await r.run("merge", "-q", "--no-ff", "-m", "merge", "topic");
        await onPush(`git -C "${r.repo}" reset -q --hard ${before}`);
        await expectRejects(
            remove({ local: true, origin: true }),
            "Deleted on origin. The local branch could not be deleted: ",
        );
        expect(await left()).toMatchObject({ local: true, origin: false });
    });

    test("says all that is done when the local branch is what fails", async () => {
        await createTopic(1);
        await addWorktree();
        const git = new GitService();
        service = createBranchService({
            taskStore: store,
            git: {
                status: (path) => git.status(path),
                removeWorktree: async (repo, path) => {
                    await git.removeWorktree(repo, path);
                    await r.run("update-ref", "refs/heads/topic", "main");
                },
            },
        });
        await expectRejects(
            remove(EVERYTHING),
            "Deleted on origin and removed the worktree. The local branch could not be deleted: the branch has changed",
        );
        expect(await left()).toEqual({ worktree: false, local: true, origin: false });
    });

    test("keeps the local branch when a worktree got it during the push", async () => {
        await createTopic(1);
        await onPush(`git -C "${r.repo}" worktree add -q "${worktree}" topic`);
        await expectRejects(
            remove({ local: true, origin: true }),
            `Deleted on origin. The local branch could not be deleted: it is checked out in ${worktree}`,
        );
        expect(await left()).toEqual({ worktree: true, local: true, origin: false });
    });
});
