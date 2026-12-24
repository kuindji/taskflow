// Downloads the iOS slices of the official libghostty-vt release for the taskflow-terminal
// module. The framework is git-ignored, so this runs before every native build.
//
// Usage: bun scripts/fetch-ghostty.ts
//
// Ported from pingdotgg/t3code@9b5a8d8c6ef00f06512358235f32dc091738a057,
// apps/mobile/modules/t3-terminal/scripts/vendor-libghostty-vt-ios.sh.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GHOSTTY_URL =
    "https://release.files.ghostty.org/libghostty-vt/1.0.2/ghostty-vt-1.0.2.xcframework.zip";
const GHOSTTY_SHA256 = "15477209ce86ad1c944f217e925c84acf796ecc51aba7a935aaa1a7769890bd6";
const VENDOR_DIR = join(import.meta.dir, "../modules/taskflow-terminal/ios/Vendor");
const FRAMEWORK = "ghostty-vt.xcframework";

interface XcframeworkInfo {
    AvailableLibraries: { LibraryIdentifier: string; SupportedPlatform: string }[];
}

async function exec(cmd: string[]): Promise<string> {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
    ]);
    if (code !== 0) throw new Error(`${cmd[0]} exited with ${code}: ${stderr.trim()}`);
    return stdout;
}

/** An xcframework that lists a slice it doesn't have fails to build, so Info.plist follows. */
async function dropMacosSlice(framework: string): Promise<void> {
    const plist = join(framework, "Info.plist");
    const info = JSON.parse(
        await exec(["plutil", "-convert", "json", "-o", "-", plist]),
    ) as XcframeworkInfo;
    const isMacos = (library: { SupportedPlatform: string }) =>
        library.SupportedPlatform === "macos";
    for (const library of info.AvailableLibraries.filter(isMacos)) {
        await rm(join(framework, library.LibraryIdentifier), { recursive: true });
    }
    info.AvailableLibraries = info.AvailableLibraries.filter((library) => !isMacos(library));
    await Bun.write(plist, JSON.stringify(info));
    await exec(["plutil", "-convert", "xml1", plist]);
}

/** Leaves the framework in `targetDir`. Does nothing when that download is already there. */
export async function ensureGhostty(options: {
    fetchZip(): Promise<Uint8Array>;
    sha256: string;
    targetDir: string;
}): Promise<"present" | "installed"> {
    const { sha256, targetDir } = options;
    // Written last, so an interrupted run starts over.
    const marker = Bun.file(join(targetDir, "checksum"));
    if ((await marker.exists()) && (await marker.text()) === sha256) return "present";

    const zip = await options.fetchZip();
    if (new Bun.CryptoHasher("sha256").update(zip).digest("hex") !== sha256) {
        throw new Error("Ghostty download has the wrong checksum");
    }
    const scratch = await mkdtemp(join(tmpdir(), "ghostty-"));
    try {
        const archive = join(scratch, "ghostty.zip");
        await Bun.write(archive, zip);
        await rm(targetDir, { recursive: true, force: true });
        await mkdir(targetDir, { recursive: true });
        await exec(["unzip", "-q", archive, `${FRAMEWORK}/*`, "-d", targetDir]);
        await dropMacosSlice(join(targetDir, FRAMEWORK));
        await Bun.write(marker, sha256);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
    return "installed";
}

export async function fetchGhostty(): Promise<void> {
    const result = await ensureGhostty({
        fetchZip: async () => {
            console.log(`Downloading ${GHOSTTY_URL}`);
            const response = await fetch(GHOSTTY_URL);
            if (!response.ok) throw new Error(`Ghostty download failed: HTTP ${response.status}`);
            return new Uint8Array(await response.arrayBuffer());
        },
        sha256: GHOSTTY_SHA256,
        targetDir: VENDOR_DIR,
    });
    if (result === "installed") console.log(`Installed ${FRAMEWORK} in ${VENDOR_DIR}`);
}

if (import.meta.main) await fetchGhostty();
