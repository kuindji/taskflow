import type { ChangeStats, WsEvent } from "@taskflow/shared";
import { MSG } from "@taskflow/shared";
import type { GitService } from "./git-service";
import { realpathSync } from "fs";
import { stat, readFile } from "fs/promises";
import { basename, dirname, join } from "path";

const CASE_INSENSITIVE_PATHS = process.platform === "win32" || process.platform === "darwin";

function normalizeTrackPath(path: string): string {
    let normalized = path.replace(/\\/g, "/");
    if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
        normalized = normalized.replace(/\/+$/, "");
    }
    return CASE_INSENSITIVE_PATHS ? normalized.toLowerCase() : normalized;
}

function tryCanonicalTrackPath(path: string): string | null {
    try {
        return normalizeTrackPath(realpathSync.native(path));
    } catch {
        return null;
    }
}

function resolveCanonicalTrackPath(path: string): string | null {
    const direct = tryCanonicalTrackPath(path);
    if (direct !== null) return direct;
    const parent = dirname(path);
    if (parent && parent !== path) {
        try {
            return normalizeTrackPath(join(realpathSync.native(parent), basename(path)));
        } catch {
            return null;
        }
    }
    return null;
}

function isPathUnderRoot(candidate: string, root: string): boolean {
    if (candidate === root) return true;
    const prefix = root.endsWith("/") ? root : `${root}/`;
    return candidate.startsWith(prefix);
}

const POLL_TICK = 3_000;
const POLL_INTERVAL_LARGE = 10_000;
const FETCH_INTERVAL = 600_000;
const LARGE_CHANGESET_THRESHOLD = 200;
const MAX_UNTRACKED_FILE_SIZE = 1_048_576; // 1MB
const MAX_UNTRACKED_FILES_TO_COUNT = 200;
const MAX_UNTRACKED_TOTAL_BYTES = 16 * 1_048_576; // 16MB
const FILE_CHANGE_DEBOUNCE = 300;
// Targets whose stats keep coming back unchanged are polled less and less often;
// any file change, git action, or fetched ref update snaps them back to the front
const BACKOFF_INTERVALS = [3_000, 10_000, 30_000, 60_000];

interface TrackedTarget {
    id: string;
    path: string;
    normalizedPath: string;
    canonicalPath: string | null;
    stats: ChangeStats | null;
    /**
     * Which files changed and by how much, staged and unstaged apart. Staging a
     * file moves its lines between the two sides without changing the totals,
     * so open Changes panes need an update the stats alone would not trigger.
     */
    layout: string | null;
    invalidated: boolean;
    polling: boolean;
    backoffIndex: number;
    nextPollDue: number;
}

function statsEqual(a: ChangeStats | null, b: ChangeStats | null): boolean {
    if (a === null && b === null) return true;
    if (a === null || b === null) return false;
    return (
        a.additions === b.additions &&
        a.deletions === b.deletions &&
        a.fileCount === b.fileCount &&
        a.ahead === b.ahead &&
        a.behind === b.behind &&
        a.hasChanges === b.hasChanges &&
        a.branch === b.branch &&
        a.diffDisabled === b.diffDisabled &&
        a.commitDisabled === b.commitDisabled
    );
}

export class ChangeTracker {
    private targets = new Map<string, TrackedTarget>();
    private pollTimer: ReturnType<typeof setTimeout> | null = null;
    private fetchTimer: ReturnType<typeof setTimeout> | null = null;
    private polling = false;
    private fetching = false;
    private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(
        private git: GitService,
        private broadcast: (event: WsEvent) => void,
    ) {}

    track(id: string, path: string): void {
        if (this.targets.has(id)) return;
        const normalizedPath = normalizeTrackPath(path);
        const canonical = tryCanonicalTrackPath(path);
        this.targets.set(id, {
            id,
            path,
            normalizedPath,
            canonicalPath: canonical && canonical !== normalizedPath ? canonical : null,
            stats: null,
            layout: null,
            invalidated: true,
            polling: false,
            backoffIndex: 0,
            nextPollDue: 0,
        });
        if (!this.pollTimer) this.startPolling();
    }

    untrack(id: string): void {
        const target = this.targets.get(id);
        if (!target) return;
        this.targets.delete(id);
        const timer = this.debounceTimers.get(id);
        if (timer) {
            clearTimeout(timer);
            this.debounceTimers.delete(id);
        }
        this.broadcast({
            type: MSG.GIT_CHANGE_STATS,
            payload: { targetId: id, stats: null },
        });
        if (this.targets.size === 0) this.stopPolling();
    }

    invalidate(path: string): void {
        for (const target of this.getTargetsForPath(path)) {
            target.invalidated = true;
            void this.pollTarget(target);
        }
    }

    /** Called when a file changes in a watched directory */
    onFileChanged(filePath: string): void {
        // Watcher paths are already rooted at canonical watched directories, so
        // avoid synchronous realpathSync calls on every file-change event.
        for (const target of this.getTargetsForPath(filePath, false)) {
            const existing = this.debounceTimers.get(target.id);
            if (existing) clearTimeout(existing);
            this.debounceTimers.set(
                target.id,
                setTimeout(() => {
                    this.debounceTimers.delete(target.id);
                    void this.pollTarget(target);
                }, FILE_CHANGE_DEBOUNCE),
            );
        }
    }

    /** Send current cached stats for all targets to a newly connected client */
    sendCurrentStats(): void {
        for (const target of this.targets.values()) {
            this.broadcast({
                type: MSG.GIT_CHANGE_STATS,
                payload: { targetId: target.id, stats: target.stats },
            });
        }
    }

    private getTargetsForPath(path: string, allowCanonicalFallback = true): TrackedTarget[] {
        const normalized = normalizeTrackPath(path);
        let canonical: string | null | undefined;
        const getCanonical = (): string | null => {
            if (canonical === undefined) {
                canonical = resolveCanonicalTrackPath(path);
            }
            return canonical;
        };
        const matches: TrackedTarget[] = [];
        for (const target of this.targets.values()) {
            if (
                isPathUnderRoot(normalized, target.normalizedPath) ||
                (target.canonicalPath !== null && isPathUnderRoot(normalized, target.canonicalPath))
            ) {
                matches.push(target);
                continue;
            }
            if (!allowCanonicalFallback) continue;
            const resolved = getCanonical();
            if (
                resolved !== null &&
                (isPathUnderRoot(resolved, target.normalizedPath) ||
                    (target.canonicalPath !== null &&
                        isPathUnderRoot(resolved, target.canonicalPath)))
            ) {
                matches.push(target);
            }
        }
        return matches;
    }

    private startPolling(): void {
        if (this.pollTimer) return;
        this.schedulePoll();
        // Run an immediate non-blocking fetch so remote changes are detected on startup
        void this.fetchAll().finally(() => {
            if (this.targets.size > 0) this.scheduleFetch();
        });
    }

    private stopPolling(): void {
        if (this.pollTimer) {
            clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }
        if (this.fetchTimer) {
            clearTimeout(this.fetchTimer);
            this.fetchTimer = null;
        }
        for (const timer of this.debounceTimers.values()) {
            clearTimeout(timer);
        }
        this.debounceTimers.clear();
    }

    private schedulePoll(): void {
        this.pollTimer = setTimeout(() => {
            this.pollTimer = null;
            void this.pollDue().finally(() => {
                if (this.targets.size > 0) this.schedulePoll();
            });
        }, POLL_TICK);
    }

    /** Poll invalidated targets and those whose backoff interval has elapsed */
    private async pollDue(): Promise<void> {
        if (this.polling) return;
        this.polling = true;
        try {
            const now = Date.now();
            for (const target of this.targets.values()) {
                // Invalidated targets are polled regardless of backoff — this catches
                // invalidations that arrived while a poll on the target was in flight
                const invalidated = target.invalidated;
                if (!invalidated && now < target.nextPollDue) continue;
                await this.pollTarget(target, !invalidated);
            }
        } finally {
            this.polling = false;
        }
    }

    private scheduleFetch(): void {
        if (this.fetchTimer) return;
        this.fetchTimer = setTimeout(() => {
            this.fetchTimer = null;
            void this.fetchAll().finally(() => {
                if (this.targets.size > 0) this.scheduleFetch();
            });
        }, FETCH_INTERVAL);
    }

    private async fetchAll(): Promise<void> {
        if (this.fetching) return;
        this.fetching = true;
        try {
            let anyChanged = false;
            const fetchedKeys = new Set<string>();
            for (const target of [...this.targets.values()]) {
                const rawKey =
                    (await this.git.getFetchDedupeKey?.(target.path)) ??
                    target.canonicalPath ??
                    target.normalizedPath;
                const key = rawKey.includes("\0")
                    ? (() => {
                          const [dir, remote] = rawKey.split("\0");
                          return `${normalizeTrackPath(dir)}\0${remote}`;
                      })()
                    : normalizeTrackPath(rawKey);
                if (fetchedKeys.has(key)) continue;
                fetchedKeys.add(key);
                if (await this.git.fetch(target.path)) anyChanged = true;
            }
            // Linked worktrees share remote-tracking refs with their parent repo, so a
            // fetch in one target can move another target's behind count while that
            // target's own fetch reports nothing new. When any fetch updated refs,
            // re-poll everything — at most one extra pass per FETCH_INTERVAL.
            if (anyChanged) {
                for (const target of [...this.targets.values()]) {
                    await this.pollTarget(target);
                }
            }
        } finally {
            this.fetching = false;
        }
    }

    private async pollTarget(target: TrackedTarget, fromScheduler = false): Promise<void> {
        if (target.polling) {
            // A poll is already in flight and may have read pre-change state; flag the
            // target so the next scheduler tick re-polls it instead of waiting out the
            // backoff window
            target.invalidated = true;
            return;
        }
        target.polling = true;
        try {
            // Clear the flag before reading state so an invalidation arriving while
            // computeStats runs stays set and forces a prompt re-poll
            target.invalidated = false;
            const { stats, layout } = await this.computeStats(target.path);
            // The target was untracked (or replaced under the same id, e.g. a project
            // path change) while git ran; its result must not overwrite the current one
            if (this.targets.get(target.id) !== target) return;
            const changed = !statsEqual(target.stats, stats) || target.layout !== layout;
            if (changed) {
                target.stats = stats;
                target.layout = layout;
                this.broadcast({
                    type: MSG.GIT_CHANGE_STATS,
                    payload: { targetId: target.id, stats },
                });
            }
            // Back off only on scheduled polls that found nothing new; event-driven
            // polls (file change, git action, fetch) signal activity, so stay fast
            target.backoffIndex =
                changed || !fromScheduler
                    ? 0
                    : Math.min(target.backoffIndex + 1, BACKOFF_INTERVALS.length - 1);
            const largeChangeset = stats.fileCount >= LARGE_CHANGESET_THRESHOLD;
            target.nextPollDue =
                Date.now() +
                Math.max(
                    BACKOFF_INTERVALS[target.backoffIndex],
                    largeChangeset ? POLL_INTERVAL_LARGE : 0,
                );
        } catch {
            // Git command failed (repo not ready, not a repo, etc.) — back off so a
            // permanently failing target doesn't spawn failing git processes every tick
            target.backoffIndex = Math.min(target.backoffIndex + 1, BACKOFF_INTERVALS.length - 1);
            target.nextPollDue = Date.now() + BACKOFF_INTERVALS[target.backoffIndex];
        } finally {
            target.polling = false;
        }
    }

    private async computeStats(repoPath: string): Promise<{ stats: ChangeStats; layout: string }> {
        // Run numstat for unstaged and staged in parallel (safe — they don't lock)
        const [unstaged, staged] = await Promise.all([
            this.git.numstat(repoPath, false),
            this.git.numstat(repoPath, true),
        ]);

        // Get status for branch, ahead count, and untracked file list
        const status = await this.git.status(repoPath);

        // Count lines in untracked files from disk (capped so giant unignored
        // build folders cannot stall polling; `fileCount` stays exact).
        let untrackedAdditions = 0;
        let untrackedBytesScanned = 0;
        let untrackedFilesCounted = 0;
        const untrackedFiles = status.unstagedFiles.filter((f) => f.status === "untracked");
        for (const file of untrackedFiles) {
            if (
                untrackedFilesCounted >= MAX_UNTRACKED_FILES_TO_COUNT ||
                untrackedBytesScanned >= MAX_UNTRACKED_TOTAL_BYTES
            ) {
                break;
            }
            const counted = await this.countFileLines(
                file.absolutePath ?? join(repoPath, file.path),
                MAX_UNTRACKED_TOTAL_BYTES - untrackedBytesScanned,
            );
            untrackedAdditions += counted.lines;
            untrackedBytesScanned += counted.bytes;
            untrackedFilesCounted += 1;
        }

        const additions =
            unstaged.reduce((sum, e) => sum + e.additions, 0) +
            staged.reduce((sum, e) => sum + e.additions, 0) +
            untrackedAdditions;
        const deletions =
            unstaged.reduce((sum, e) => sum + e.deletions, 0) +
            staged.reduce((sum, e) => sum + e.deletions, 0);

        const fileCount = status.stagedFiles.length + status.unstagedFiles.length;
        const hasChanges = fileCount > 0;

        const stats: ChangeStats = {
            additions,
            deletions,
            fileCount,
            branch: status.branch,
            ahead: status.ahead,
            behind: status.behind,
            hasChanges,
            diffDisabled: !hasChanges,
            commitDisabled: !hasChanges && status.ahead === 0,
        };
        const layout = JSON.stringify([
            status.stagedFiles.map((f) => [f.path, f.status]),
            status.unstagedFiles.map((f) => [f.path, f.status]),
            staged,
            unstaged,
        ]);
        return { stats, layout };
    }

    private async countFileLines(
        filePath: string,
        remainingBudget: number,
    ): Promise<{ lines: number; bytes: number }> {
        try {
            const info = await stat(filePath);
            if (
                !info.isFile() ||
                info.size === 0 ||
                info.size > MAX_UNTRACKED_FILE_SIZE ||
                info.size > remainingBudget
            ) {
                return { lines: 0, bytes: 0 };
            }
            const content = await readFile(filePath);
            let newlines = 0;
            for (let i = 0; i < content.length; i++) {
                if (content[i] === 0x0a) newlines += 1;
            }
            const lines = content[content.length - 1] === 0x0a ? newlines : newlines + 1;
            return { lines, bytes: content.length };
        } catch {
            return { lines: 0, bytes: 0 };
        }
    }

    dispose(): void {
        this.stopPolling();
        this.targets.clear();
    }
}
