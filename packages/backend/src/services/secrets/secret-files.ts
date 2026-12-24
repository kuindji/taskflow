import { randomBytes } from "crypto";
import { chmod, mkdir, readdir, rename, stat, unlink, writeFile } from "fs/promises";
import { basename, dirname, join, resolve } from "path";
import { isWindows } from "../platform";

const HOUR_MS = 60 * 60 * 1000;
const LIFETIME_MS = 24 * HOUR_MS;
const FILE_NAME = /^[0-9a-f]{32}(\.partial)?$/;

/** The owner's answers to `request_secret`, each in a file only their account can read. */
export interface SecretFiles {
    /** One file per entry; on any failure none is left behind. Returns absolute paths by key. */
    save(values: Record<string, string>): Promise<Record<string, string>>;
    exist(paths: string[]): Promise<boolean>;
    remove(paths: string[]): Promise<void>;
    /** Deletes the files older than 24 hours. Returns how many. */
    sweep(): Promise<number>;
    /** Sweeps now and every hour. Returns the stop function. */
    start(): () => void;
}

/** False when the file was already gone. */
async function deleteFile(path: string): Promise<boolean> {
    try {
        await unlink(path);
        return true;
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
        throw error;
    }
}

export function createSecretFiles(deps: { dir: string; now?: () => number }): SecretFiles {
    const dir = resolve(deps.dir);
    const now = deps.now ?? Date.now;

    const isOwn = (path: string): boolean =>
        dirname(resolve(path)) === dir && FILE_NAME.test(basename(path));

    async function prepareDir(): Promise<void> {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        if (!isWindows()) await chmod(dir, 0o700);
        // The owner's config folder may be a repository: no `git add .` may pick up a key.
        await writeFile(join(dir, ".gitignore"), "*\n", { flag: "wx" }).catch((error: unknown) => {
            if (error instanceof Error && "code" in error && error.code === "EEXIST") return;
            throw error;
        });
    }

    async function save(values: Record<string, string>): Promise<Record<string, string>> {
        await prepareDir();
        const written: string[] = [];
        const paths: [string, string][] = [];
        try {
            for (const [key, value] of Object.entries(values)) {
                const path = join(dir, randomBytes(16).toString("hex"));
                const partial = `${path}.partial`;
                written.push(partial, path);
                await writeFile(partial, value, { flag: "wx", mode: 0o600 });
                await rename(partial, path);
                paths.push([key, path]);
            }
        } catch (error) {
            await Promise.allSettled(written.map(deleteFile));
            throw error;
        }
        return Object.fromEntries(paths);
    }

    async function exist(paths: string[]): Promise<boolean> {
        const found = await Promise.all(
            paths.map(
                async (path) =>
                    isOwn(path) &&
                    (await stat(path).then(
                        (info) => info.isFile(),
                        () => false,
                    )),
            ),
        );
        return found.every(Boolean);
    }

    async function remove(paths: string[]): Promise<void> {
        await Promise.all(paths.filter(isOwn).map(deleteFile));
    }

    async function sweep(): Promise<number> {
        const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
            throw error;
        });
        let removed = 0;
        for (const entry of entries) {
            if (!entry.isFile() || !FILE_NAME.test(entry.name)) continue;
            const path = join(dir, entry.name);
            // Several backends share the folder, so a file can be gone by now.
            const info = await stat(path).catch(() => null);
            if (!info || now() - info.mtimeMs <= LIFETIME_MS) continue;
            if (await deleteFile(path)) removed += 1;
        }
        return removed;
    }

    function start(): () => void {
        const run = () => {
            sweep().catch((error: unknown) => {
                console.warn("[secrets] Could not delete old files:", error);
            });
        };
        run();
        const timer = setInterval(run, HOUR_MS);
        timer.unref();
        return () => {
            clearInterval(timer);
        };
    }

    return { save, exist, remove, sweep, start };
}
