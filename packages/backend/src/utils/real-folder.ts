import { realpathSync } from "fs";
import { resolve } from "path";

/** One spelling per folder, the one its processes get from the system as their working directory. */
export function realFolder(path: string): string {
    try {
        return realpathSync.native(path);
    } catch {
        return resolve(path);
    }
}
