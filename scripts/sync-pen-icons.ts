import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { PEN_ICON_MANIFEST } from "./pen-icons/manifest";
import { MOBILE_PEN_ICON_MANIFEST } from "./pen-icons/mobile-manifest";
import {
    mobilePenSourcesModule,
    penSourcesModule,
    svgInner,
    svgMobile,
} from "./pen-icons/transform";

type SyncTarget = "desktop" | "mobile" | "all";

const USAGE =
    "Usage: bun scripts/sync-pen-icons.ts [--target desktop|mobile|all] [--from <bearingkind-main>] [--check]";

let from = process.env.BEARINGKIND_ROOT ?? join(homedir(), "Projects/BearingKind/main");
let target: SyncTarget = "desktop";
let check = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--check") {
        check = true;
    } else if (arg === "--from" && args[index + 1] && !args[index + 1].startsWith("--")) {
        from = args[++index];
    } else if (arg === "--target" && args[index + 1] && !args[index + 1].startsWith("--")) {
        const value = args[++index];
        if (value !== "desktop" && value !== "mobile" && value !== "all") {
            throw new Error(USAGE);
        }
        target = value;
    } else {
        throw new Error(USAGE);
    }
}

async function syncOne(opts: {
    label: string;
    manifest: readonly { name: string; folder: "" | "journal" | "taskflow" }[];
    transform: (svg: string, id: string) => string;
    emit: (entries: readonly { name: string; source: string }[]) => string;
    output: string;
    remediation: string;
}): Promise<void> {
    const entries = [];
    for (const { name, folder } of opts.manifest) {
        const path = join(resolve(from), "assets/baby-sleep-tracker/icons", folder, `${name}.svg`);
        const file = Bun.file(path);
        if (!(await file.exists())) throw new Error(`Missing Pen icon: ${path}`);
        entries.push({ name, source: opts.transform(await file.text(), name) });
    }

    const generated = opts.emit(entries);
    if (check) {
        if (
            !(await Bun.file(opts.output).exists()) ||
            (await Bun.file(opts.output).text()) !== generated
        ) {
            console.error(
                `${opts.label} Pen icon sources are out of date. Run ${opts.remediation}`,
            );
            process.exit(1);
        }
    } else {
        await mkdir(dirname(opts.output), { recursive: true });
        await Bun.write(opts.output, generated);
    }
}

if (target === "desktop" || target === "all") {
    await syncOne({
        label: "Desktop",
        manifest: PEN_ICON_MANIFEST,
        transform: svgInner,
        emit: penSourcesModule,
        output: resolve(
            import.meta.dir,
            "../packages/ui/src/components/pen-icons/sources.generated.ts",
        ),
        remediation: "bun scripts/sync-pen-icons.ts",
    });
}

if (target === "mobile" || target === "all") {
    await syncOne({
        label: "Mobile",
        manifest: MOBILE_PEN_ICON_MANIFEST,
        transform: svgMobile,
        emit: mobilePenSourcesModule,
        output: resolve(import.meta.dir, "../packages/mobile/src/ui/pen-icons.generated.ts"),
        remediation: "bun scripts/sync-pen-icons.ts --target mobile",
    });
}
