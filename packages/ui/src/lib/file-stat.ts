import { MSG, RequestRefusedError } from "@taskflow/shared";
import type { FileStatResponse } from "@taskflow/shared";
import { sendRequest } from "@/lib/connection-registry";
import { registerBackendReset } from "@/stores/store-reset";

interface CachedStat {
    result: Promise<FileStatResponse>;
    ts: number;
}

/**
 * Per machine, then by absolute path: two machines holding one repository at
 * one path would otherwise answer for each other.
 */
const fileStatCache = new Map<string, Map<string, CachedStat>>();
const STAT_CACHE_TTL_MS = 10_000;
const NOT_FOUND: FileStatResponse = { exists: false, isDirectory: false };

registerBackendReset("file-stat-cache", (backendId) => {
    fileStatCache.delete(backendId);
});

/** A path the machine refuses to look at doesn't exist either. */
function cachedFileStat(backendId: string | null, absolutePath: string): Promise<FileStatResponse> {
    if (!backendId) return Promise.resolve(NOT_FOUND);
    const stats = fileStatCache.get(backendId) ?? new Map<string, CachedStat>();
    fileStatCache.set(backendId, stats);
    const cached = stats.get(absolutePath);
    if (cached && Date.now() - cached.ts < STAT_CACHE_TTL_MS) return cached.result;

    const result = sendRequest<FileStatResponse>(backendId, MSG.FILE_STAT, {
        path: absolutePath,
    }).catch((error: unknown) => {
        // A lost connection says nothing about the file: ask again next time.
        if (!(error instanceof RequestRefusedError) && stats.get(absolutePath) === entry) {
            stats.delete(absolutePath);
        }
        return NOT_FOUND;
    });
    const entry: CachedStat = { result, ts: Date.now() };
    stats.set(absolutePath, entry);
    return result;
}

export { cachedFileStat };
