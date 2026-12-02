import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { PEN_ICON_MANIFEST } from "./pen-icons/manifest";
import { penSourcesModule, svgInner } from "./pen-icons/transform";

let from = process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
let check = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--check") {
        check = true;
    } else if (arg === "--from" && args[index + 1] && !args[index + 1].startsWith("--")) {
        from = args[++index];
    } else {
        throw new Error(
            "Usage: bun scripts/sync-pen-icons.ts [--from <bearingkind-main>] [--check]",
        );
    }
}

const entries = [];
for (const { name, folder } of PEN_ICON_MANIFEST) {
    const path = join(resolve(from), "assets/baby-sleep-tracker/icons", folder, `${name}.svg`);
    const file = Bun.file(path);
    if (!(await file.exists())) throw new Error(`Missing Pen icon: ${path}`);
    entries.push({ name, source: svgInner(await file.text(), name) });
}

const output = resolve(
    import.meta.dir,
    "../packages/ui/src/components/pen-icons/sources.generated.ts",
);
const generated = penSourcesModule(entries);
if (check) {
    if (!(await Bun.file(output).exists()) || (await Bun.file(output).text()) !== generated) {
        console.error("Pen icon sources are out of date. Run bun scripts/sync-pen-icons.ts");
        process.exit(1);
    }
} else {
    await mkdir(dirname(output), { recursive: true });
    await Bun.write(output, generated);
}
