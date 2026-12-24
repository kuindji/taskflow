import { shortElapsed } from "@taskflow/shared";

export function formatRelativeTime(dateStr: string): string {
    const elapsed = shortElapsed(dateStr);
    return elapsed === "now" ? "just now" : `${elapsed} ago`;
}

const UNIT_WORDS: Record<string, string> = { m: "minute", h: "hour", d: "day" };

/** The same with whole words: "2 hours ago". */
export function formatRelativeTimeInWords(dateStr: string): string {
    return formatRelativeTime(dateStr).replace(
        /^(\d+)([mhd])/,
        (_match, count: string, unit: string) =>
            `${count} ${UNIT_WORDS[unit]}${count === "1" ? "" : "s"}`,
    );
}
