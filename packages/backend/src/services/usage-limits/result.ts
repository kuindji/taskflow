import type { UsageLimitWeekly } from "@taskflow/shared";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import type { UsageReadResult } from "./types";

const WEEK_MINUTES = 7 * 24 * 60;

const READ_FAILED: UsageReadResult = { status: "failed", message: "Couldn't read limits" };

/** The unset or epoch reset time that some agents report means "none". */
function isoOrNull(epochMs: number): string | null {
    const date = new Date(epochMs);
    return epochMs > 0 && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

/** Null when the percentage isn't a number, which makes the whole read a failed one. */
function weeklyLimit(
    usedPercent: unknown,
    resetsAtMs: number,
    windowMinutes = WEEK_MINUTES,
): UsageLimitWeekly | null {
    if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) return null;
    return {
        usedPercent: Math.min(Math.max(usedPercent, 0), 100),
        resetsAt: isoOrNull(resetsAtMs),
        windowMinutes,
    };
}

/** "max" → "Max". */
function planLabel(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const name = value.trim().replace(/_/g, " ");
    return name && name !== "unknown" ? name[0].toUpperCase() + name.slice(1) : null;
}

/** Runs an agent in its own empty folder, so that no project settings or files apply. */
async function withEmptyFolder<T>(run: (folder: string) => Promise<T>): Promise<T> {
    const folder = await mkdtemp(join(tmpdir(), "taskflow-limits-"));
    try {
        return await run(folder);
    } finally {
        await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
}

export { READ_FAILED, WEEK_MINUTES, planLabel, weeklyLimit, withEmptyFolder };
