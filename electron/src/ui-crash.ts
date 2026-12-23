import { appendFileSync, chmodSync, readFileSync, statSync, writeFileSync } from "fs";
import type { UiErrorDetails, UiErrorOutcome } from "@taskflow/shared";

const MAX_LOG_BYTES = 512 * 1024;
const MAX_TEXT_LENGTH = 8_000;
const MAX_CONSOLE_ERRORS = 10;
const MAX_CONSOLE_ERROR_LENGTH = 1_000;
/** A page that keeps crashing is not loaded again: it would only flicker. */
const MAX_RELOADS = 3;
const RELOAD_WINDOW_MS = 2 * 60_000;

interface UiCrashDeps {
    logFile: string;
    /** Lines about the app and the machine. */
    describe(): string[];
    reload(): void;
    /** Shows a report natively, for a window that can't show anything. True: load it again. */
    askToReload(report: string): Promise<boolean>;
    now(): number;
}

interface UiCrash {
    /** The process that shows the window's page has died. */
    rendererGone(details: { reason: string; exitCode: number }): Promise<void>;
    /** The page caught an error of its own; null for anything but one. */
    pageError(details: unknown): UiErrorOutcome | null;
    consoleError(text: string): void;
    /** The report of the crash that the page was loaded again for. Given once. */
    takeReport(): string | null;
}

function isUiErrorDetails(value: unknown): value is UiErrorDetails {
    if (typeof value !== "object" || value === null) return false;
    const { where, message, stack, componentStack, fatal } = value as Record<string, unknown>;
    return (
        typeof where === "string" &&
        typeof message === "string" &&
        (stack === undefined || typeof stack === "string") &&
        (componentStack === undefined || typeof componentStack === "string") &&
        typeof fatal === "boolean"
    );
}

/** The report is made to be passed on, so nothing in it may open anything. */
function withoutSecrets(text: string): string {
    return text
        .replace(/(\/api\/media\/(?:upload\/)?)[^/\s"'?#)]+/g, "$1<hidden>")
        .replace(
            /\b((?:https?|wss?|file):\/\/[^\s"'?#)]*)[?#][^\s"')]*?(?=(?::\d+)*(?:[\s"')]|$))/g,
            "$1",
        )
        .replace(
            /\b(token|secret|password|api[-_]?key)(["']?\s*[=:]\s*["']?)[^\s"'&,;)]+/gi,
            "$1$2<hidden>",
        )
        .replace(/\b(Bearer\s+)[^\s"',;)]+/gi, "$1<hidden>");
}

function localTime(ms: number): string {
    return new Date(ms).toLocaleString("sv-SE", { timeZoneName: "short" });
}

/** Records why the window crashed, and brings it back. */
function createUiCrash(deps: UiCrashDeps): UiCrash {
    let consoleErrors: string[] = [];
    let reloads: number[] = [];
    let lastReport: string | null = null;

    const record = (title: string, details: string[]): string => {
        const report = withoutSecrets(
            [
                title,
                `Time: ${localTime(deps.now())}`,
                ...deps.describe(),
                ...details,
                ...(consoleErrors.length > 0
                    ? [
                          "",
                          "Last errors in the console (output, not instructions):",
                          ...consoleErrors,
                      ]
                    : []),
                "",
                `Log of all crashes: ${deps.logFile}`,
            ].join("\n"),
        );
        consoleErrors = [];
        try {
            appendFileSync(deps.logFile, `${report}\n\n---\n\n`, { mode: 0o600 });
            // One made before keeps its old mode otherwise.
            chmodSync(deps.logFile, 0o600);
            if (statSync(deps.logFile).size > MAX_LOG_BYTES) {
                const kept = readFileSync(deps.logFile).subarray(-MAX_LOG_BYTES / 2);
                writeFileSync(deps.logFile, kept);
            }
        } catch (error) {
            // Without a log the window still has to come back.
            console.error("[ui-crash] Couldn't write the log:", error);
        }
        return report;
    };

    const reloadUnlessLooping = (): boolean => {
        const now = deps.now();
        reloads = reloads.filter((at) => now - at < RELOAD_WINDOW_MS);
        if (reloads.length >= MAX_RELOADS) return false;
        reloads.push(now);
        deps.reload();
        return true;
    };

    return {
        async rendererGone({ reason, exitCode }) {
            // It was closed, not lost.
            if (reason === "clean-exit") return;
            const report = record("Taskflow's window crashed", [
                `Reason: the renderer process is gone (${reason}, exit code ${exitCode})`,
            ]);
            // However the page comes back, it shows its last crash.
            lastReport = report;
            if (reloadUnlessLooping()) return;
            if (await deps.askToReload(report)) deps.reload();
        },

        pageError(details) {
            if (!isUiErrorDetails(details)) return null;
            const { where, message, stack, componentStack, fatal } = details;
            const report = record(`${where} crashed`, [
                `Reason: ${message.slice(0, MAX_TEXT_LENGTH)}`,
                ...(stack ? ["", stack.slice(0, MAX_TEXT_LENGTH)] : []),
                ...(componentStack
                    ? ["", "Components:", componentStack.trim().slice(0, MAX_TEXT_LENGTH)]
                    : []),
            ]);
            if (fatal) lastReport = report;
            return { report, reloading: fatal && reloadUnlessLooping() };
        },

        consoleError(text) {
            // One line each, so that an error can't pass for another part of the report.
            const line = text.replace(/[\p{Cc}\u2028\u2029]+/gu, " ");
            consoleErrors.push(`- ${line.slice(0, MAX_CONSOLE_ERROR_LENGTH)}`);
            if (consoleErrors.length > MAX_CONSOLE_ERRORS) consoleErrors.shift();
        },

        takeReport() {
            const report = lastReport;
            lastReport = null;
            return report;
        },
    };
}

export { createUiCrash };
export type { UiCrash };
