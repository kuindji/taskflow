// Renders the mobile tab bar's icons (28 pt template images) from BearingKind's Pen drawings.
// Needs `rsvg-convert` (brew install librsvg).
//
// Usage: bun scripts/sync-tab-icons.ts [<bearingkind-main>]
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const TAB_ICONS = {
    projects: "tasktray/folder",
    limits: "tasktray/gauge",
    settings: "settings",
};
const POINTS = 28;

const from =
    process.argv[2] ?? process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
const output = resolve(import.meta.dir, "../packages/mobile/modules/taskflow-tab-bar/ios/icons");

for (const [tab, drawing] of Object.entries(TAB_ICONS)) {
    const source = join(resolve(from), "assets/baby-sleep-tracker/icons", `${drawing}.svg`);
    for (const scale of [2, 3]) {
        const size = String(POINTS * scale);
        const png = join(output, `taskflow-tab-${tab}@${scale}x.png`);
        const run = Bun.spawnSync(["rsvg-convert", "-w", size, "-h", size, source, "-o", png], {
            stderr: "inherit",
        });
        if (!run.success) throw new Error(`rsvg-convert failed for ${source}`);
    }
}
