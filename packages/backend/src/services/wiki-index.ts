import { watchRecursive, type RecursiveWatchHandle, type WatchBatch } from "./recursive-watcher";
import { realpathSync } from "fs";
import { readdir, readFile, stat } from "fs/promises";
import { join, relative, resolve } from "path";
import type { WikiIndexData } from "@taskflow/shared";
import { parseWikiPage, type ParsedWikiPage } from "./wiki-page";
import { buildWikiGraph } from "./wiki-graph";

const IGNORED_NAMES = new Set([
    "node_modules",
    ".git",
    ".worktrees",
    "dist",
    ".next",
    ".superpowers",
    ".obsidian",
    ".DS_Store",
    ".venv",
    "venv",
    "__pycache__",
    ".ruff_cache",
    ".pytest_cache",
    ".mypy_cache",
    "Pods",
    ".expo",
    ".serverless",
    ".turbo",
    ".cache",
    ".gradle",
    "DerivedData",
    "target",
    "build",
]);

const MARKDOWN = /\.(md|markdown)$/i;

const WIKI_MAX_PATHS_PER_FLUSH = 200;
const WIKI_REWATCH_BASE_DELAY_MS = 500;
const WIKI_REWATCH_MAX_DELAY_MS = 10_000;
const WIKI_REWATCH_MAX_ATTEMPTS = 5;
const WIKI_MAX_ROOTS = 24;
const WIKI_MAX_FILES = 5_000;
const WIKI_MAX_FILE_BYTES = 1_048_576;

const CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";

function normalizePath(p: string): string {
    return p.replace(/\\/g, "/");
}

function normalizeMatchPath(p: string): string {
    let normalized = normalizePath(resolve(p));
    if (normalized.length > 1 && !/^[A-Za-z]:\/$/.test(normalized)) {
        normalized = normalized.replace(/\/+$/, "");
    }
    return CASE_INSENSITIVE ? normalized.toLowerCase() : normalized;
}

function matchesPrefix(candidate: string, prefixes: string[]): boolean {
    const normalized = normalizeMatchPath(candidate);
    for (const prefix of prefixes) {
        if (normalized === prefix) return true;
        const slashPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
        if (normalized.startsWith(slashPrefix)) return true;
    }
    return false;
}

function toPageId(root: string, filePath: string): string {
    return normalizePath(relative(root, filePath)).replace(MARKDOWN, "");
}

interface WikiIndexServiceDeps {
    onChange: (data: WikiIndexData) => void;
    /** Coalescing window for filesystem events. */
    debounceMs?: number;
}

interface RootState {
    data: WikiIndexData;
    parsed: Map<string, ParsedWikiPage>;
    /** The generation this state was built in; a stop invalidates it. */
    generation: number;
    evicted: boolean;
    watcher: RecursiveWatchHandle | null;
    rewatchTimer: ReturnType<typeof setTimeout> | null;
    rewatchAttempts: number;
    /** Serializes incremental updates and full rebuilds so they never interleave on `parsed`. */
    work: Promise<void>;
}

interface InFlightBuild {
    promise: Promise<WikiIndexData>;
    cancelled: boolean;
}

/**
 * One in-memory wiki index per root, kept fresh by a recursive watcher. A
 * changed page re-parses alone and the graph is rebuilt from the cached page
 * map — at ~110 files a full rebuild is milliseconds, so nothing is persisted.
 */
class WikiIndexService {
    private readonly onChange: (data: WikiIndexData) => void;
    private readonly debounceMs: number;
    private readonly roots = new Map<string, RootState>();
    private readonly building = new Map<string, InFlightBuild>();
    /**
     * Bumped by `stopAll`. A build that started before a stop must not install
     * a watcher afterwards, while a `get` issued after the stop must still be
     * able to index and watch — so this is a generation counter, not a flag.
     */
    private generation = 0;

    constructor({ onChange, debounceMs = 150 }: WikiIndexServiceDeps) {
        this.onChange = onChange;
        this.debounceMs = debounceMs;
    }

    async get(root: string): Promise<WikiIndexData> {
        const existing = this.roots.get(root);
        if (existing) {
            // Touch for LRU ordering.
            this.roots.delete(root);
            this.roots.set(root, existing);
            return existing.data;
        }

        const inFlight = this.building.get(root);
        if (inFlight && !inFlight.cancelled) return inFlight.promise;

        const token: InFlightBuild = {
            promise: Promise.resolve(buildWikiGraph(root, false, [])),
            cancelled: false,
        };
        const build = this.build(root, token).finally(() => {
            if (this.building.get(root) === token) {
                this.building.delete(root);
            }
        });
        token.promise = build;
        this.building.set(root, token);
        return build;
    }

    /**
     * Evict any cached or in-flight wiki roots equal to or nested under `rootPath`
     * (e.g. when a project is removed or its path changes).
     */
    evict(rootPath: string): void {
        const prefixes = [normalizeMatchPath(rootPath)];
        try {
            const real = normalizeMatchPath(realpathSync.native(rootPath));
            if (!prefixes.includes(real)) prefixes.push(real);
        } catch {
            // Path may already be gone; lexical prefix still matches.
        }

        for (const [cachedRoot, state] of [...this.roots.entries()]) {
            if (!matchesPrefix(cachedRoot, prefixes)) continue;
            this.disposeState(cachedRoot, state);
        }
        for (const [buildingRoot, token] of [...this.building.entries()]) {
            if (!matchesPrefix(buildingRoot, prefixes)) continue;
            token.cancelled = true;
            this.building.delete(buildingRoot);
        }
    }

    async stopAll(): Promise<void> {
        this.generation++;
        for (const token of this.building.values()) {
            token.cancelled = true;
        }
        this.building.clear();
        const states = [...this.roots.values()];
        this.roots.clear();
        for (const state of states) {
            state.evicted = true;
            if (state.rewatchTimer) {
                clearTimeout(state.rewatchTimer);
                state.rewatchTimer = null;
            }
            state.watcher?.close();
            state.watcher = null;
        }
        await Promise.all(states.map((state) => state.work));
    }

    private disposeState(root: string, state: RootState): void {
        state.evicted = true;
        if (this.roots.get(root) === state) {
            this.roots.delete(root);
        }
        if (state.rewatchTimer) {
            clearTimeout(state.rewatchTimer);
            state.rewatchTimer = null;
        }
        state.watcher?.close();
        state.watcher = null;
    }

    private enforceRootCap(): void {
        while (this.roots.size >= WIKI_MAX_ROOTS) {
            const oldest = this.roots.entries().next().value;
            if (!oldest) break;
            this.disposeState(oldest[0], oldest[1]);
        }
    }

    private isActive(root: string, state: RootState): boolean {
        return (
            !state.evicted && state.generation === this.generation && this.roots.get(root) === state
        );
    }

    private async build(root: string, token: InFlightBuild): Promise<WikiIndexData> {
        const generation = this.generation;
        const usable = await stat(root)
            .then((stats) => stats.isDirectory())
            .catch(() => false);

        if (!usable) {
            // Not cached and not watched: the folder may be created later, and
            // the next request should notice.
            return buildWikiGraph(root, false, []);
        }

        const parsed = new Map<string, ParsedWikiPage>();
        for (const filePath of await this.listMarkdown(root)) {
            if (generation !== this.generation || token.cancelled) break;
            const page = await this.parseFile(root, filePath);
            if (page) parsed.set(filePath, page);
        }

        const data = buildWikiGraph(root, true, [...parsed.values()]);
        // The scan is async, so a stop or eviction can land in the middle of it.
        // Answer the caller, but do not register a watcher nobody will ever close.
        if (generation !== this.generation || token.cancelled) return data;

        const state: RootState = {
            data,
            parsed,
            generation,
            evicted: false,
            watcher: null,
            rewatchTimer: null,
            rewatchAttempts: 0,
            work: Promise.resolve(),
        };
        // Attach the watcher before caching `state` so a watch failure cannot
        // leave an unwatched stale entry cached in `this.roots`.
        state.watcher = this.watch(root, state);
        if (generation !== this.generation || token.cancelled) {
            state.watcher.close();
            state.watcher = null;
            return data;
        }
        this.enforceRootCap();
        this.roots.set(root, state);
        return data;
    }

    private async listMarkdown(dir: string, out: string[] = []): Promise<string[]> {
        if (out.length >= WIKI_MAX_FILES) return out;
        let entries;
        try {
            entries = await readdir(dir, { withFileTypes: true });
        } catch {
            return out;
        }
        for (const entry of entries) {
            if (out.length >= WIKI_MAX_FILES) break;
            if (IGNORED_NAMES.has(entry.name)) continue;
            const full = join(dir, entry.name);
            if (entry.isDirectory()) await this.listMarkdown(full, out);
            else if (MARKDOWN.test(entry.name)) out.push(full);
        }
        return out;
    }

    private async parseFile(root: string, filePath: string): Promise<ParsedWikiPage | null> {
        try {
            const stats = await stat(filePath);
            if (!stats.isFile() || stats.size > WIKI_MAX_FILE_BYTES) return null;
            const source = await readFile(filePath, "utf-8");
            return parseWikiPage({
                pageId: toPageId(root, filePath),
                relativePath: normalizePath(relative(root, filePath)),
                source,
                mtimeMs: stats.mtimeMs,
            });
        } catch {
            return null;
        }
    }

    private watch(root: string, state: RootState): RecursiveWatchHandle {
        return watchRecursive(root, {
            ignoredNames: IGNORED_NAMES,
            windowMs: this.debounceMs,
            maxPathsPerFlush: WIKI_MAX_PATHS_PER_FLUSH,
            onFlush: (batch) => {
                if (!this.isActive(root, state)) return;
                state.rewatchAttempts = 0;
                this.enqueue(state, () => this.applyBatch(root, state, batch));
            },
            onError: (error) => {
                if (!this.isActive(root, state)) return;
                console.error(`Wiki watcher failed for ${root}:`, error);
                state.watcher = null;
                this.scheduleRewatch(root, state);
            },
        });
    }

    private scheduleRewatch(root: string, state: RootState): void {
        if (!this.isActive(root, state)) return;
        if (state.rewatchTimer) return;
        if (state.rewatchAttempts >= WIKI_REWATCH_MAX_ATTEMPTS) {
            if (this.roots.get(root) === state) this.roots.delete(root);
            return;
        }
        const delayMs = Math.min(
            WIKI_REWATCH_BASE_DELAY_MS * 2 ** state.rewatchAttempts,
            WIKI_REWATCH_MAX_DELAY_MS,
        );
        state.rewatchAttempts += 1;
        state.rewatchTimer = setTimeout(() => {
            state.rewatchTimer = null;
            this.enqueue(state, () => this.recoverWatcherAndRebuild(root, state));
        }, delayMs);
    }

    private async recoverWatcherAndRebuild(root: string, state: RootState): Promise<void> {
        if (!this.isActive(root, state)) return;
        const rootExists = await stat(root).then(
            (stats) => stats.isDirectory(),
            () => false,
        );
        if (!rootExists) {
            await this.rebuild(root, state);
            return;
        }
        // Re-attach the watcher before rebuilding so changes during the scan aren't missed.
        try {
            state.watcher = this.watch(root, state);
        } catch (error) {
            console.error(`Failed to re-attach wiki watcher for ${root}:`, error);
            this.scheduleRewatch(root, state);
            return;
        }
        if (!this.isActive(root, state)) {
            state.watcher.close();
            state.watcher = null;
            return;
        }
        await this.rebuild(root, state);
    }

    private enqueue(state: RootState, job: () => Promise<void>): void {
        const run = async () => {
            try {
                await job();
            } catch (error) {
                console.error("Wiki index update failed:", error);
            }
        };
        state.work = state.work.then(run, run);
    }

    /**
     * A markdown path re-parses alone. Any other path that turns out to be a
     * directory, or to be gone, means a rename or removal whose pages cannot
     * be followed one by one, so the root is re-listed instead.
     */
    private async applyBatch(root: string, state: RootState, batch: WatchBatch): Promise<void> {
        if (!this.isActive(root, state)) return;
        if (batch.collapsed) return this.rebuild(root, state);

        const markdown: string[] = [];
        for (const relativePath of batch.paths) {
            const filePath = join(root, relativePath);
            if (MARKDOWN.test(relativePath)) {
                markdown.push(filePath);
                continue;
            }
            const directoryOrGone = await stat(filePath).then(
                (stats) => stats.isDirectory(),
                () => true,
            );
            if (directoryOrGone) return this.rebuild(root, state);
        }
        if (markdown.length === 0) return;

        for (const filePath of markdown) {
            const page = await this.parseFile(root, filePath);
            if (page) state.parsed.set(filePath, page);
            else state.parsed.delete(filePath);
        }
        if (!this.isActive(root, state)) return;
        state.data = buildWikiGraph(root, true, [...state.parsed.values()]);
        this.onChange(state.data);
    }

    /**
     * Re-list the root and re-parse everything. A vanished root is pushed as
     * missing and forgotten, so the next `get` can index it again.
     */
    private async rebuild(root: string, state: RootState): Promise<void> {
        if (!this.isActive(root, state)) return;
        const rootExists = await stat(root).then(
            (stats) => stats.isDirectory(),
            () => false,
        );
        if (!rootExists) {
            this.disposeState(root, state);
            state.data = buildWikiGraph(root, false, []);
            this.onChange(state.data);
            return;
        }
        const files = new Set(await this.listMarkdown(root));
        for (const known of [...state.parsed.keys()]) {
            if (!files.has(known)) state.parsed.delete(known);
        }
        for (const filePath of files) {
            if (!this.isActive(root, state)) return;
            const page = await this.parseFile(root, filePath);
            if (page) state.parsed.set(filePath, page);
            else state.parsed.delete(filePath);
        }
        if (!this.isActive(root, state)) return;
        state.data = buildWikiGraph(root, true, [...state.parsed.values()]);
        this.onChange(state.data);
    }
}

export { WikiIndexService };
