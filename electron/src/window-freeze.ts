import type { UnsavedReport } from "@taskflow/shared";

interface WindowFreezeDeps {
    getWindow(): { webContents: { send(channel: string, ...args: unknown[]): void } } | null;
    saveBounds(): Promise<unknown> | null;
    timeoutMs?: number;
}

interface WindowFreeze {
    /** Covers the window and returns its final unsaved work, or null without an answer. */
    freeze(): Promise<UnsavedReport | null>;
    /** The window's answer to the freeze `id`. */
    answered(id: unknown, report: unknown): void;
    release(): void;
    windowClosed(): void;
}

const NOTHING_UNSAVED: UnsavedReport = { revision: 0, items: [] };

function isUnsavedReport(value: unknown): value is UnsavedReport {
    if (typeof value !== "object" || value === null) return false;
    const { revision, items } = value as Record<string, unknown>;
    return typeof revision === "number" && Array.isArray(items);
}

/** Stops all input in the window for the last moments before a restart. */
function createWindowFreeze({
    getWindow,
    saveBounds,
    timeoutMs = 5_000,
}: WindowFreezeDeps): WindowFreeze {
    let lastId = 0;
    const pending = new Map<number, (report: UnsavedReport | null) => void>();

    return {
        async freeze() {
            const window = getWindow();
            if (!window) return NOTHING_UNSAVED;
            lastId += 1;
            const id = lastId;
            const answer = new Promise<UnsavedReport | null>((resolve) => {
                const timer = setTimeout(() => settle(null), timeoutMs);
                const settle = (report: UnsavedReport | null) => {
                    clearTimeout(timer);
                    pending.delete(id);
                    resolve(report);
                };
                pending.set(id, settle);
            });
            window.webContents.send("freeze-window", id);
            const [report] = await Promise.all([answer, saveBounds()]);
            return report;
        },

        answered(id, report) {
            if (typeof id !== "number" || !isUnsavedReport(report)) return;
            pending.get(id)?.(report);
        },

        release() {
            getWindow()?.webContents.send("release-window");
        },

        windowClosed() {
            for (const settle of [...pending.values()]) settle(NOTHING_UNSAVED);
        },
    };
}

export { createWindowFreeze, isUnsavedReport, NOTHING_UNSAVED };
export type { WindowFreeze };
