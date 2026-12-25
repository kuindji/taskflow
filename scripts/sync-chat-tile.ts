// Copies the tile behind chats from BearingKind's drawing: one WebP for the desktop's CSS and the
// phone's images. Black strokes on transparency; the apps tint it with the theme's accent.
// Needs `rsvg-convert` and `cwebp` (brew install librsvg webp).
//
// Usage: bun scripts/sync-chat-tile.ts [<bearingkind-main>]
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** One repeat on screen. The drawing itself is 640 units wide. */
const POINTS = 384;

const from =
    process.argv[2] ?? process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
const source = join(resolve(from), "assets/taskflow/background/tile.svg");
const packages = resolve(import.meta.dir, "../packages");
const desktop = join(packages, "ui/src/assets/chat-tile.webp");
const phone = join(packages, "mobile/modules/taskflow-tile-background/ios/images");

function run(...command: string[]): void {
    if (!Bun.which(command[0])) throw new Error(`${command[0]} is not installed`);
    const { success } = Bun.spawnSync(command, { stderr: "inherit" });
    if (!success) throw new Error(`${command[0]} failed for ${source}`);
}

function render(scale: number, png: string): void {
    const size = String(POINTS * scale);
    run("rsvg-convert", "-w", size, "-h", size, source, "-o", png);
}

if (!(await Bun.file(source).exists())) throw new Error(`No drawing at ${source}`);
await mkdir(dirname(desktop), { recursive: true });
await mkdir(phone, { recursive: true });

for (const scale of [2, 3]) render(scale, join(phone, `taskflow-chat-tile@${scale}x.png`));

const temp = await mkdtemp(join(tmpdir(), "chat-tile-"));
try {
    const png = join(temp, "tile.png");
    render(2, png);
    run("cwebp", "-quiet", "-q", "55", "-alpha_q", "60", png, "-o", desktop);
} finally {
    await rm(temp, { recursive: true, force: true });
}
