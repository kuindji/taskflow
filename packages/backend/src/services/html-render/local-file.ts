import { read } from "fs";
import { realpath } from "fs/promises";
import { isAbsolute } from "path";
import { promisify } from "util";
import { openMediaFile } from "../media/open-media-file";
import { isHomePath, isRefusedWindowsPath } from "../media/path-rules";
const readFd = promisify(read);
export type LocalFileRefusal = "not_found" | "too_large" | "not_regular";
export async function readLocalFile(
    path: string,
    opts: { forbiddenRoots: readonly string[]; maxBytes: number },
): Promise<
    { ok: true; canonical: string; bytes: Uint8Array } | { ok: false; reason: LocalFileRefusal }
> {
    if (
        !isAbsolute(path) ||
        isHomePath(path, true) ||
        isRefusedWindowsPath(path) ||
        path.includes("\0")
    )
        return { ok: false, reason: "not_found" };
    const canonical = await realpath(path).catch(() => null);
    if (canonical === null) return { ok: false, reason: "not_found" };
    const file = await openMediaFile(canonical, { canonical }, [...opts.forbiddenRoots]);
    if (!file) return { ok: false, reason: "not_found" };
    try {
        if (file.nlink !== 1) return { ok: false, reason: "not_regular" };
        if (file.size > opts.maxBytes) return { ok: false, reason: "too_large" };
        const bytes = new Uint8Array(file.size);
        let offset = 0;
        while (offset < bytes.length) {
            const { bytesRead } = await readFd(
                file.fd,
                bytes,
                offset,
                bytes.length - offset,
                offset,
            );
            if (!bytesRead) return { ok: false, reason: "not_found" };
            offset += bytesRead;
        }
        return { ok: true, canonical, bytes };
    } catch {
        return { ok: false, reason: "not_found" };
    } finally {
        await file.close();
    }
}
