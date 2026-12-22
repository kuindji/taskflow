import type { SdkContextUsage } from "../types/sdk";

/** The context part of a usage record, for carrying it over a usage that doesn't report one. */
export function pickSdkContextUsage(usage: SdkContextUsage | undefined): SdkContextUsage {
    return {
        ...(usage?.contextTokens !== undefined ? { contextTokens: usage.contextTokens } : {}),
        ...(usage?.contextWindowTokens !== undefined
            ? { contextWindowTokens: usage.contextWindowTokens }
            : {}),
    };
}

function formatTokenCount(tokens: number): string {
    if (tokens < 1000) return String(tokens);
    const thousands = Math.round(tokens / 1000);
    if (thousands < 1000) return `${thousands}k`;
    return `${Number((tokens / 1_000_000).toFixed(1))}M`;
}

/** E.g. `42k / 200k (21%)`, or `42k` while the limit is unknown; null before the first report. */
export function formatSdkContextUsage(usage: SdkContextUsage | undefined): string | null {
    const tokens = usage?.contextTokens;
    if (tokens === undefined || tokens <= 0) return null;
    const used = formatTokenCount(tokens);
    const limit = usage?.contextWindowTokens;
    if (limit === undefined || limit <= 0) return used;
    return `${used} / ${formatTokenCount(limit)} (${Math.round((tokens / limit) * 100)}%)`;
}
