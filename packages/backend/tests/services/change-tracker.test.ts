import { describe, it, expect, afterEach, setSystemTime } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { ChangeTracker } from "../../src/services/change-tracker";
import { MSG } from "@taskflow/shared";
import type { ChangeStats, GitFileStatus, GitStatusResult, WsEvent } from "@taskflow/shared";
import type { GitService } from "../../src/services/git-service";

class FakeGitService {
    statusCalls: string[] = [];
    fetchCalls: string[] = [];
    fetchResults: Record<string, boolean> = {};
    statusGate: Promise<void> | null = null;
    branches: Record<string, string> = {};
    /** Files changed in the index (staged) and in the working tree (unstaged). */
    staged: GitFileStatus[] = [];
    unstaged: GitFileStatus[] = [];

    async numstat(
        _repoPath: string,
        cached = false,
    ): Promise<Array<{ path: string; additions: number; deletions: number }>> {
        return (cached ? this.staged : this.unstaged).map((f) => ({
            path: f.path,
            additions: 1,
            deletions: 1,
        }));
    }

    async status(repoPath: string): Promise<GitStatusResult> {
        this.statusCalls.push(repoPath);
        if (this.statusGate) await this.statusGate;
        return {
            branch: this.branches[repoPath] ?? "main",
            stagedFiles: this.staged,
            unstagedFiles: this.unstaged,
            ahead: 0,
            behind: 0,
        };
    }

    async fetch(repoPath: string): Promise<boolean> {
        this.fetchCalls.push(repoPath);
        return this.fetchResults[repoPath] ?? false;
    }
}

function stubStartPolling(tracker: ChangeTracker): void {
    (tracker as unknown as { startPolling: () => void }).startPolling = () => {};
}

function pollDue(tracker: ChangeTracker): Promise<void> {
    return (tracker as unknown as { pollDue: () => Promise<void> }).pollDue();
}

async function waitFor(condition: () => boolean, timeoutMs = 1500): Promise<void> {
    const started = Date.now();
    while (!condition()) {
        if (Date.now() - started > timeoutMs) {
            throw new Error("Timed out waiting for condition");
        }
        await Bun.sleep(25);
    }
}

describe("ChangeTracker", () => {
    afterEach(() => {
        setSystemTime();
    });

    it("invalidates both the project and nested worktree targets", async () => {
        const git = new FakeGitService();
        const events: WsEvent[] = [];
        const tracker = new ChangeTracker(git as unknown as GitService, (event) => {
            events.push(event);
        });
        const projectPath = "/repo";
        const worktreePath = "/repo/.worktrees/task-one";

        (tracker as unknown as { startPolling: () => void }).startPolling = () => {};

        tracker.track("project-id", projectPath);
        tracker.track("task-id", worktreePath);

        tracker.invalidate(worktreePath);

        await waitFor(() => git.statusCalls.length === 2);

        expect(git.statusCalls).toEqual([projectPath, worktreePath]);
        expect(events.filter((event) => event.type === MSG.GIT_CHANGE_STATS)).toHaveLength(2);
        tracker.dispose();
    });

    it("polls both the project and nested worktree after a file change inside the worktree", async () => {
        const git = new FakeGitService();
        const tracker = new ChangeTracker(git as unknown as GitService, (_event) => {});
        const projectPath = "/repo";
        const worktreePath = "/repo/.worktrees/task-one";

        (tracker as unknown as { startPolling: () => void }).startPolling = () => {};

        tracker.track("project-id", projectPath);
        tracker.track("task-id", worktreePath);

        tracker.onFileChanged("/repo/.worktrees/task-one/src/index.ts");

        await waitFor(() => git.statusCalls.length === 2);

        expect(git.statusCalls).toEqual([projectPath, worktreePath]);
        tracker.dispose();
    });

    it("clears tracked state for a removed target", () => {
        const git = new FakeGitService();
        const events: Array<{ targetId: string; stats: ChangeStats | null }> = [];
        const tracker = new ChangeTracker(git as unknown as GitService, (event) => {
            if (event.type === MSG.GIT_CHANGE_STATS) {
                events.push(event.payload as { targetId: string; stats: ChangeStats | null });
            }
        });

        (tracker as unknown as { startPolling: () => void }).startPolling = () => {};

        tracker.track("task-id", "/repo/.worktrees/task-one");
        tracker.untrack("task-id");

        expect(events).toEqual([{ targetId: "task-id", stats: null }]);
        tracker.dispose();
    });

    it("backs off scheduled polls when stats stay unchanged", async () => {
        setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const git = new FakeGitService();
        const tracker = new ChangeTracker(git as unknown as GitService, () => {});
        stubStartPolling(tracker);
        tracker.track("project-id", "/repo");

        // First poll picks up initial stats (null -> stats counts as a change)
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(1);

        // Not due yet — no time has passed
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(1);

        // Due after the base 3s interval; unchanged stats escalate backoff to 10s
        setSystemTime(new Date("2026-01-01T00:00:03Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(2);

        // 5s later — still inside the 10s backoff window
        setSystemTime(new Date("2026-01-01T00:00:08Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(2);

        // Past the 10s window — polled again, escalating to 30s
        setSystemTime(new Date("2026-01-01T00:00:14Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(3);

        setSystemTime(new Date("2026-01-01T00:00:30Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(3);

        tracker.dispose();
    });

    it("resets backoff when a target is invalidated", async () => {
        setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const git = new FakeGitService();
        const tracker = new ChangeTracker(git as unknown as GitService, () => {});
        stubStartPolling(tracker);
        tracker.track("project-id", "/repo");

        // Escalate backoff to 10s with two unchanged scheduled polls
        await pollDue(tracker);
        setSystemTime(new Date("2026-01-01T00:00:03Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(2);

        // Invalidation polls immediately, ignoring the backoff window
        tracker.invalidate("/repo");
        await waitFor(() => git.statusCalls.length === 3);

        // ...and resets the interval back to the base 3s
        setSystemTime(new Date("2026-01-01T00:00:06.5Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(4);

        tracker.dispose();
    });

    it("re-polls all targets when any fetch updated refs, none otherwise", async () => {
        const git = new FakeGitService();
        const tracker = new ChangeTracker(git as unknown as GitService, () => {});
        stubStartPolling(tracker);
        tracker.track("a-id", "/repo-a");
        tracker.track("b-id", "/repo-b");
        const fetchAll = () => (tracker as unknown as { fetchAll: () => Promise<void> }).fetchAll();

        // No refs moved anywhere — no polls at all
        await fetchAll();
        expect(git.fetchCalls).toEqual(["/repo-a", "/repo-b"]);
        expect(git.statusCalls).toEqual([]);

        // One repo's refs moved — every target is re-polled, because linked worktrees
        // share remote-tracking refs and a sibling's behind count may have changed
        git.fetchResults = { "/repo-a": true };
        await fetchAll();
        expect(git.statusCalls).toEqual(["/repo-a", "/repo-b"]);
        tracker.dispose();
    });

    it("re-polls promptly when invalidated while a poll is in flight", async () => {
        setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const git = new FakeGitService();
        const tracker = new ChangeTracker(git as unknown as GitService, () => {});
        stubStartPolling(tracker);
        tracker.track("project-id", "/repo");

        // Escalate backoff to 10s with two unchanged scheduled polls
        await pollDue(tracker);
        setSystemTime(new Date("2026-01-01T00:00:03Z"));
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(2);

        // Start a scheduled poll that blocks inside git status
        let releaseGate = () => {};
        git.statusGate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        setSystemTime(new Date("2026-01-01T00:00:13Z"));
        const inFlight = pollDue(tracker);
        await waitFor(() => git.statusCalls.length === 3);

        // Invalidate mid-poll: the direct poll is dropped (target busy), but the
        // target must be flagged for the next scheduler pass
        tracker.invalidate("/repo");
        git.statusGate = null;
        releaseGate();
        await inFlight;
        expect(git.statusCalls).toHaveLength(3);

        // Next tick re-polls immediately despite the backoff window
        await pollDue(tracker);
        expect(git.statusCalls).toHaveLength(4);

        tracker.dispose();
    });

    it("drops a poll that finishes after its target was replaced under the same id", async () => {
        const git = new FakeGitService();
        git.branches = { "/old": "old-branch", "/new": "new-branch" };
        const events: Array<{ targetId: string; stats: ChangeStats | null }> = [];
        const tracker = new ChangeTracker(git as unknown as GitService, (event) => {
            if (event.type === MSG.GIT_CHANGE_STATS) {
                events.push(event.payload as { targetId: string; stats: ChangeStats | null });
            }
        });
        stubStartPolling(tracker);
        tracker.track("project-id", "/old");

        // A poll of the old path blocks inside git status
        let releaseGate = () => {};
        git.statusGate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        tracker.invalidate("/old");
        await waitFor(() => git.statusCalls.includes("/old"));

        // The project moves to a new path, which is polled first
        tracker.untrack("project-id");
        tracker.track("project-id", "/new");
        git.statusGate = null;
        await pollDue(tracker);

        releaseGate();
        await Bun.sleep(25);

        const branches = events.map((event) => event.stats?.branch ?? null);
        expect(branches).toEqual([null, "new-branch"]);
        tracker.dispose();
    });

    it("reports staging a file even though the totals stay the same", async () => {
        const git = new FakeGitService();
        const updates: Array<ChangeStats | null> = [];
        const tracker = new ChangeTracker(git as unknown as GitService, (event) => {
            if (event.type === MSG.GIT_CHANGE_STATS) {
                updates.push((event.payload as { stats: ChangeStats | null }).stats);
            }
        });
        stubStartPolling(tracker);
        const file: GitFileStatus = { path: "a.ts", status: "modified", staged: false };
        git.unstaged = [file];
        tracker.track("project-id", "/repo");
        await pollDue(tracker);
        expect(updates).toHaveLength(1);

        // `git add a.ts` in a terminal: same additions, deletions and file count
        git.unstaged = [];
        git.staged = [{ ...file, staged: true }];
        tracker.invalidate("/repo");
        await waitFor(() => updates.length === 2);
        expect(updates[1]).toEqual(updates[0]);

        // Nothing moved: no update
        tracker.invalidate("/repo");
        await waitFor(() => git.statusCalls.length === 3);
        await Bun.sleep(25);
        expect(updates).toHaveLength(2);
        tracker.dispose();
    });

    it("matches paths across trailing slashes, backslashes, and symlinked project roots", async () => {
        const tempDir = await realpath(await mkdtemp(join(tmpdir(), "taskflow-ct-sym-")));
        try {
            const realRepo = join(tempDir, "real-repo");
            const linkRepo = join(tempDir, "link-repo");
            await mkdir(join(realRepo, "src"), { recursive: true });
            await symlink(realRepo, linkRepo);

            const git = new FakeGitService();
            const tracker = new ChangeTracker(git as unknown as GitService, () => {});
            stubStartPolling(tracker);
            tracker.track("sym-id", `${linkRepo}/`);
            tracker.track("win-id", "C:\\Work\\Repo\\");

            tracker.invalidate(join(realRepo, "src", "app.ts"));
            tracker.invalidate("C:/Work/Repo/src/main.ts");

            await waitFor(() => git.statusCalls.length === 2);
            expect(git.statusCalls).toEqual([`${linkRepo}/`, "C:\\Work\\Repo\\"]);
            tracker.dispose();
        } finally {
            await rm(tempDir, { recursive: true, force: true });
        }
    });
});
