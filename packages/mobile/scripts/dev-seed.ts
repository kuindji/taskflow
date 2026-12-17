// Seeds a local dev backend with two scratch git repos, five tasks (pinned, worktree, failing
// worktree, task with subtask, plain task), an archived task, and CLI shell sessions.
//
// Usage: bun packages/mobile/scripts/dev-seed.ts --port-file <file> --repos-dir <dir> [--theme <id>]
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
    getWorktreeState,
    MSG,
    type Project,
    type ProjectListResponse,
    type SessionCreateResponse,
    type Task,
    type TaskListResponse,
    type WsEvent,
    type WsRequest,
    type WsResponse,
} from "@taskflow/shared";

const { values } = parseArgs({
    options: {
        "port-file": { type: "string" },
        "repos-dir": { type: "string" },
        theme: { type: "string" },
    },
});

const portFile = values["port-file"];
const reposDirArg = values["repos-dir"];
const themeId = values.theme;

if (!portFile || (!reposDirArg && !themeId)) {
    console.error(
        "Usage: bun packages/mobile/scripts/dev-seed.ts --port-file <file> --repos-dir <dir> [--theme <id>]",
    );
    process.exit(2);
}

const [portLine, token] = (await readFile(portFile, "utf8")).split("\n");
const port = Number(portLine);
if (!Number.isInteger(port) || port <= 0 || !token) {
    console.error(`${portFile} does not hold a port and a token`);
    process.exit(1);
}

const ws = new WebSocket(`ws://127.0.0.1:${port}`, ["taskflow", `taskflow.auth.${token}`]);
const REQUEST_TIMEOUT_MS = 15_000;

interface Pending {
    resolve: (response: WsResponse) => void;
    reject: (error: Error) => void;
}
const pending = new Map<string, Pending>();
const eventListeners = new Set<(event: WsEvent) => void>();

function failAll(error: Error): void {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
}

ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as Partial<WsResponse & WsEvent>;
    if (typeof message.correlationId === "string") {
        const entry = pending.get(message.correlationId);
        pending.delete(message.correlationId);
        entry?.resolve(message as WsResponse);
        return;
    }
    if (typeof message.type === "string") {
        for (const listener of eventListeners) {
            listener({ type: message.type, payload: message.payload });
        }
    }
};

async function request<T>(type: string, payload: unknown = {}): Promise<T> {
    const correlationId = crypto.randomUUID();
    const message: WsRequest = { correlationId, type, payload };
    const response = await new Promise<WsResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(correlationId);
            reject(new Error(`${type}: no reply after ${REQUEST_TIMEOUT_MS / 1000} s`));
        }, REQUEST_TIMEOUT_MS);
        pending.set(correlationId, {
            resolve: (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            reject: (error) => {
                clearTimeout(timer);
                reject(error);
            },
        });
        ws.send(JSON.stringify(message));
    });
    if (response.error) throw new Error(`${type}: ${response.error}`);
    return response.payload as T;
}

function opened(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const fail = (reason: string) => {
            clearTimeout(timer);
            reject(new Error(`Could not connect to ws://127.0.0.1:${port}: ${reason}`));
        };
        const timer = setTimeout(() => fail("no handshake"), REQUEST_TIMEOUT_MS);
        ws.onopen = () => {
            clearTimeout(timer);
            resolve();
        };
        ws.onerror = () => fail("error");
        ws.onclose = (event) => fail(`closed (${event.code})`);
    });
}

function git(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function assertFreshRepoDir(dir: string): Promise<void> {
    try {
        const entries = await readdir(dir);
        if (entries.length > 0) {
            throw new Error(
                `Refusing to overwrite non-empty directory ${dir}. Pass a fresh --repos-dir.`,
            );
        }
    } catch (err) {
        if ((err as { code?: string }).code !== "ENOENT") throw err;
    }
}

async function initRepo(dir: string, withCommit: boolean): Promise<void> {
    await assertFreshRepoDir(dir);
    await mkdir(dir, { recursive: true });
    git(dir, ["init", "-b", "main"]);
    git(dir, ["config", "user.name", "Taskflow Seed"]);
    git(dir, ["config", "user.email", "seed@taskflow.local"]);
    if (withCommit) {
        await writeFile(join(dir, "README.md"), "# Seed repo\n\nInitial content.\n", "utf8");
        git(dir, ["add", "README.md"]);
        git(dir, ["commit", "-m", "Initial commit"]);
    }
}

async function waitForWorktreeSettled(task: Task): Promise<Task> {
    const current = getWorktreeState(task.worktree);
    if (current !== "pending") return task;

    return new Promise<Task>((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Timed out waiting for worktree of task ${task.id}`));
        }, REQUEST_TIMEOUT_MS);

        const poll = setInterval(() => {
            void request<TaskListResponse>(MSG.TASK_LIST, {})
                .then((res) => {
                    const found = res.tasks.find((item) => item.id === task.id);
                    if (found && getWorktreeState(found.worktree) !== "pending") {
                        cleanup();
                        resolve(found);
                    }
                })
                .catch(() => {});
        }, 400);

        const onEvent = (event: WsEvent) => {
            if (event.type !== MSG.TASK_UPDATED) return;
            const updated = event.payload as Partial<Task> | null;
            if (updated?.id !== task.id || !updated.worktree) return;
            if (getWorktreeState(updated.worktree) !== "pending") {
                cleanup();
                resolve(updated as Task);
            }
        };

        const cleanup = () => {
            clearTimeout(timer);
            clearInterval(poll);
            eventListeners.delete(onEvent);
        };

        eventListeners.add(onEvent);
    });
}

async function ensureProject(name: string, path: string): Promise<Project> {
    const existing = (await request<ProjectListResponse>(MSG.PROJECT_LIST, {})).projects;
    const found = existing.find((project) => project.path === path);
    if (found) return found;
    return request<Project>(MSG.PROJECT_ADD, { name, path });
}

try {
    await opened();
    ws.onclose = (event) => failAll(new Error(`Connection closed (${event.code})`));
    ws.onerror = () => failAll(new Error("Connection error"));

    if (themeId) {
        await request(MSG.SETTINGS_UPDATE, { appearance: { theme: themeId } });
        console.log(`theme: ${themeId}`);
    }

    if (reposDirArg) {
        const reposDir = resolve(reposDirArg);
        const repo1Path = join(reposDir, "taskflow-demo");
        const repo2Path = join(reposDir, "mailtray-demo");

        // Preflight both target paths before creating or mutating either repository.
        await Promise.all([assertFreshRepoDir(repo1Path), assertFreshRepoDir(repo2Path)]);

        await initRepo(repo1Path, true);
        // Leave repo2 with an unborn HEAD so `git worktree add` fails cleanly.
        await initRepo(repo2Path, false);

        // Give repo1 an unstaged change so the project row shows git diff stats.
        await writeFile(
            join(repo1Path, "README.md"),
            "# Seed repo\n\nInitial content.\nMobile sidebar demo line 1.\nMobile sidebar demo line 2.\n",
            "utf8",
        );

        const project1 = await ensureProject("taskflow-demo", repo1Path);
        const project2 = await ensureProject("mailtray-demo", repo2Path);

        // 1. Pinned task with worktree + two CLI shell sessions (for terminal pill and iPad tab switching)
        const t1Raw = await request<Task>(MSG.TASK_CREATE, {
            projectId: project1.id,
            title: "TSK-11 Mobile companion",
            description: "Native iPhone and iPad app",
            worktree: true,
        });
        await request<Task>(MSG.TASK_UPDATE, { id: t1Raw.id, pinned: true });
        const t1 = await waitForWorktreeSettled(t1Raw);
        if (t1.worktree.path) {
            await writeFile(
                join(t1.worktree.path, "README.md"),
                "# Seed repo\n\nUpdated inside the TSK-11 worktree.\nSecond added line.\n",
                "utf8",
            );
        }
        const rawShell: unknown = process.env.SHELL;
        const shellPath = typeof rawShell === "string" && rawShell ? rawShell : "/bin/zsh";
        await request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: t1.id,
            type: "shell",
            shell: shellPath,
            label: "build",
        });
        await request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            taskId: t1.id,
            type: "shell",
            shell: shellPath,
            label: "logs",
        });

        // Project-level CLI session on project1 so project workspace pills & tabs are testable.
        await request<SessionCreateResponse>(MSG.SESSION_CREATE, {
            projectId: project1.id,
            type: "shell",
            shell: shellPath,
            label: "main-shell",
        });

        // 2. Active task with a worktree
        const t2Raw = await request<Task>(MSG.TASK_CREATE, {
            projectId: project1.id,
            title: "Fix FSEvents hang on wake",
            description: "Reproduce and patch watcher wake stall",
            worktree: true,
        });
        const t2 = await waitForWorktreeSettled(t2Raw);

        // 3. Task without worktree + a hidden subtask (must not appear in mobile sidebar)
        const t3 = await request<Task>(MSG.TASK_CREATE, {
            projectId: project1.id,
            title: "Oxlint follow-ups",
            description: "Runs in the project folder",
            worktree: false,
        });
        await request<Task>(MSG.TASK_CREATE, {
            projectId: project1.id,
            parentId: t3.id,
            title: "Hidden subtask check",
            description: "Should not appear in mobile sidebar",
            worktree: false,
        });

        // 4. Plain task without worktree or sessions
        const t4 = await request<Task>(MSG.TASK_CREATE, {
            projectId: project1.id,
            title: "Dev server stop on Windows",
            description: "Graceful shutdown on Win32",
            worktree: false,
        });

        // 5. Failing worktree task on repo2 (unborn HEAD -> git worktree add fails on older git;
        // on newer git where unborn HEAD succeeds, fall back to blocking .worktrees creation).
        const t5Raw = await request<Task>(MSG.TASK_CREATE, {
            projectId: project2.id,
            title: "Archive search",
            description: "Full-text search over archived tasks",
            worktree: true,
        });
        let t5 = await waitForWorktreeSettled(t5Raw);
        if (getWorktreeState(t5.worktree) !== "failed") {
            await request(MSG.TASK_DELETE, { id: t5.id, deleteWorktree: true });
            await writeFile(join(repo2Path, "README.md"), "# mailtray-demo\n", "utf8");
            git(repo2Path, ["add", "README.md"]);
            git(repo2Path, ["commit", "-m", "Initial commit"]);
            const worktreesBlocker = join(repo2Path, ".worktrees");
            await rm(worktreesBlocker, { recursive: true, force: true });
            await writeFile(worktreesBlocker, "blocker\n", "utf8");
            try {
                const fallback = await request<Task>(MSG.TASK_CREATE, {
                    projectId: project2.id,
                    title: "Archive search",
                    description: "Full-text search over archived tasks",
                    worktree: true,
                });
                t5 = await waitForWorktreeSettled(fallback);
            } finally {
                await rm(worktreesBlocker, { force: true });
            }
        } else {
            // Now give repo2 an initial commit so using main checkout later works cleanly.
            await writeFile(join(repo2Path, "README.md"), "# mailtray-demo\n", "utf8");
            git(repo2Path, ["add", "README.md"]);
            git(repo2Path, ["commit", "-m", "Initial commit"]);
        }

        // Archived task so ArchivedScreen can also be checked.
        const archived = await request<Task>(MSG.TASK_CREATE, {
            projectId: project1.id,
            title: "Legacy PWA cleanup",
            description: "Removed old service worker",
            worktree: false,
        });
        await request(MSG.TASK_ARCHIVE, { id: archived.id });

        console.log(
            JSON.stringify(
                {
                    projects: [project1.id, project2.id],
                    tasks: {
                        pinned: t1.id,
                        worktree: t2.id,
                        withSubtask: t3.id,
                        plain: t4.id,
                        failedWorktree: { id: t5.id, state: getWorktreeState(t5.worktree) },
                        archived: archived.id,
                    },
                },
                null,
                2,
            ),
        );
    }
} finally {
    ws.close();
}
