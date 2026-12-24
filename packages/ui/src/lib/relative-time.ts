import { shortElapsed } from "@taskflow/shared";

export function formatRelativeTime(dateStr: string): string {
    const elapsed = shortElapsed(dateStr);
    return elapsed === "now" ? "just now" : `${elapsed} ago`;
}
