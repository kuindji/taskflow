// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, fadb1847): apps/server/src/provider/codexUsageLimits.ts
import { codexAccountStatus, isRecord, withCodexAppServer, type ProbeDeps } from "../cli-probe";
import { AGENT_CLI_COMMANDS } from "../runtime-detector";
import { READ_FAILED, WEEK_MINUTES, planLabel, weeklyLimit } from "./result";
import type { UsageReader, UsageReadResult } from "./types";

const MONTH_MINUTES = 30 * 24 * 60;

function parseRateLimits(result: unknown): UsageReadResult {
    if (!isRecord(result)) return READ_FAILED;
    const byId = isRecord(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId : {};
    const snapshot = byId.codex ?? result.rateLimits;
    if (!isRecord(snapshot)) return READ_FAILED;
    const plan = planLabel(snapshot.planType);
    const none: UsageReadResult = { status: "ok", plan, weekly: null };
    // Older CLIs leave the id out; any other id is one model's own limit.
    if (snapshot.limitId && snapshot.limitId !== "codex") return none;

    // The positions say nothing: a plan without a 5-hour window reports the weekly one as
    // `primary`. Without a length, only `secondary` is known to be weekly.
    const candidates = [
        { window: snapshot.primary, fallback: 0 },
        { window: snapshot.secondary, fallback: WEEK_MINUTES },
    ];
    for (const { window, fallback } of candidates) {
        if (!isRecord(window)) continue;
        const minutes =
            typeof window.windowDurationMins === "number" ? window.windowDurationMins : fallback;
        if (!(minutes >= WEEK_MINUTES && minutes < MONTH_MINUTES)) continue;
        const resetsAt = typeof window.resetsAt === "number" ? window.resetsAt * 1000 : 0;
        const weekly = weeklyLimit(window.usedPercent, resetsAt, minutes);
        return weekly ? { status: "ok", plan, weekly } : READ_FAILED;
    }
    return none;
}

function createCodexReader(deps: ProbeDeps = {}): UsageReader {
    const resolveCli = deps.resolveCli ?? ((name, PATH) => Bun.which(name, { PATH }));
    return async (env, signal) => {
        try {
            const path = resolveCli(AGENT_CLI_COMMANDS.codex, env.PATH ?? "");
            if (!path) return READ_FAILED;
            return await withCodexAppServer(
                path,
                env,
                deps,
                async (request): Promise<UsageReadResult> => {
                    const account = codexAccountStatus(await request("account/read", {}));
                    if (account.state === "signed-out") return { status: "signed-out" };
                    if (
                        account.state === "signed-in" &&
                        (account.label === "API key" || account.label === "Amazon Bedrock")
                    ) {
                        return { status: "not-applicable" };
                    }
                    return parseRateLimits(await request("account/rateLimits/read", null));
                },
                { signal, waitForExit: true },
            );
        } catch {
            return READ_FAILED;
        }
    };
}

export { createCodexReader };
