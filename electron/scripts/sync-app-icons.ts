// Copies Taskflow's app and menu bar icons from BearingKind (assets/taskflow/, drawn by
// assets/baby-sleep-tracker/icons/source/taskflow-app-icon.ts) into build/ and renders the app icon's rasters:
// icon.png (1024, Linux), icon.icns (macOS, via iconutil) and icon.ico (Windows, PNG frames). build.ts rasterizes
// menubar-icon.svg itself. Needs macOS for iconutil.
// Run: bun electron/scripts/sync-app-icons.ts [--from <bearingkind-main>]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { icoFile, icoFrames } from "./app-icons/ico";

let from = process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
    const next = args[index + 1];
    if (args[index] === "--from" && next !== undefined && !next.startsWith("--")) {
        from = next;
        index++;
    } else {
        throw new Error(
            "Usage: bun electron/scripts/sync-app-icons.ts [--from <bearingkind-main>]",
        );
    }
}

if (process.platform !== "darwin") {
    console.error(
        "sync-app-icons needs macOS: icon.icns is written with iconutil. Nothing was changed.",
    );
    process.exit(1);
}

const source = join(resolve(from), "assets/taskflow");
const build = resolve(import.meta.dir, "../build");

/** The app icon's SVG is a 120-unit square with no pixel size: render it at the density that makes it `size` px. */
const APP_UNITS = 120;
const appSvg = readFileSync(join(source, "app-icon.svg"));
const render = (size: number): Promise<Buffer> =>
    sharp(appSvg, { density: (72 * size) / APP_UNITS })
        .resize(size, size)
        .png()
        .toBuffer();

const ICONSET = [16, 32, 128, 256, 512];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

copyFileSync(join(source, "app-icon.svg"), join(build, "icon.svg"));
copyFileSync(join(source, "menubar-icon.svg"), join(build, "menubar-icon.svg"));

writeFileSync(join(build, "icon.png"), await render(1024));

const scratch = mkdtempSync(join(tmpdir(), "taskflow-icon-"));
const iconset = join(scratch, "icon.iconset");
try {
    mkdirSync(iconset);
    for (const size of ICONSET) {
        writeFileSync(
            join(iconset, `icon_${String(size)}x${String(size)}.png`),
            await render(size),
        );
        writeFileSync(
            join(iconset, `icon_${String(size)}x${String(size)}@2x.png`),
            await render(size * 2),
        );
    }
    execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(build, "icon.icns")], {
        stdio: "pipe",
    });
} finally {
    rmSync(scratch, { recursive: true, force: true });
}

const frames = await Promise.all(
    ICO_SIZES.map(async (size) => ({ size, png: await render(size) })),
);
writeFileSync(join(build, "icon.ico"), icoFile(frames));

// Check what was written, read back from disk.
const png = await sharp(join(build, "icon.png")).metadata();
if (png.width !== 1024 || png.height !== 1024 || !png.hasAlpha) {
    throw new Error(
        `icon.png is ${String(png.width)}×${String(png.height)}, alpha ${String(png.hasAlpha)}`,
    );
}
const written = icoFrames(readFileSync(join(build, "icon.ico")));
const sizes = written.map((frame) => frame.size);
if (sizes.join() !== ICO_SIZES.join()) throw new Error(`icon.ico frames are ${sizes.join(", ")}`);
for (const frame of written) {
    const meta = await sharp(frame.png).metadata();
    if (meta.format !== "png" || meta.width !== frame.size || meta.height !== frame.size) {
        throw new Error(
            `icon.ico's ${String(frame.size)} px frame decodes as ${meta.format} ${String(meta.width)}×${String(meta.height)}`,
        );
    }
}

console.log(
    `Synced app icons from ${source}: icon.svg, menubar-icon.svg, icon.png, icon.icns, icon.ico`,
);
