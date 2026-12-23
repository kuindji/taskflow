// Renders the mobile tab bar's icons (28 pt template images) from BearingKind's Pen drawings, and
// from the UI's plugin icons where BearingKind has none.
// Needs `rsvg-convert` (brew install librsvg).
//
// Usage: bun scripts/sync-tab-icons.ts [<bearingkind-main>]
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openPluginDrawings, type PluginIconName } from "./pen-icons/plugin-drawings";

const PACK_ICONS = {
    projects: "tasktray/folder",
    limits: "tasktray/gauge",
    settings: "settings",
};
const PLUGIN_TAB_ICONS: Record<string, PluginIconName> = { attention: "attention" };
const POINTS = 28;

const from =
    process.argv[2] ?? process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
const output = resolve(import.meta.dir, "../packages/mobile/modules/taskflow-tab-bar/ios/icons");

function render(tab: string, source: string): void {
    for (const scale of [2, 3]) {
        const size = String(POINTS * scale);
        const png = join(output, `taskflow-tab-${tab}@${scale}x.png`);
        const run = Bun.spawnSync(["rsvg-convert", "-w", size, "-h", size, source, "-o", png], {
            stderr: "inherit",
        });
        if (!run.success) throw new Error(`rsvg-convert failed for ${source}`);
    }
}

for (const [tab, drawing] of Object.entries(PACK_ICONS)) {
    render(tab, join(resolve(from), "assets/baby-sleep-tracker/icons", `${drawing}.svg`));
}

const { draw } = await openPluginDrawings();
const temp = await mkdtemp(join(tmpdir(), "tab-icons-"));
try {
    for (const [tab, icon] of Object.entries(PLUGIN_TAB_ICONS)) {
        const source = join(temp, `${tab}.svg`);
        const body = (await draw(icon))(`tab-${tab}-`);
        await writeFile(
            source,
            `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${body}</svg>`,
        );
        render(tab, source);
    }
} finally {
    await rm(temp, { recursive: true, force: true });
}
