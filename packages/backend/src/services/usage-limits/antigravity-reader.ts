// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, fadb1847): apps/server/src/provider/antigravityUsageLimits.ts
import { captureCliOutput, isRecord } from "../cli-probe";
import { AGENT_CLI_COMMANDS } from "../runtime-detector";
import { READ_FAILED, weeklyLimit, withEmptyFolder } from "./result";
import type { UsageReader, UsageReadResult } from "./types";

const READ_TIMEOUT_MS = 25_000;
const GEMINI_WEEKLY_BUCKET = "gemini-weekly";

interface AntigravityReaderDeps {
    resolveCli?: (name: string, path: string) => string | null;
    capture?: typeof captureCliOutput;
}

function parseReport(stdout: string): UsageReadResult {
    let report: unknown;
    try {
        report = JSON.parse(stdout);
    } catch {
        return READ_FAILED;
    }
    if (!isRecord(report) || report.status !== "SUCCESS") return READ_FAILED;
    const { command } = report;
    if (!isRecord(command) || command.name !== "usage") return READ_FAILED;
    if (!isRecord(command.data) || !Array.isArray(command.data.groups)) return READ_FAILED;

    const buckets = command.data.groups
        .flatMap((group: unknown): unknown[] =>
            isRecord(group) && Array.isArray(group.buckets) ? group.buckets : [],
        )
        .filter(isRecord)
        .filter((bucket) => typeof bucket.id === "string");
    if (buckets.length === 0) return READ_FAILED;
    const bucket = buckets.find(({ id, disabled }) => id === GEMINI_WEEKLY_BUCKET && !disabled);
    if (!bucket) return { status: "ok", plan: null, weekly: null };

    const remaining = bucket.remaining_fraction;
    if (bucket.window !== "weekly" || typeof remaining !== "number") return READ_FAILED;
    if (!(remaining >= 0 && remaining <= 1)) return READ_FAILED;
    const resetsAt = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : 0;
    const weekly = weeklyLimit(Math.round((1 - remaining) * 1000) / 10, resetsAt);
    return weekly ? { status: "ok", plan: null, weekly } : READ_FAILED;
}

function createAntigravityReader({
    resolveCli = (name, PATH) => Bun.which(name, { PATH }),
    capture = captureCliOutput,
}: AntigravityReaderDeps = {}): UsageReader {
    return async (env, signal) => {
        try {
            const path = resolveCli(AGENT_CLI_COMMANDS.antigravity, env.PATH ?? "");
            if (!path) return READ_FAILED;
            const output = await withEmptyFolder((cwd) =>
                capture([path, "usage", "--json"], {
                    cwd,
                    env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
                    timeoutMs: READ_TIMEOUT_MS,
                    signal,
                    waitForExit: true,
                }),
            );
            if (!output) return READ_FAILED;
            const report = output.exitCode === 0 ? parseReport(output.stdout) : READ_FAILED;
            if (report.status === "ok") return report;
            const text = `${output.stderr}\n${output.stdout}`;
            if (/please (sign|log) in|not (signed|logged) in/i.test(text)) {
                return { status: "signed-out" };
            }
            if (/unexpected argument "usage"/.test(text)) {
                return {
                    status: "update-required",
                    message: "Update Antigravity to 1.5.22 or newer",
                };
            }
            return READ_FAILED;
        } catch {
            return READ_FAILED;
        }
    };
}

export { createAntigravityReader };
