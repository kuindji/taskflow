import { MSG } from "@taskflow/shared";
import type {
    FileTreePayload,
    FileListDirPayload,
    FileReadPayload,
    FileWatchPayload,
    FileUnwatchPayload,
    FileWritePayload,
    FileWriteResponse,
    FileStatPayload,
    FileRenamePayload,
    FilePathPayload,
    FileMkdirPayload,
    WsEvent,
} from "@taskflow/shared";
import type { Router } from "../ws/router";
import type { FileWatcher } from "../services/file-watcher";
import type { TaskStore } from "../services/task-store";
import type { ChangeTracker } from "../services/change-tracker";
import { readFile, writeFile, stat as fsStat, lstat, rename, rm, mkdir } from "fs/promises";
import type { Stats } from "fs";
import { basename, dirname } from "path";
import { isUtf8 } from "buffer";
import {
    assertMutableWorkspaceEntry,
    assertMutableWorkspacePath,
    assertWorkspacePath,
} from "../utils/path-validation";
import { contentHash, readFilePreview } from "../services/file-preview";
import { KeyedQueue } from "../services/keyed-queue";
import { getKnownEditor } from "../services/editor-detector";
import { resolveEditorCommand } from "../services/editor-resolver";

const NAME_TAKEN = "A file or folder with that name already exists";

async function readExisting(path: string): Promise<Buffer> {
    try {
        return await readFile(path);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return Buffer.alloc(0);
        throw error;
    }
}

/** `newPath` is `oldPath` spelled differently (case, Unicode form) on a volume that ignores it. */
async function isSameEntryRespelled(oldPath: string, newPath: string, existing: Stats) {
    const source = await lstat(oldPath).catch(() => null);
    const foldName = (path: string) => basename(path).normalize("NFC").toLowerCase();
    return (
        source !== null &&
        source.dev === existing.dev &&
        source.ino === existing.ino &&
        dirname(oldPath) === dirname(newPath) &&
        foldName(oldPath) === foldName(newPath)
    );
}

interface FileHandlerDeps {
    router: Router;
    fileWatcher: FileWatcher;
    taskStore: TaskStore;
    broadcast: (event: WsEvent) => void;
    changeTracker?: ChangeTracker;
    resolveEditor?: typeof resolveEditorCommand;
    spawnEditor?: (command: string, args: string[]) => void;
}

export function registerFileHandlers(deps: FileHandlerDeps): void {
    const { router, fileWatcher, taskStore, broadcast, changeTracker } = deps;
    const resolveEditor = deps.resolveEditor ?? resolveEditorCommand;
    const fileWrites = new KeyedQueue();
    const spawnEditor =
        deps.spawnEditor ??
        ((command: string, args: string[]) => {
            Bun.spawn([command, ...args], { stdio: ["ignore", "ignore", "ignore"] });
        });

    router.register(MSG.FILE_TREE, async (payload) => {
        const { path } = payload as FileTreePayload;
        const workspacePath = await assertWorkspacePath(taskStore, path);
        const { tree, gitignorePatterns } = await fileWatcher.buildTree(workspacePath);
        return { tree, gitignorePatterns };
    });

    router.register(MSG.FILE_LIST_DIR, async (payload) => {
        const { path } = payload as FileListDirPayload;
        const workspacePath = await assertWorkspacePath(taskStore, path);
        const { entries, gitignorePatterns } = await fileWatcher.listDir(workspacePath);
        return { entries, gitignorePatterns };
    });

    router.register(MSG.FILE_READ, async (payload) => {
        const { path } = payload as FileReadPayload;
        const workspacePath = await assertWorkspacePath(taskStore, path);
        return readFilePreview(workspacePath);
    });

    router.register(MSG.FILE_WRITE, async (payload): Promise<FileWriteResponse> => {
        const { path, content, expected } = payload as FileWritePayload;
        const workspacePath = await assertMutableWorkspacePath(taskStore, path);
        // One at a time per file: two writes naming the same `expected` must
        // not both see it on disk.
        return fileWrites.run(workspacePath, async () => {
            const existing = await readExisting(workspacePath);
            if (expected !== undefined && contentHash(existing) !== expected) {
                return { success: false, conflict: true };
            }
            // The editor received this file decoded as UTF-8 with every invalid
            // byte turned into U+FFFD; writing that back would destroy them all.
            if (!isUtf8(existing)) {
                throw new Error("The file is not UTF-8 text; saving it here would corrupt it");
            }
            const bytes = Buffer.from(content, "utf-8");
            await writeFile(workspacePath, bytes);
            return { success: true, hash: contentHash(bytes) };
        });
    });

    router.register(MSG.FILE_CREATE, async (payload) => {
        const { path } = payload as FilePathPayload;
        const workspacePath = await assertMutableWorkspacePath(taskStore, path);
        try {
            // Exclusive: the name may have been taken by the time this lands.
            await writeFile(workspacePath, "", { flag: "wx" });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST")
                throw new Error(NAME_TAKEN, { cause: error });
            throw error;
        }
        return { success: true };
    });

    router.register(MSG.FILE_WATCH, async (payload, ctx) => {
        const { path } = payload as FileWatchPayload;
        const workspacePath = await assertWorkspacePath(taskStore, path);
        await fileWatcher.watch(workspacePath, ctx.clientId, (event) => {
            broadcast({ type: MSG.FILE_CHANGED, payload: event });
            changeTracker?.onFileChanged(event.path);
        });
        return { success: true };
    });

    router.register(MSG.FILE_UNWATCH, async (payload, ctx) => {
        const { path } = payload as FileUnwatchPayload;
        const workspacePath = await assertWorkspacePath(taskStore, path);
        await fileWatcher.release(workspacePath, ctx.clientId);
        return { success: true };
    });

    router.register(MSG.FILE_STAT, async (payload) => {
        const { path } = payload as FileStatPayload;
        const workspacePath = await assertWorkspacePath(taskStore, path);
        try {
            const stats = await fsStat(workspacePath);
            return { exists: true, isDirectory: stats.isDirectory() };
        } catch {
            return { exists: false, isDirectory: false };
        }
    });

    router.register(MSG.FILE_RENAME, async (payload) => {
        const { oldPath, newPath } = payload as FileRenamePayload;
        const resolvedOld = await assertMutableWorkspaceEntry(taskStore, oldPath);
        // The name as typed: resolving it would give back the existing spelling
        // on a case-insensitive volume, and a case-only rename would do nothing.
        const resolvedNew = await assertMutableWorkspaceEntry(taskStore, newPath);
        const existing = await lstat(resolvedNew).catch(() => null);
        if (existing && !(await isSameEntryRespelled(resolvedOld, resolvedNew, existing))) {
            throw new Error(NAME_TAKEN);
        }
        await rename(resolvedOld, resolvedNew);
        return { success: true };
    });

    router.register(MSG.FILE_DELETE_FILE, async (payload) => {
        const { path } = payload as FilePathPayload;
        const resolvedPath = await assertMutableWorkspaceEntry(taskStore, path);
        await rm(resolvedPath, { recursive: true });
        return { success: true };
    });

    router.register(MSG.FILE_OPEN_EXTERNAL, async (payload) => {
        const { path } = payload as FilePathPayload;
        const resolvedPath = await assertWorkspacePath(taskStore, path);
        const editor = process.env.EDITOR || "code";
        const command = await resolveEditor(
            getKnownEditor(editor) ?? { id: editor, name: editor, command: editor },
        );
        if (!command) {
            throw new Error(`Editor "${editor}" not found`);
        }
        spawnEditor(command, [resolvedPath]);
        return { success: true };
    });

    router.register(MSG.FILE_REVEAL, async (payload) => {
        const { path } = payload as FilePathPayload;
        const resolvedPath = await assertWorkspacePath(taskStore, path);
        Bun.spawn(["open", "-R", resolvedPath], {
            stdio: ["ignore", "ignore", "ignore"],
        });
        return { success: true };
    });

    router.register(MSG.FILE_MKDIR, async (payload) => {
        const { path } = payload as FileMkdirPayload;
        const resolvedPath = await assertMutableWorkspacePath(taskStore, path);
        try {
            await fsStat(resolvedPath);
            throw new Error(NAME_TAKEN);
        } catch (e) {
            if (e instanceof Error && e.message === NAME_TAKEN) throw e;
        }
        await mkdir(resolvedPath, { recursive: true });
        return { success: true };
    });
}
