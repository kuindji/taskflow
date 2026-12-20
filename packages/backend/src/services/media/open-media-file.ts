import { close, constants, fstat, open } from "fs";
import { lstat, realpath } from "fs/promises";
import { resolve, sep } from "path";
import { promisify } from "util";

const openFd = promisify(open);
const fstatFd = promisify(fstat);
const closeFd = promisify(close);

export interface OpenedMedia {
    fd: number;
    size: number;
    mtimeMs: number;
    dev: number;
    ino: number;
    nlink: number;
    /** Idempotent. The caller owns the fd and must close it on every path. */
    close(): Promise<void>;
}

/** File claims pin the inode seen at mint time; store claims pin the store's own path. */
type MediaFileExpectation = { dev: number; ino: number } | { canonical: string };

// Windows has neither flag; there the realpath re-check below is what refuses a link.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

async function canonicalOrNull(path: string): Promise<string | null> {
    try {
        return await realpath(path);
    } catch {
        return null;
    }
}

function isInside(path: string, root: string): boolean {
    if (path === root) return true;
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return path.startsWith(prefix);
}

/** Whether a canonical path lies in (or is) one of the roots, compared canonically. */
export async function isForbidden(canonical: string, forbiddenRoots: string[]): Promise<boolean> {
    for (const root of forbiddenRoots) {
        const canonicalRoot = (await canonicalOrNull(root)) ?? resolve(root);
        if (isInside(canonical, canonicalRoot)) return true;
    }
    return false;
}

/**
 * The one descriptor read path for media: canonicalise, check roots, open
 * without following a final link, require a regular file, compare its identity
 * to the claim, and re-check the canonical path after opening. `path` must
 * already be canonical: a path that reaches its file through a symlink (final
 * or ancestor) is refused. Store claims pass no forbidden roots, since the
 * store itself lives under the data dir. Null on any failure, with the fd
 * closed.
 */
export async function openMediaFile(
    path: string,
    expect: MediaFileExpectation,
    forbiddenRoots: string[],
): Promise<OpenedMedia | null> {
    const canonical = await canonicalOrNull(path);
    if (canonical === null || canonical !== path) return null;
    if ("canonical" in expect && canonical !== expect.canonical) return null;
    if (await isForbidden(canonical, forbiddenRoots)) return null;

    let fd: number;
    try {
        fd = await openFd(canonical, OPEN_FLAGS);
    } catch {
        return null;
    }
    let closed = false;
    const closeOnce = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await closeFd(fd);
    };

    try {
        const info = await fstatFd(fd);
        if (!info.isFile()) {
            await closeOnce();
            return null;
        }
        const expected =
            "canonical" in expect ? await lstat(expect.canonical).catch(() => null) : expect;
        if (expected === null || expected.dev !== info.dev || expected.ino !== info.ino) {
            await closeOnce();
            return null;
        }
        if ((await canonicalOrNull(path)) !== canonical) {
            await closeOnce();
            return null;
        }
        return {
            fd,
            size: info.size,
            mtimeMs: info.mtimeMs,
            dev: info.dev,
            ino: info.ino,
            nlink: info.nlink,
            close: closeOnce,
        };
    } catch {
        await closeOnce();
        return null;
    }
}
