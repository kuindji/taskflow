// Ported from t3code (MIT): apps/server/src/preview/PreviewBrowser.ts at 6e8a3394 (pinned Chrome installer).
import { createHash } from "node:crypto";
import { createWriteStream, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HtmlRenderError } from "./errors";
import { openZipArchive } from "./zip-archive";

// Update the version, sizes and hashes from each chrome-headless-shell zip listed at
// https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json
// Never pin below 156.0.8078.70: the shell has no CRLSet and older SPKI blocklists trust
// compromised eMudhra intermediates (crrev.com/c/8627687).
const VERSION = "158.0.8127.88";
const ARCHIVES = {
    linux64: {
        bytes: 132_091_593,
        sha256: "63401333cc587645bfaeea7f0c90958b327d249251e23954a47f30112ca23d5b",
    },
    "linux-arm64": {
        bytes: 129_942_265,
        sha256: "9f89b7ef6574e4bbf6ddda9f17f1fab5626e93d6f7d852653232d0d3554df975",
    },
    "mac-arm64": {
        bytes: 105_060_087,
        sha256: "69320f6869c4defbbdac8b8fa83aef65dc63975e83bbd06899b75dbea5c464b3",
    },
    "mac-x64": {
        bytes: 112_314_759,
        sha256: "dc1ac31965cb2ec7794aed8c66127aceea304ae15353cd56fc4b8bde44091548",
    },
    win32: {
        bytes: 122_509_314,
        sha256: "936ad5e7f530bdd66b7261d0a2ceed76b057d429cf31b770a95fd903a7969856",
    },
    win64: {
        bytes: 127_879_225,
        sha256: "e935ea2d4633495b5e9ab7bc66bcd982806329c0ee9ecbafc1ac9596a3b34cdb",
    },
} as const;

const chromePlatform = (platform: NodeJS.Platform, arch: NodeJS.Architecture) => {
    switch (platform) {
        case "linux":
            return arch === "x64" ? "linux64" : arch === "arm64" ? "linux-arm64" : null;
        case "darwin":
            return arch === "arm64" ? "mac-arm64" : arch === "x64" ? "mac-x64" : null;
        case "win32":
            // There is no Windows arm64 build; Windows on Arm runs the x64 one under emulation.
            return arch === "ia32" ? "win32" : arch === "x64" || arch === "arm64" ? "win64" : null;
        default:
            return null;
    }
};

interface PreviewBrowserRelease {
    readonly version: string;
    readonly platform: string;
    readonly url: string;
    readonly bytes: number;
    readonly sha256: string;
}

const previewBrowserRelease = (
    platform: NodeJS.Platform,
    arch: NodeJS.Architecture,
): PreviewBrowserRelease | null => {
    const chrome = chromePlatform(platform, arch);
    return chrome === null
        ? null
        : {
              version: VERSION,
              platform: chrome,
              url: `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${chrome}/chrome-headless-shell-${chrome}.zip`,
              ...ARCHIVES[chrome],
          };
};

export interface PreviewBrowser {
    installed(): string | null;
    executable(signal?: AbortSignal): Promise<string>;
}

export function createPreviewBrowser(opts: {
    baseDir: string;
    release?: PreviewBrowserRelease | null;
    platform?: NodeJS.Platform;
    arch?: NodeJS.Architecture;
    fetch?: (url: string, init: RequestInit) => Promise<Response>;
    waitMs?: number;
}): PreviewBrowser {
    const platform = opts.platform ?? process.platform;
    const release =
        opts.release === undefined
            ? previewBrowserRelease(platform, opts.arch ?? process.arch)
            : opts.release;
    const installRoot = path.resolve(
        opts.baseDir,
        "tools",
        "chrome-headless-shell",
        release?.platform ?? `${platform}-${opts.arch ?? process.arch}`,
    );
    const executableName =
        platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
    let installing: Promise<string> | undefined;
    let downloadedBytes = 0,
        unpacking = false;
    const failure = (detail: string) =>
        new HtmlRenderError(
            "unavailable",
            `Taskflow could not install its headless browser: ${detail} Try again.`,
        );
    const installed = () => {
        if (!release) return null;
        const executable = path.join(installRoot, release.version, executableName);
        try {
            const info = statSync(executable);
            return info.isFile() && (platform === "win32" || (info.mode & 0o111) !== 0)
                ? executable
                : null;
        } catch {
            return null;
        }
    };
    async function download(release: PreviewBrowserRelease, archivePath: string) {
        const response = await (opts.fetch ?? fetch)(release.url, {
            signal: AbortSignal.timeout(15 * 60_000),
        });
        if (!response.ok || !response.body)
            throw failure("The download from storage.googleapis.com failed.");
        const length = response.headers.get("content-length");
        const encoding = response.headers.get("content-encoding")?.trim().toLowerCase();
        if (
            (!encoding || encoding === "identity") &&
            length !== null &&
            Number(length) !== release.bytes
        ) {
            await response.body.cancel();
            throw failure("The download size did not match the pinned release.");
        }
        const hash = createHash("sha256");
        const body = response.body;
        async function* chunks() {
            const reader = body.getReader();
            try {
                for (;;) {
                    const chunk = await reader.read();
                    if (chunk.done) break;
                    downloadedBytes += chunk.value.byteLength;
                    if (downloadedBytes > release.bytes)
                        throw failure("The download size was larger than the pinned release.");
                    hash.update(chunk.value);
                    yield chunk.value;
                }
            } finally {
                await reader.cancel();
                reader.releaseLock();
            }
        }
        await pipeline(
            Readable.from(chunks()),
            createWriteStream(archivePath, { flags: "wx", mode: 0o600 }),
        );
        if (downloadedBytes !== release.bytes || hash.digest("hex") !== release.sha256)
            throw failure("The download failed its size or SHA-256 check. Nothing was installed.");
    }
    async function extract(
        release: PreviewBrowserRelease,
        archivePath: string,
        destination: string,
    ) {
        const archive = await openZipArchive(archivePath);
        const unsafe = () => failure("The archive contains an unexpected or unsafe entry.");
        const root = `chrome-headless-shell-${release.platform}/`;
        let foundExecutable = false;
        try {
            await mkdir(destination);
            for (;;) {
                const entry = await archive.next();
                if (!entry) break;
                const unixMode = entry.externalFileAttributes >>> 16,
                    unixType = unixMode & 0o170000;
                const isDirectory = entry.fileName.endsWith("/");
                const relative = entry.fileName.startsWith(root)
                    ? entry.fileName.slice(root.length)
                    : null;
                const target = relative === null ? null : path.resolve(destination, relative);
                if (
                    relative === null ||
                    target === null ||
                    (relative !== "" && !target.startsWith(`${destination}${path.sep}`)) ||
                    relative.split("/").includes("..") ||
                    (unixType !== 0 && unixType !== (isDirectory ? 0o040000 : 0o100000)) ||
                    (entry.generalPurposeBitFlag & 1) !== 0 ||
                    ![0, 8].includes(entry.compressionMethod)
                )
                    throw unsafe();
                if (isDirectory) {
                    await mkdir(target, { recursive: true });
                    continue;
                }
                await mkdir(path.dirname(target), { recursive: true });
                await pipeline(
                    await archive.streamEntry(entry),
                    createWriteStream(target, { flags: "wx" }),
                );
                if (platform !== "win32" && (unixMode & 0o777) !== 0)
                    await chmod(target, unixMode & 0o777);
                if (relative === executableName) foundExecutable = true;
            }
            if (!foundExecutable)
                throw failure("The archive does not contain chrome-headless-shell.");
        } catch (error) {
            if (error instanceof HtmlRenderError) throw error;
            // yauzl rejects traversal and malformed paths before yielding an entry.
            throw failure(
                `The archive contains an unexpected or unsafe entry: ${error instanceof Error ? error.message : "could not unpack"}`,
            );
        } finally {
            await archive.close();
        }
    }
    async function install(release: PreviewBrowserRelease) {
        await mkdir(installRoot, { recursive: true });
        const staging = await mkdtemp(path.join(installRoot, ".install-"));
        try {
            const archivePath = path.join(staging, "download.zip"),
                unpacked = path.join(staging, "browser");
            await download(release, archivePath);
            unpacking = true;
            await extract(release, archivePath, unpacked);
            const destination = path.join(installRoot, release.version);
            await rm(destination, { recursive: true, force: true });
            await rename(unpacked, destination);
        } finally {
            await rm(staging, { recursive: true, force: true });
        }
        const entries = await readdir(installRoot);
        const previous = entries
            .filter((name) => name !== release.version && !name.startsWith("."))
            .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
        for (const name of entries.filter(
            (name) => name !== release.version && name !== previous,
        )) {
            try {
                const target = path.join(installRoot, name);
                if (
                    name.startsWith(".install-") &&
                    Date.now() - (await stat(target)).mtimeMs < 60 * 60_000
                )
                    continue;
                await rm(target, { recursive: true, force: true });
            } catch {
                /* Old versions are best-effort cleanup, as in the source installer. */
            }
        }
        return path.join(installRoot, release.version, executableName);
    }
    return {
        installed,
        async executable(signal) {
            signal?.throwIfAborted();
            if (!release)
                throw new HtmlRenderError(
                    "unavailable",
                    "Taskflow's headless browser is not supported on this platform.",
                );
            const existing = installed();
            if (existing) return existing;
            if (!installing) {
                downloadedBytes = 0;
                unpacking = false;
                installing = install(release)
                    .catch((error: unknown) => {
                        throw error instanceof HtmlRenderError
                            ? error
                            : failure(
                                  error instanceof Error ? error.message : "The install stopped.",
                              );
                    })
                    .finally(() => {
                        installing = undefined;
                    });
            }
            const pending = installing;
            let cleanup = () => {};
            try {
                return await new Promise<string>((resolve, reject) => {
                    const onAbort = () =>
                        reject(
                            signal?.reason instanceof Error ? signal.reason : new Error("Aborted"),
                        );
                    const timer = setTimeout(
                        () =>
                            reject(
                                new HtmlRenderError(
                                    "unavailable",
                                    `Taskflow is installing its headless browser (${unpacking ? "unpacking" : `${Math.round(downloadedBytes / 1_000_000)} of ${Math.round(release.bytes / 1_000_000)} MB downloaded`}). Try again in a minute.`,
                                ),
                            ),
                        Math.min(opts.waitMs ?? 45_000, 45_000),
                    );
                    signal?.addEventListener("abort", onAbort, { once: true });
                    pending.then(resolve, reject);
                    cleanup = () => {
                        clearTimeout(timer);
                        signal?.removeEventListener("abort", onAbort);
                    };
                });
            } finally {
                cleanup();
            }
        },
    };
}
