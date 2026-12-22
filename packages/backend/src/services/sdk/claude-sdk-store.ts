import { createHash, randomUUID } from "crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "fs/promises";
import { join } from "path";
import { pathToFileURL } from "url";
import { promisify } from "util";
import { gunzip } from "zlib";
import { query } from "@anthropic-ai/claude-agent-sdk";
import backendPackage from "../../../package.json";
import { acquireFileMutationLock } from "../file-mutation-lock";
import { writeJsonAtomic } from "../write-file-atomic";
import type { ClaudeQueryFn } from "./claude-driver";

const PACKAGE_URL = "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk";
/** SDK `0.3.N` is made for Claude Code `2.1.N`. The driver is written against this line. */
const SDK_LINE = "0.3";
const CLI_LINE = "2.1";
const LOOKUP_TIMEOUT_MS = 8_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const DEFAULT_LIMITS = { tarball: 20_000_000, unpacked: 100_000_000, module: 10_000_000 };
const MODULE_FILE = "sdk.mjs";
/** What is kept of the package. */
const KEPT_FILES = [MODULE_FILE, "package.json", "LICENSE.md"];
/** Written beside them: the checksum every load compares. */
const RECORD_FILE = "taskflow.json";
const TEMP_PREFIX = ".tmp-";
const TEMP_MAX_AGE_MS = 24 * 60 * 60_000;

interface ClaudeSdk {
    version: string;
    builtIn: boolean;
    query: ClaudeQueryFn;
}

/** Runs Claude sessions on the SDK made for the installed CLI, downloaded from npm. */
interface ClaudeSdkStore {
    /** Loads this instance's recorded choice; built-in on any problem or when the CLI version is unknown. */
    init(cliVersion: string | null): Promise<void>;
    /** Never waits for a download. */
    active(): ClaudeSdk;
    builtIn(): ClaudeSdk;
    /** Finds, downloads and activates the match. Resolves when the newest wish is handled; never throws. */
    follow(cliVersion: string): Promise<void>;
    /** Leaves that version at once and for good. Never throws. */
    markBad(version: string): Promise<void>;
    setUseBuiltIn(value: boolean): void;
    /** Returns its removal. */
    onActiveChanged(listener: () => void): () => void;
}

interface ClaudeSdkStoreDeps {
    /** Shared by every backend on this machine. */
    dir: string;
    /** Each instance records its own choice. */
    instanceId: string;
    builtInVersion?: string;
    fetch?: (
        url: string,
        init: { signal: AbortSignal; redirect: "error"; headers?: Record<string, string> },
    ) => Promise<Response>;
    log?: (message: string, error: unknown) => void;
    lookupTimeoutMs?: number;
    /** In bytes. */
    limits?: Partial<typeof DEFAULT_LIMITS>;
}

/** What the store should come to. Replaced as a whole, so a change shows by identity. */
interface Wish {
    cliVersion: string | null;
    useBuiltIn: boolean;
    /** False until the first `follow`: a start only restores what is on disk. */
    online: boolean;
}

interface Choice {
    active: string | null;
    previous: string | null;
}

interface Release {
    version: string;
    /** What the manifest says the SDK is made for. */
    claudeCodeVersion: string;
    tarball: string;
    integrity: string;
}

/** `broken` folders are of no use and can go. */
type LoadResult = ClaudeSdk | "missing" | "broken";

function field(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

/** N of `<line>.N`; null for other lines, prereleases and anything else. */
function patchOf(version: unknown, line: string): number | null {
    if (typeof version !== "string" || !version.startsWith(`${line}.`)) return null;
    const patch = version.slice(line.length + 1);
    return /^\d{1,9}$/.test(patch) ? Number(patch) : null;
}

function isMissing(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function sha512(bytes: Uint8Array): string {
    return createHash("sha512").update(bytes).digest("base64");
}

function hasQuery(module: unknown): module is { query: ClaudeQueryFn } {
    return typeof field(module, "query") === "function";
}

/** The body, given up as soon as it passes `limit` bytes. */
async function readLimited(response: Response, limit: number): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > limit) throw new Error(`The download is larger than ${limit} bytes`);
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}

function createClaudeSdkStore(deps: ClaudeSdkStoreDeps): ClaudeSdkStore {
    const {
        dir,
        builtInVersion = backendPackage.dependencies["@anthropic-ai/claude-agent-sdk"],
        fetch: request = fetch,
        log = (message, error) => console.error(`[claude-sdk] ${message}:`, error),
        lookupTimeoutMs = LOOKUP_TIMEOUT_MS,
    } = deps;
    const limits = { ...DEFAULT_LIMITS, ...deps.limits };
    const stateFile = join(dir, `state-${deps.instanceId}.json`);
    const badFile = join(dir, "bad.json");
    /** The floor. Without one, in another line, nothing is followed. */
    const builtInPatch = patchOf(builtInVersion, SDK_LINE) ?? Infinity;

    const builtIn: ClaudeSdk = { version: builtInVersion, builtIn: true, query };
    let current = builtIn;
    /** Loaded already, so that a bad version can be left at once. */
    let previous = builtIn;
    /** Those of every backend, as last read, and our own. */
    const bad = new Set<string>();
    /** Good downloads this process could not import. It would get the same failure again. */
    const unloadable = new Set<string>();
    /** The CLI patch a version is made for, where its number says less than its manifest. */
    const madeFor = new Map<string, number>();
    const listeners = new Set<() => void>();

    let wish: Wish = { cliVersion: null, useBuiltIn: false, online: false };
    let changed = new AbortController();
    let worker: Promise<void> | null = null;

    /** A followed version sessions may run on now. */
    function isUsable(version: string, { cliVersion }: Wish): boolean {
        const patch = patchOf(version, SDK_LINE);
        const cliPatch = patchOf(cliVersion, CLI_LINE);
        return (
            patch !== null &&
            cliPatch !== null &&
            patch > builtInPatch &&
            patch <= cliPatch &&
            (madeFor.get(version) ?? patch) <= cliPatch &&
            !bad.has(version) &&
            !unloadable.has(version)
        );
    }

    function switchTo(sdk: ClaudeSdk): void {
        if (sdk.version === current.version) return;
        current = sdk;
        for (const listener of listeners) {
            try {
                listener();
            } catch (error) {
                log("A listener failed", error);
            }
        }
    }

    /** Switches in the same turn as it checks, so nothing outdated gets in. */
    function activate(sdk: ClaudeSdk, handled: Wish): void {
        if (wish !== handled || handled.useBuiltIn || !isUsable(sdk.version, handled)) return;
        if (!current.builtIn && current.version !== sdk.version) previous = current;
        switchTo(sdk);
    }

    /** Leaves an active version that may not be used any more. */
    function leaveUnusable(): void {
        if (current.builtIn || isUsable(current.version, wish)) return;
        switchTo(isUsable(previous.version, wish) ? previous : builtIn);
    }

    async function withLock<T>(run: () => Promise<T>): Promise<T> {
        await mkdir(dir, { recursive: true });
        const unlock = await acquireFileMutationLock(join(dir, "store"));
        try {
            return await run();
        } finally {
            await unlock();
        }
    }

    async function addBadFromFile(): Promise<void> {
        let raw: string;
        try {
            raw = await readFile(badFile, "utf-8");
        } catch (error) {
            if (isMissing(error)) return;
            throw error;
        }
        try {
            const versions = field(JSON.parse(raw), "versions");
            if (!Array.isArray(versions)) return;
            for (const version of versions) if (typeof version === "string") bad.add(version);
        } catch (error) {
            log("Could not read the list of bad versions", error);
        }
    }

    /** Another backend may have marked the active version, or the one we would go back to. */
    async function readBad(): Promise<void> {
        try {
            await addBadFromFile();
        } finally {
            leaveUnusable();
        }
    }

    /** Throws when there is a file that can't be read. */
    async function readChoice(file: string): Promise<Choice> {
        let state: unknown;
        try {
            state = JSON.parse(await readFile(file, "utf-8"));
        } catch (error) {
            if (isMissing(error)) return { active: null, previous: null };
            throw error;
        }
        const versionAt = (key: string) => {
            const version = field(state, key);
            return typeof version === "string" && patchOf(version, SDK_LINE) !== null
                ? version
                : null;
        };
        return { active: versionAt("active"), previous: versionAt("previous") };
    }

    async function readOwnChoice(): Promise<Choice> {
        return readChoice(stateFile).catch((error: unknown) => {
            log("Could not read the recorded SDK", error);
            return { active: null, previous: null };
        });
    }

    async function load(version: string): Promise<LoadResult> {
        const folder = join(dir, version);
        const file = join(folder, MODULE_FILE);
        try {
            const record: unknown = JSON.parse(await readFile(join(folder, RECORD_FILE), "utf-8"));
            const cliPatch = patchOf(field(record, "claudeCodeVersion"), CLI_LINE);
            if (cliPatch !== null) madeFor.set(version, cliPatch);
            if (field(record, "sha512") !== sha512(await readFile(file))) {
                log(`SDK ${version} was changed on disk`, folder);
                return "broken";
            }
        } catch (error) {
            const isGone = isMissing(error) && !(await stat(folder).catch(() => null));
            if (!isGone) log(`Could not read SDK ${version}`, error);
            return isGone ? "missing" : "broken";
        }
        try {
            const module: unknown = await import(pathToFileURL(file).href);
            if (!hasQuery(module)) throw new Error("It has no query function");
            return { version, builtIn: false, query: module.query };
        } catch (error) {
            log(`Could not load SDK ${version}`, error);
            unloadable.add(version);
            return "broken";
        }
    }

    /** Only under the lock: another backend may be putting the folder in place. */
    async function loadOrRemove(version: string): Promise<ClaudeSdk | null> {
        const sdk = await load(version);
        if (sdk === "broken") await rm(join(dir, version), { recursive: true, force: true });
        return typeof sdk === "string" ? null : sdk;
    }

    async function restore(version: string | null, handled: Wish): Promise<ClaudeSdk | null> {
        if (version === null || !isUsable(version, handled)) return null;
        const sdk = await load(version);
        if (sdk === "broken") return withLock(() => loadOrRemove(version));
        return sdk === "missing" ? null : sdk;
    }

    async function restoreChoice(handled: Wish): Promise<void> {
        const choice = await readOwnChoice();
        const active = await restore(choice.active, handled);
        const older = await restore(choice.previous, handled);
        if (older) previous = older;
        // Another backend may have marked one while they loaded.
        await readBad();
        for (const sdk of [active, older]) {
            if (sdk && isUsable(sdk.version, handled)) return activate(sdk, handled);
        }
    }

    /** null: there is no such thing. */
    async function lookup(
        path: string,
        signal: AbortSignal,
        headers?: Record<string, string>,
    ): Promise<unknown> {
        const url = `${PACKAGE_URL}${path}`;
        const response = await request(url, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(lookupTimeoutMs)]),
            redirect: "error",
            ...(headers ? { headers } : {}),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`${url} answered ${response.status}`);
        return response.json();
    }

    /** null when it can't be used. */
    async function findRelease(version: string, signal: AbortSignal): Promise<Release | null> {
        const manifest = await lookup(`/${version}`, signal);
        const claudeCodeVersion = field(manifest, "claudeCodeVersion");
        const cliPatch = patchOf(claudeCodeVersion, CLI_LINE);
        const dist = field(manifest, "dist");
        const tarball = field(dist, "tarball");
        const integrity = field(dist, "integrity");
        if (field(manifest, "version") !== version || cliPatch === null) return null;
        if (typeof claudeCodeVersion !== "string") return null;
        if (typeof tarball !== "string" || typeof integrity !== "string") return null;
        madeFor.set(version, cliPatch);
        return { version, claudeCodeVersion, tarball, integrity };
    }

    /** Better matches than the active SDK, best first: the exact one, then the nearest below it. */
    async function* findMatches(
        cliPatch: number,
        handled: Wish,
        signal: AbortSignal,
    ): AsyncGenerator<Release> {
        const exact = `${SDK_LINE}.${cliPatch}`;
        if (isUsable(exact, handled)) {
            const release = await findRelease(exact, signal);
            if (release?.claudeCodeVersion === handled.cliVersion) yield release;
        }
        const listed = await lookup("", signal, {
            // The short form; the full one is many times larger.
            Accept: "application/vnd.npm.install-v1+json",
        });
        const versions = Object.keys(field(listed, "versions") ?? {})
            .filter((version) => version !== exact)
            .sort((a, b) => Bun.semver.order(b, a));
        for (const version of versions) {
            if (version === current.version) return;
            if (!isUsable(version, handled)) continue;
            const release = await findRelease(version, signal);
            if (release && isUsable(version, handled)) yield release;
        }
    }

    async function download({ tarball, integrity }: Release, signal: AbortSignal) {
        const { protocol, host } = new URL(tarball);
        if (protocol !== "https:" || host !== new URL(PACKAGE_URL).host) {
            throw new Error(`Refused to download from ${tarball}`);
        }
        const response = await request(tarball, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
            redirect: "error",
        });
        if (!response.ok) throw new Error(`${tarball} answered ${response.status}`);
        const bytes = await readLimited(response, limits.tarball);
        if (!integrity.split(/\s+/).includes(`sha512-${sha512(bytes)}`)) {
            throw new Error(`The checksum of ${tarball} is wrong`);
        }
        return bytes;
    }

    /** Writes the files we keep, by our own names, into `folder`. */
    async function unpack(
        tarball: Uint8Array,
        claudeCodeVersion: string,
        folder: string,
    ): Promise<void> {
        const tar = await promisify(gunzip)(tarball, { maxOutputLength: limits.unpacked });
        const files = await new Bun.Archive(tar).files();
        await mkdir(folder, { recursive: true });
        for (const name of KEPT_FILES) {
            const file = files.get(`package/${name}`);
            if (!file) {
                if (name === MODULE_FILE) throw new Error(`The package has no ${name}`);
                continue;
            }
            const bytes = await file.bytes();
            if (name === MODULE_FILE) {
                if (bytes.byteLength > limits.module) throw new Error(`${name} is too large`);
                await writeFile(
                    join(folder, RECORD_FILE),
                    JSON.stringify({ sha512: sha512(bytes), claudeCodeVersion }),
                );
            }
            await writeFile(join(folder, name), bytes);
        }
    }

    /** Removes versions no instance names, and what broken-off downloads left. */
    async function cleanUp(): Promise<void> {
        const names = await readdir(dir);
        const states = names.filter((name) => /^state-.+\.json$/.test(name));
        const choices = await Promise.all(states.map((name) => readChoice(join(dir, name))));
        const kept = new Set(choices.flatMap((choice) => [choice.active, choice.previous]));
        for (const name of names) {
            const folder = join(dir, name);
            const isUnused = patchOf(name, SDK_LINE) !== null && !kept.has(name);
            const isLeftover =
                name.startsWith(TEMP_PREFIX) &&
                Date.now() - (await stat(folder)).mtimeMs > TEMP_MAX_AGE_MS;
            if (isUnused || isLeftover) await rm(folder, { recursive: true, force: true });
        }
    }

    /**
     * Records and activates a version that is on disk, or in `unpacked`. False when it is
     * not there or can't be loaded.
     */
    function adopt(version: string, handled: Wish, unpacked?: string): Promise<boolean> {
        return withLock(async () => {
            await readBad();
            if (wish !== handled || !isUsable(version, handled)) return false;
            let sdk = await loadOrRemove(version);
            if (!sdk && unpacked) {
                await rename(unpacked, join(dir, version));
                sdk = await loadOrRemove(version);
            }
            if (!sdk || wish !== handled || !isUsable(version, handled)) return false;
            const before = await readOwnChoice();
            // Ours first: after a downgrade the record still names the newer one.
            const loaded = [current, previous].filter((each) => !each.builtIn);
            const known = [...loaded.map((each) => each.version), before.active, before.previous];
            const choice: Choice = {
                active: version,
                previous:
                    known.find((each) => each !== null && each !== version && !bad.has(each)) ??
                    null,
            };
            await writeJsonAtomic(stateFile, choice);
            activate(sdk, handled);
            await cleanUp().catch((error: unknown) => log("Could not clean up", error));
            return true;
        });
    }

    async function fetchAndAdopt(
        release: Release,
        handled: Wish,
        signal: AbortSignal,
    ): Promise<boolean> {
        if (await adopt(release.version, handled)) return true;
        if (wish !== handled || !isUsable(release.version, handled)) return false;
        const tarball = await download(release, signal);
        const folder = join(dir, `${TEMP_PREFIX}${randomUUID()}`);
        try {
            await unpack(tarball, release.claudeCodeVersion, folder);
            return await adopt(release.version, handled, folder);
        } finally {
            await rm(folder, { recursive: true, force: true });
        }
    }

    async function fulfil(handled: Wish, signal: AbortSignal): Promise<void> {
        const cliPatch = patchOf(handled.cliVersion, CLI_LINE);
        await readBad();
        if (handled.useBuiltIn || cliPatch === null || cliPatch <= builtInPatch) return;
        const exact = `${SDK_LINE}.${cliPatch}`;
        // After a downgrade the recorded one can be better than the active one.
        if (current.version !== exact) await restoreChoice(handled);
        if (!handled.online || current.version === exact) return;
        // It may be on disk already, and npm out of reach.
        if (await adopt(exact, handled)) return;
        for await (const release of findMatches(cliPatch, handled, signal)) {
            if ((await fetchAndAdopt(release, handled, signal)) || wish !== handled) return;
        }
    }

    async function work(): Promise<void> {
        for (;;) {
            const handled = wish;
            try {
                await fulfil(handled, changed.signal);
            } catch (error) {
                if (wish === handled) {
                    log(`Could not follow Claude ${handled.cliVersion}`, error);
                }
            }
            if (wish === handled) {
                // In the same turn: a wish that comes later must start a new worker.
                worker = null;
                return;
            }
        }
    }

    /** One worker handles the newest wish; what it did for an older one is broken off. */
    async function want(change: Partial<Wish>): Promise<void> {
        const next = { ...wish, ...change };
        if (
            next.cliVersion !== wish.cliVersion ||
            next.useBuiltIn !== wish.useBuiltIn ||
            next.online !== wish.online
        ) {
            wish = next;
            // The worker may be waiting for the lock. It looks for what to go back to.
            if (!current.builtIn && !isUsable(current.version, wish)) switchTo(builtIn);
            changed.abort();
            changed = new AbortController();
        }
        worker ??= work();
        await worker;
    }

    return {
        init: (cliVersion) => want({ cliVersion }),
        active: () => current,
        builtIn: () => builtIn,
        follow: (cliVersion) => want({ cliVersion, online: true }),
        async markBad(version) {
            bad.add(version);
            leaveUnusable();
            try {
                // Not only under the lock, which can take long.
                await readBad();
                await withLock(async () => {
                    await readBad();
                    await writeJsonAtomic(badFile, { versions: [...bad].sort() });
                });
            } catch (error) {
                log(`Could not record that SDK ${version} is bad`, error);
            }
        },
        setUseBuiltIn(value) {
            if (value === wish.useBuiltIn) return;
            if (value) switchTo(builtIn);
            // With no CLI version yet there is nothing to look for: `init` is still to come.
            void want({ useBuiltIn: value, online: wish.online || wish.cliVersion !== null });
        },
        onActiveChanged(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

export { createClaudeSdkStore };
export type { ClaudeSdkStore };
