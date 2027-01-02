import type { FileReadResponse } from "@taskflow/shared";
import { read } from "fs";
import { realpath } from "fs/promises";
import { resolve } from "path";
import { promisify } from "util";
import { config } from "../config";
import { assertRepoFilePath, assertWorkspacePath } from "../utils/path-validation";
import { readFilePreview } from "./file-preview";
import { openMediaFile } from "./media/open-media-file";
import { isRefusedWindowsPath } from "./media/path-rules";
import { isCheckablePath } from "./sdk/workspace-guard";
import type { TaskStore } from "./task-store";

const readFd = promisify(read);

/** Only regular files inside both this chat's directory and a registered workspace. */
export async function readChatFile(
    store: TaskStore,
    cwd: string,
    path: string,
): Promise<FileReadResponse> {
    if (!isCheckablePath(path) || (process.platform === "win32" && isRefusedWindowsPath(path))) {
        throw new Error("File unavailable");
    }
    try {
        const root = await realpath(cwd);
        const canonical = await assertWorkspacePath(store, resolve(root, path));
        await assertRepoFilePath(root, canonical);
        const result = await readFilePreview(canonical, {
            maxBytes: 512 * 1024,
            async open(file) {
                const handle = await openMediaFile(file, { canonical }, [
                    config.baseDir,
                    config.dataDir,
                    "/dev",
                    "/proc",
                ]);
                if (!handle) throw new Error("File unavailable");
                return {
                    size: async () => handle.size,
                    read: async (buffer) =>
                        (await readFd(handle.fd, buffer, 0, buffer.length, null)).bytesRead,
                    close: handle.close,
                };
            },
        });
        return result.state ? result : { content: result.content };
    } catch {
        throw new Error("File unavailable");
    }
}
