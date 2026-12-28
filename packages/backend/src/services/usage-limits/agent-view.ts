import { usageWindow, type UsageLimitsResponse } from "@taskflow/shared";

const tenths = (value: number) => Math.round(value * 10) / 10;

/** Compare all accounts at the same instant, even when their readings came from the cache. */
export function agentUsageLimits({ accounts }: UsageLimitsResponse, now = new Date()) {
    return {
        asOf: now.toISOString(),
        accounts: accounts.map((account) => {
            const { weekly, error } = account;
            if (!weekly) return account;

            // A failed refresh keeps the last reading. Never offer its balance as available.
            const stale =
                !!error ||
                (weekly.resetsAt !== null && Date.parse(weekly.resetsAt) <= now.getTime());
            const current = stale ? null : usageWindow(weekly, now);
            const pacePercent = current ? tenths(current.pace * 100) : null;
            return {
                ...account,
                weekly: {
                    ...weekly,
                    stale,
                    remainingPercent: stale ? null : tenths(100 - weekly.usedPercent),
                    pacePercent,
                    overPacePoints:
                        pacePercent === null ? null : tenths(weekly.usedPercent - pacePercent),
                },
            };
        }),
    };
}
