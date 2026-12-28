import type { AgentAccount } from "../types/agent";
import type { UsageLimitAccount, UsageLimitWeekly } from "../types/usage-limits";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export type UsageBand = "normal" | "warning" | "critical";

export interface UsageDayMarker {
    /** Where the day ends along the bar, 0–1. */
    fraction: number;
    phase: "past" | "current" | "future";
}

interface UsageMeter {
    /** 0–1. */
    fill: number;
    /** Where an even pace would be now; null when the fill has reached it. */
    ghost: number | null;
    /** Today's mark, when the fill is past it. */
    overBudgetFrom: number | null;
    markers: UsageDayMarker[];
}

interface AccountSettings {
    claude?: { accounts?: AgentAccount[] };
    codex?: { accounts?: AgentAccount[] };
}

type NamedAccount = [rowId: string, homeDir: string, name: string];

/** The settings behind the rows, as a string: when it changes, the rows need a new answer. */
export function usageAccountsKey(settings: AccountSettings | null): string {
    const named = (["claude", "codex"] as const).flatMap((agent) =>
        (settings?.[agent]?.accounts ?? []).map(({ id, homeDir, name }): NamedAccount => [
            `${agent}:${id}`,
            homeDir,
            name,
        ]),
    );
    return JSON.stringify(named);
}

function foldersOf(accountsKey: string): Map<string, string> {
    const named = JSON.parse(accountsKey) as NamedAccount[];
    return new Map(named.map(([rowId, homeDir]) => [rowId, homeDir]));
}

/**
 * Rows without those whose account changed folders between two `usageAccountsKey`s: another
 * folder is another sign-in. Null when none are left, as before the first answer.
 */
export function withoutMovedAccounts(
    rows: UsageLimitAccount[] | null,
    before: string,
    after: string,
): UsageLimitAccount[] | null {
    const old = foldersOf(before);
    const current = foldersOf(after);
    const kept = rows?.filter(({ id }) => old.get(id) === current.get(id));
    return kept?.length ? kept : null;
}

export function usageBand(percent: number): UsageBand {
    if (percent < 70) return "normal";
    return percent < 90 ? "warning" : "critical";
}

function clampFraction(value: number): number {
    return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0;
}

/** Fraction of the allowance an even pace would have used, including when usage exceeds it. */
export function usageWindow(weekly: UsageLimitWeekly | null, now: Date) {
    if (!weekly?.resetsAt) return null;
    const duration = weekly.windowMinutes * 60_000;
    const remaining = Date.parse(weekly.resetsAt) - now.getTime();
    if (!(remaining > 0) || !Number.isFinite(duration) || duration <= 0) return null;

    const elapsed = Math.max(duration - remaining, 0);
    return { duration, elapsed, pace: elapsed / duration };
}

/**
 * Days count from the start of the window, not from midnight: a limit that resets
 * at 10:59 has days that end at 10:59. Each marker closes one day, so today's is
 * the budget line. A reading whose window has reset gets no pace and no markers.
 */
export function usageMeter(weekly: UsageLimitWeekly | null, now: Date): UsageMeter {
    const fill = clampFraction((weekly?.usedPercent ?? 0) / 100);
    const current = usageWindow(weekly, now);
    if (!current) return { fill, ghost: null, overBudgetFrom: null, markers: [] };
    const { duration, elapsed, pace } = current;
    const today = Math.floor(elapsed / DAY_MS) + 1;
    const markers: UsageDayMarker[] = [];
    for (let day = 1; day * DAY_MS < duration; day++) {
        markers.push({
            fraction: (day * DAY_MS) / duration,
            phase: day < today ? "past" : day === today ? "current" : "future",
        });
    }
    const budget = markers.find((marker) => marker.phase === "current")?.fraction;
    return {
        fill,
        ghost: pace > fill ? pace : null,
        overBudgetFrom: budget !== undefined && fill > budget ? budget : null,
        markers,
    };
}

export function usagePercentLabel(percent: number | null): string {
    if (percent === null || !Number.isFinite(percent)) return "—";
    // `|| 0` turns the -0 that rounding -0.2 gives into 0.
    return `${Math.round(percent) || 0}%`;
}

function clockTime(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function dayAndTime(date: Date): string {
    return `${WEEKDAYS[date.getDay()]} ${clockTime(date)}`;
}

function usageResetsLabel(resetsAt: string): string {
    return `resets ${dayAndTime(new Date(resetsAt))}`;
}

/** Names the day too when it isn't today, so an old reading doesn't pass for a new one. */
export function usageAsOfLabel(readAt: string, now: Date): string {
    const date = new Date(readAt);
    const today = date.toDateString() === now.toDateString();
    return `as of ${today ? clockTime(date) : dayAndTime(date)}`;
}

/** What a row says about its account. One that was never read has nothing to say. */
export function usageStatusLabel({ weekly, readAt, error }: UsageLimitAccount): string | null {
    if (weekly) return weekly.resetsAt && usageResetsLabel(weekly.resetsAt);
    if (error?.kind === "signed-out") return "Not signed in";
    return readAt && "No weekly limit";
}

/** Failures of all accounts in one line. Signed-out accounts say so on their own row. */
export function usageErrorLine(accounts: readonly UsageLimitAccount[], now: Date): string | null {
    const parts = accounts.flatMap(({ label, error }) => {
        if (!error || error.kind === "signed-out") return [];
        const retryAt = error.retryAt === null ? null : new Date(error.retryAt);
        const retry = retryAt && retryAt > now ? `. Next try at ${clockTime(retryAt)}` : "";
        return [`${label}: ${error.message}${retry}`];
    });
    return parts.length > 0 ? parts.join(" · ") : null;
}
