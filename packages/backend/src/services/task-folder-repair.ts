import { readFile, readdir, stat, unlink } from "fs/promises";
import { join } from "path";
import { isJsonParseError, isMissingFileError } from "./task-store-helpers";
import { isMacOsFileProviderPath } from "./write-file-atomic";

/** What `writeFileAtomic` leaves behind where its temp file can't be renamed or deleted. */
const LEFTOVER = /^([\w-]+\.json)\.\d+\.[0-9a-f]{8}\.tmp$/;
/** A younger temp file may belong to a write another instance is doing right now. */
const MIN_AGE_MS = 10 * 60 * 1000;
/** The rule as `ls -le` prints it for a folder: its position, and the user it is for. */
const DENY_DELETE_RULE = /^ (\d+): (user:\S+) deny delete,file_inherit,only_inherit$/m;
/** Keeps the argument list of one `chmod` well below the system limit. */
const CHMOD_BATCH = 500;

async function run(command: string[]): Promise<string> {
    const proc = Bun.spawn(command, { stdio: ["ignore", "pipe", "ignore"] });
    const output = await new Response(proc.stdout).text();
    await proc.exited;
    return output;
}

/**
 * Lifts the rule that macOS keeps on a folder that was once in Dropbox: nothing
 * in it can be deleted or replaced. Other access rules stay.
 */
async function allowDeletion(dir: string): Promise<void> {
    const rule = DENY_DELETE_RULE.exec(await run(["/bin/ls", "-lde", dir]));
    if (!rule) return;
    const [, position, user] = rule;
    // The folder last: until then the next start sees the rule and tries again.
    // Twice for the files, as one created meanwhile still gets the rule.
    await allowFileDeletion(dir, user);
    await run(["/bin/chmod", "-a#", position, dir]);
    await allowFileDeletion(dir, user);
}

async function allowFileDeletion(dir: string, user: string): Promise<void> {
    // Not links: `chmod` would change what they point to.
    const files = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile());
    const paths = files.map((file) => join(dir, file.name));
    for (let start = 0; start < paths.length; start += CHMOD_BATCH) {
        // It skips files without the rule.
        const batch = paths.slice(start, start + CHMOD_BATCH);
        await run(["/bin/chmod", "-a", `${user} deny delete`, ...batch]);
    }
}

async function isCompleteJson(path: string): Promise<boolean> {
    try {
        JSON.parse(await readFile(path, "utf-8"));
        return true;
    } catch (error) {
        if (isMissingFileError(error) || isJsonParseError(error)) return false;
        throw error;
    }
}

/**
 * Makes writes to `dir` atomic again where an old Dropbox rule prevents it, and
 * deletes the temp files they left behind: with one more per write, each listing
 * gets slower. Returns how many it deleted.
 */
export async function repairTaskFolder(dir: string, now = Date.now()): Promise<number> {
    // There the rule belongs to the cloud storage, and no temp files are written.
    if (isMacOsFileProviderPath(dir)) return 0;
    if (process.platform === "darwin") await allowDeletion(dir);

    const leftovers = new Map<string, string[]>();
    for (const file of await readdir(dir)) {
        const target = LEFTOVER.exec(file)?.[1];
        if (target) leftovers.set(target, [...(leftovers.get(target) ?? []), file]);
    }
    let removed = 0;
    for (const [target, files] of leftovers) {
        // A crash can tear a file that is overwritten in place. A leftover may
        // then be the only complete copy.
        if (!(await isCompleteJson(join(dir, target)))) continue;
        for (const file of files) {
            const path = join(dir, file);
            try {
                if (now - (await stat(path)).mtimeMs < MIN_AGE_MS) continue;
                await unlink(path);
                removed++;
            } catch (error) {
                // Another instance is cleaning up, too.
                if (!isMissingFileError(error)) throw error;
            }
        }
    }
    return removed;
}
