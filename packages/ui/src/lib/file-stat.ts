import { MSG } from "@taskflow/shared";
import type { FileStatResponse } from "@taskflow/shared";
import { sendRequest } from "@/lib/connection-registry";
import { registerBackendReset } from "@/stores/store-reset";

interface CachedStat {
    exists: boolean;
    isDirectory: boolean;
    ts: number;
}

/**
 * Per machine, then by absolute path: two machines holding one repository at
 * one path would otherwise answer for each other.
 */
const fileStatCache = new Map<string, Map<string, CachedStat>>();
const STAT_CACHE_TTL_MS = 10_000;

registerBackendReset("file-stat-cache", (backendId) => {
    fileStatCache.delete(backendId);
});

async function cachedFileStat(
    backendId: string | null,
    absolutePath: string,
): Promise<{ exists: boolean; isDirectory: boolean }> {
    if (!backendId) return { exists: false, isDirectory: false };
    let stats = fileStatCache.get(backendId);
    if (!stats) {
        stats = new Map();
        fileStatCache.set(backendId, stats);
    }
    const cached = stats.get(absolutePath);
    if (cached && Date.now() - cached.ts < STAT_CACHE_TTL_MS) {
        return cached;
    }
    try {
        const result = await sendRequest<FileStatResponse>(backendId, MSG.FILE_STAT, {
            path: absolutePath,
        });
        // A detach while this was in flight dropped the machine's entries.
        if (fileStatCache.get(backendId) === stats) {
            stats.set(absolutePath, { ...result, ts: Date.now() });
        }
        return result;
    } catch {
        return { exists: false, isDirectory: false };
    }
}

export { cachedFileStat };
