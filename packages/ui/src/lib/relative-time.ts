import { shortElapsed } from "@taskflow/shared";

export function formatRelativeTime(dateStr: string): string {
    const elapsed = shortElapsed(dateStr);
    return elapsed === "now" ? "just now" : `${elapsed} ago`;
}

const UNIT_WORDS: Record<string, string> = { m: "minute", h: "hour", d: "day" };

const DAYS_PER_MONTH = 30;
const DAYS_PER_YEAR = 365;

/** The same with whole words, and with months and years: "2 hours ago", "6 months ago". */
export function formatRelativeTimeInWords(dateStr: string): string {
    return formatRelativeTime(dateStr).replace(
        /^(\d+)([mhd])/,
        (_match, digits: string, unit: string) => {
            const count = Number(digits);
            if (unit !== "d" || count < 2 * DAYS_PER_MONTH) return counted(count, UNIT_WORDS[unit]);
            return count < 2 * DAYS_PER_YEAR
                ? counted(Math.floor(count / DAYS_PER_MONTH), "month")
                : counted(Math.floor(count / DAYS_PER_YEAR), "year");
        },
    );
}

function counted(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
}
