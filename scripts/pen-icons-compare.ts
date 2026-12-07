// Writes pen-icons-compare.html: every icon pen-icons/vite draws for the UI (PLUGIN_ICONS), as BearingKind drew it
// for Taskflow and as the plugin draws it with packages/ui/pen-icons.config.ts, at the sizes the UI renders, on
// light and dark backgrounds. For judging whether the plugin's icons look the same as the synced ones.
// Run: bun scripts/pen-icons-compare.ts [--from <bearingkind-main>] [--out <file>]
import { homedir } from "node:os";
import { join, resolve } from "node:path";
// pen-icons is a dependency of the UI package, not of the workspace root
import {
    drawIcon,
    drawRequestFor,
    reprefixIds,
} from "../packages/ui/node_modules/pen-icons/dist/index.js";
import { loadConfig, openPack } from "../packages/ui/node_modules/pen-icons/dist/node.js";
import { PLUGIN_ICONS } from "../packages/ui/src/components/pen-icons/plugin-icons";
import { svgInner } from "./pen-icons/transform";

let from = process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
let out = resolve(import.meta.dir, "../pen-icons-compare.html");
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const value = args[index + 1];
    if ((arg === "--from" || arg === "--out") && value && !value.startsWith("--")) {
        if (arg === "--from") from = value;
        else out = resolve(value);
        index++;
    } else {
        throw new Error(
            "Usage: bun scripts/pen-icons-compare.ts [--from <bearingkind-main>] [--out <file>]",
        );
    }
}

/** The px sizes the UI renders Pen icons at (h-2 to h-5 classes, and h-8 for the schedules empty state). */
const SIZES = [8, 10, 12, 14, 16, 20, 32] as const;
const BANDS = [
    { name: "light", background: "#eff1f5", ink: "#4c4f69" },
    { name: "dark", background: "#1e1e2e", ink: "#cdd6f4" },
] as const;
const FOLDERS = ["taskflow", "journal", ""] as const;

const uiDir = resolve(import.meta.dir, "../packages/ui");
const loaded = await loadConfig(uiDir);
const { config, baseDir } = loaded;
const customDir = config.customDir;
const packs = {
    lucide: await openPack("lucide", { baseDir }),
    custom: await openPack(
        "custom",
        customDir === undefined ? { baseDir } : { baseDir, customDir },
    ),
};

async function todaysDrawing(name: string): Promise<string> {
    for (const folder of FOLDERS) {
        const file = Bun.file(
            join(resolve(from), "assets/baby-sleep-tracker/icons", folder, `${name}.svg`),
        );
        if (await file.exists()) return svgInner(await file.text(), name);
    }
    throw new Error(`No BearingKind drawing named ${name} under ${from}`);
}

const svg = (body: string, size: number) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none">${body}</svg>`;

const rows: string[] = [];
for (const [name, [pack, icon]] of Object.entries(PLUGIN_ICONS)) {
    const source = await packs[pack].read(icon);
    const drawn = drawIcon(drawRequestFor(config, pack, icon, source));
    const drawing = drawn.drawings.at(-1);
    if (drawing === undefined) throw new Error(`No drawing for ${pack}/${icon}`);
    const today = await todaysDrawing(name);
    const cells = BANDS.map((band) => {
        const pair = (body: (id: string) => string) =>
            SIZES.map((size) => svg(body(`${name}-${band.name}-${size}`), size)).join("");
        const big = (body: (id: string) => string, what: string) =>
            svg(body(`${name}-${band.name}-${what}-48`), 48);
        const todays = (id: string) => today.replaceAll("__PEN__", `t-${id}`);
        const plugin = (id: string) => reprefixIds(drawing.body, drawing.idPrefix, `p-${id}`);
        return `<td class="band" style="background:${band.background};color:${band.ink}">
<div class="pair"><span class="tag">today</span>${pair(todays)}${big(todays, "t")}</div>
<div class="pair"><span class="tag">plugin</span>${pair(plugin)}${big(plugin, "p")}</div></td>`;
    });
    rows.push(
        `<tr><th><b>${name}</b><br><small>${pack}/${icon}</small></th>${cells.join("")}</tr>`,
    );
}

await Bun.write(
    out,
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Taskflow Pen icons: today and pen-icons/vite</title>
<style>
body { font: 13px system-ui, sans-serif; margin: 16px; background: #fff; color: #222; }
table { border-collapse: collapse; }
th { text-align: left; padding: 6px 12px 6px 0; vertical-align: middle; font-weight: normal; }
td.band { padding: 6px 12px; }
.pair { display: flex; align-items: center; gap: 10px; margin: 4px 0; }
.tag { width: 44px; font-size: 11px; opacity: 0.7; }
small { opacity: 0.6; }
</style></head><body>
<h1>Taskflow Pen icons: today and pen-icons/vite</h1>
<p>Seed <code>${config.seed}</code>, style <code>${config.style.name}</code>. Sizes ${SIZES.join(", ")} px and 48 px.
Each row: the drawing synced from BearingKind today, then the plugin's drawing.</p>
<table><thead><tr><th>Icon</th><th>Light</th><th>Dark</th></tr></thead><tbody>
${rows.join("\n")}
</tbody></table></body></html>
`,
);
console.log(`Wrote ${out} (${rows.length} icons)`);
