import type { UnsavedReport } from "@taskflow/shared";

type UnsavedSource =
    | { kind: "file"; backendId: string; filePath: string }
    | { kind: "new-task" }
    /** A terminal's Markdown input box. */
    | { kind: "input"; sessionId: string }
    /** A chat's message that couldn't be stored. */
    | { kind: "draft"; backendId: string; sessionId: string };

export function unsavedId(source: UnsavedSource): string {
    return JSON.stringify(source);
}

export function unsavedSource(id: string): UnsavedSource {
    return JSON.parse(id) as UnsavedSource;
}

/**
 * What a restart would lose, by id. Kept here for the whole window and sent to main on every
 * edit, which holds an automatic restart for it.
 */
const labels = new Map<string, string>();
/** Grows with every edit, so a confirmation counts only for what the owner saw. */
let revision = 0;

export function unsavedReport(): UnsavedReport {
    return { revision, items: [...labels].map(([id, label]) => ({ id, label })) };
}

export function sendUnsavedWork(): void {
    window.taskflow?.setUnsavedWork(unsavedReport());
}

/** Call it on every edit, not only on the first one. Null: nothing would be lost any more. */
export function setUnsavedWork(id: string, label: string | null): void {
    if (label === null) {
        if (!labels.delete(id)) return;
    } else {
        labels.set(id, label);
    }
    revision += 1;
    sendUnsavedWork();
}
