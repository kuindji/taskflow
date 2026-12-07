import { defineConfig } from "pen-icons";
import { PLUGIN_ICONS } from "./src/components/pen-icons/plugin-icons";

const listed = (pack: "lucide" | "custom") =>
    Object.values(PLUGIN_ICONS)
        .filter(([p]) => p === pack)
        .map(([, icon]) => icon);

export default defineConfig({
    seed: "taskflow",
    icons: { lucide: listed("lucide"), custom: listed("custom") },
    // pin-off.svg is Lucide's pin.svg: the unpinned state is the pinned pin without hatching
    custom: { dir: "./pen-icons-custom" },
    // hatching as the synced drawings had it
    overrides: {
        "custom/pin-off": { hatch: "none" },
        "lucide/columns-2": { hatch: "none" },
        "lucide/file-code": { hatch: "none" },
        "lucide/file-plus": { hatch: "none" },
        "lucide/file-text": { hatch: "none" },
        "lucide/square-terminal": { hatch: "none" },
    },
    types: "src/pen-icons.d.ts",
});
