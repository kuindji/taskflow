import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureGhostty } from "./fetch-ghostty";

function sha256(data: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

function plist(slices: { id: string; platform: string }[]): string {
    const libraries = slices.map(
        ({ id, platform }) =>
            `<dict><key>LibraryIdentifier</key><string>${id}</string>` +
            `<key>SupportedPlatform</key><string>${platform}</string></dict>`,
    );
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>AvailableLibraries</key><array>${libraries.join("")}</array>
<key>CFBundlePackageType</key><string>XFWK</string></dict></plist>
`;
}

// Unpacking and the plist edit use macOS tools, as every iOS build does.
describe.skipIf(process.platform !== "darwin")("ensureGhostty", () => {
    let dir = "";
    let targetDir = "";
    let zip = new Uint8Array();

    beforeEach(async () => {
        dir = mkdtempSync(join(tmpdir(), "fetch-ghostty-"));
        targetDir = join(dir, "Vendor");
        const framework = join(dir, "source", "ghostty-vt.xcframework");
        // The macOS slice sits in the middle, so an edit by position would drop the wrong one.
        const slices = [
            { id: "ios-arm64", platform: "ios" },
            { id: "macos-arm64_x86_64", platform: "macos" },
            { id: "ios-arm64-simulator", platform: "ios" },
        ];
        for (const { id } of slices) {
            mkdirSync(join(framework, id), { recursive: true });
            writeFileSync(join(framework, id, "lib.a"), id);
        }
        writeFileSync(join(framework, "Info.plist"), plist(slices));
        const zipped = Bun.spawnSync(["zip", "-qr", "../ghostty.zip", "."], {
            cwd: join(dir, "source"),
        });
        expect(zipped.exitCode).toBe(0);
        zip = new Uint8Array(await Bun.file(join(dir, "ghostty.zip")).arrayBuffer());
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    it("refuses a download with the wrong checksum and leaves no target", async () => {
        const error = await ensureGhostty({
            fetchZip: () => Promise.resolve(zip),
            sha256: "0".repeat(64),
            targetDir,
        }).catch((reason: unknown) => reason);
        expect(error).toEqual(new Error("Ghostty download has the wrong checksum"));
        expect(existsSync(targetDir)).toBe(false);
    });

    it("unpacks the framework without its macOS slice", async () => {
        const result = await ensureGhostty({
            fetchZip: () => Promise.resolve(zip),
            sha256: sha256(zip),
            targetDir,
        });
        expect(result).toBe("installed");
        const framework = join(targetDir, "ghostty-vt.xcframework");
        expect(existsSync(join(framework, "ios-arm64", "lib.a"))).toBe(true);
        expect(existsSync(join(framework, "ios-arm64-simulator", "lib.a"))).toBe(true);
        expect(existsSync(join(framework, "macos-arm64_x86_64"))).toBe(false);
        const info = readFileSync(join(framework, "Info.plist"), "utf8");
        expect(info).toContain("<string>ios-arm64</string>");
        expect(info).toContain("<string>ios-arm64-simulator</string>");
        expect(info).not.toContain("macos");
        expect(info).toContain("XFWK");
    });

    it("fetches once, and again when the checksum changes", async () => {
        let fetches = 0;
        const options = {
            fetchZip: () => {
                fetches += 1;
                return Promise.resolve(zip);
            },
            sha256: sha256(zip),
            targetDir,
        };
        await ensureGhostty(options);
        expect(await ensureGhostty(options)).toBe("present");
        expect(fetches).toBe(1);
        const error = await ensureGhostty({ ...options, sha256: "0".repeat(64) }).catch(
            (reason: unknown) => reason,
        );
        expect(error).toBeInstanceOf(Error);
        expect(fetches).toBe(2);
    });
});
