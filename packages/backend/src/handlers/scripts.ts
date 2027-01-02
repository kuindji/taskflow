import { access, readFile } from "fs/promises";
import { join } from "path";
import { MSG } from "@taskflow/shared";
import type { ScriptsListPayload, PackageManager } from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { TaskStore } from "../services/task-store";
import { assertWorkspacePath } from "../utils/path-validation";

async function fileExists(filePath: string): Promise<boolean> {
    try {
        await access(filePath);
        return true;
    } catch {
        return false;
    }
}

async function detectPackageManager(dir: string): Promise<PackageManager> {
    if ((await fileExists(join(dir, "bun.lockb"))) || (await fileExists(join(dir, "bun.lock")))) {
        return "bun";
    }
    if (await fileExists(join(dir, "yarn.lock"))) {
        return "yarn";
    }
    return "npm";
}

async function readScripts(dir: string): Promise<Record<string, string>> {
    const pkgPath = join(dir, "package.json");
    try {
        const raw = await readFile(pkgPath, "utf-8");
        const pkg = JSON.parse(raw) as { scripts?: Record<string, string> };
        return pkg.scripts ?? {};
    } catch {
        return {};
    }
}

export function registerScriptsHandlers(router: Router, taskStore?: TaskStore): void {
    router.register(MSG.SCRIPTS_LIST, async (payload) => {
        const { path } = payload as ScriptsListPayload;
        const resolved = taskStore ? await assertWorkspacePath(taskStore, path) : path;
        const [scripts, packageManager] = await Promise.all([
            readScripts(resolved),
            detectPackageManager(resolved),
        ]);
        return {
            scripts,
            packageManager,
        };
    });
}
