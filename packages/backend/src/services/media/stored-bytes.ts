import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { dirname } from "path";
import type { MediaStore } from "./media-store";
export function removeStoredFile(path: string): void {
    try {
        unlinkSync(path);
    } catch {
        /* Already gone. */
    }
}
/** Shared synchronous bounded writer; completion cannot outlive its session fence. */
export function writeStoredBytes(
    store: MediaStore,
    sessionId: string,
    area: "tool" | "pending",
    stem: string,
    extension: string,
    bytes: Uint8Array,
): boolean {
    const reservation = store.reserve(sessionId, bytes.byteLength);
    if (!reservation) return false;
    const close = reservation.openWriter();
    if (!close) {
        reservation.release();
        return false;
    }
    const part = store.path(sessionId, area, `${stem}.part`);
    const final = store.path(sessionId, area, `${stem}.${extension}`);
    try {
        mkdirSync(dirname(final), { recursive: true, mode: 0o700 });
        writeFileSync(part, bytes, { mode: 0o600 });
        renameSync(part, final);
        if (!reservation.commit()) {
            removeStoredFile(final);
            return false;
        }
        return true;
    } catch {
        removeStoredFile(part);
        removeStoredFile(final);
        reservation.release();
        return false;
    } finally {
        close();
    }
}
