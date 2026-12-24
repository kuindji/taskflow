import { readFileSync, renameSync, rmSync, unlinkSync } from "fs";
import type { SessionOwnerRef } from "@taskflow/shared";
import { KeyedQueue } from "./keyed-queue";
import { writePrivateJsonAtomic } from "./write-file-atomic";

/** A chat to bring back after the restart. */
interface RestartResumeEntry {
    sessionId: string;
    label: string;
    /** The restart stopped it partway through, so it gets the continue message. */
    cutOff: boolean;
    /** Its queue was on hold before the restart and stays on hold. */
    queueHeld: boolean;
    queued: boolean;
    unread: boolean;
    /** When that result came; absent in lists saved before this field. */
    unreadSince?: string | null;
    startedBySessionId: string | null;
    /** Chats it started during the wait, which begin only after the restart. */
    heldChats: string[];
}

/** Something the owner must still be told, whatever happens to the chat. */
interface RestartReport {
    sessionId: string;
    label: string;
    owner: SessionOwnerRef;
    kind: "not-resumed" | "check-message";
}

interface RestartResumeList {
    /** Random, new for each commit. */
    id: string;
    entries: (RestartResumeEntry & { tried: boolean })[];
    reports: RestartReport[];
}

const FILE_KEY = "file";

function isMissingFileError(error: unknown): boolean {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEntry(value: unknown): value is RestartResumeList["entries"][number] {
    return (
        isRecord(value) &&
        typeof value.sessionId === "string" &&
        typeof value.label === "string" &&
        (value.startedBySessionId === null || typeof value.startedBySessionId === "string") &&
        (value.unreadSince === undefined ||
            value.unreadSince === null ||
            typeof value.unreadSince === "string") &&
        [value.cutOff, value.queueHeld, value.queued, value.unread, value.tried].every(
            (flag) => typeof flag === "boolean",
        ) &&
        Array.isArray(value.heldChats) &&
        value.heldChats.every((id) => typeof id === "string")
    );
}

function isReport(value: unknown): value is RestartReport {
    return (
        isRecord(value) &&
        typeof value.sessionId === "string" &&
        typeof value.label === "string" &&
        isRecord(value.owner) &&
        (value.kind === "not-resumed" || value.kind === "check-message")
    );
}

function isResumeList(value: unknown): value is RestartResumeList {
    return (
        isRecord(value) &&
        typeof value.id === "string" &&
        Array.isArray(value.entries) &&
        value.entries.every(isEntry) &&
        Array.isArray(value.reports) &&
        value.reports.every(isReport)
    );
}

/**
 * The chats to resume after a restart. A new list is written as pending and becomes the
 * active one in a single rename, in the tick in which the restart wins. Writes run one at a
 * time; those that name a list check it again in the tick of the file operation, because the
 * rename doesn't wait for them.
 */
class RestartResumeFile {
    private readonly queue = new KeyedQueue();
    private readonly pendingPath: string;
    private readonly nextPath: string;

    constructor(private readonly path: string) {
        this.pendingPath = `${path}.pending`;
        this.nextPath = `${path}.next`;
    }

    /** The active list. Null when there is none or it can't be read. */
    read(): Promise<RestartResumeList | null> {
        return this.queue.run(FILE_KEY, async () => this.readActive());
    }

    /** Does nothing when the active list has another id. */
    update(id: string, change: (list: RestartResumeList) => RestartResumeList): Promise<void> {
        return this.queue.run(FILE_KEY, async () => {
            const list = this.readActive();
            if (list?.id !== id) return;
            await writePrivateJsonAtomic(this.nextPath, change(list));
            if (this.readActive()?.id === id) renameSync(this.nextPath, this.path);
            else rmSync(this.nextPath, { force: true });
        });
    }

    /** Does nothing when the active list has another id. */
    removeList(id: string): Promise<void> {
        return this.queue.run(FILE_KEY, async () => {
            if (this.readActive()?.id === id) this.clearActive();
        });
    }

    writePending(list: RestartResumeList): Promise<void> {
        return this.queue.run(FILE_KEY, () => writePrivateJsonAtomic(this.pendingPath, list));
    }

    /** Synchronous, so nothing can happen between the last check and this. */
    activatePending(): void {
        renameSync(this.pendingPath, this.path);
    }

    /** Synchronous like `activatePending`. */
    clearActive(): void {
        try {
            unlinkSync(this.path);
        } catch (error) {
            if (!isMissingFileError(error)) throw error;
        }
    }

    discardPending(): Promise<void> {
        return this.queue.run(FILE_KEY, async () => rmSync(this.pendingPath, { force: true }));
    }

    removeAll(): Promise<void> {
        return this.queue.run(FILE_KEY, async () => {
            for (const file of [this.path, this.pendingPath, this.nextPath]) {
                rmSync(file, { force: true });
            }
        });
    }

    private readActive(): RestartResumeList | null {
        let raw: string;
        try {
            raw = readFileSync(this.path, "utf-8");
        } catch (error) {
            if (!isMissingFileError(error)) {
                console.error("[restart] Couldn't read the list of chats to resume:", error);
            }
            return null;
        }
        try {
            const parsed: unknown = JSON.parse(raw);
            if (isResumeList(parsed)) return parsed;
        } catch {
            // Reported below.
        }
        console.error(`[restart] The list of chats to resume is broken: ${this.path}`);
        return null;
    }
}

export { RestartResumeFile };
export type { RestartReport, RestartResumeEntry, RestartResumeList };
