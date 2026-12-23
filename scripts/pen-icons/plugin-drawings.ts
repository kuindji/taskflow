import { resolve } from "node:path";
// pen-icons is a dependency of the UI package, not of the workspace root
import {
    drawIcon,
    drawRequestFor,
    reprefixIds,
} from "../../packages/ui/node_modules/pen-icons/dist/index.js";
import { loadConfig, openPack } from "../../packages/ui/node_modules/pen-icons/dist/node.js";
import { PLUGIN_ICONS } from "../../packages/ui/src/components/pen-icons/plugin-icons";

export type PluginIconName = keyof typeof PLUGIN_ICONS;

/** Draws the UI's plugin icons (PLUGIN_ICONS) as pen-icons/vite does, with the UI's config. */
export async function openPluginDrawings() {
    const { config, baseDir } = await loadConfig(resolve(import.meta.dir, "../../packages/ui"));
    const { customDir } = config;
    const packs = {
        lucide: await openPack("lucide", { baseDir }),
        custom: await openPack(
            "custom",
            customDir === undefined ? { baseDir } : { baseDir, customDir },
        ),
    };
    return {
        config,
        /** The icon's SVG body, by the prefix its ids get. */
        async draw(name: PluginIconName): Promise<(idPrefix: string) => string> {
            const [pack, icon] = PLUGIN_ICONS[name];
            const source = await packs[pack].read(icon);
            const drawing = drawIcon(drawRequestFor(config, pack, icon, source)).drawings.at(-1);
            if (drawing === undefined) throw new Error(`No drawing for ${pack}/${icon}`);
            return (idPrefix) => reprefixIds(drawing.body, drawing.idPrefix, idPrefix);
        },
    };
}
