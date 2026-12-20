import { createHash, randomUUID } from "crypto";
import { mkdirSync, renameSync } from "fs";
import { dirname } from "path";
import { MEDIA_LIMITS, type SdkOutputImage } from "@taskflow/shared";
import type { MediaStore } from "./media-store";
import { removeStoredFile, writeStoredBytes } from "./stored-bytes";
export const PREVIEW_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Claim = { image: SdkOutputImage; digest: string };
export interface HtmlPreviewImages {
    stage(sessionId: string, bytes: Uint8Array): string | null;
    claim(
        sessionId: string,
        previewId: string,
        targetName: string,
        availableBytes: number,
        expectedDigest?: string,
    ): Claim | null;
    forget(sessionId: string): void;
    sweep(): void;
    dispose(): void;
}
/** Only server-created paths are kept; provider offload paths are never accepted. */
export function createHtmlPreviewImages(store: MediaStore, now = Date.now): HtmlPreviewImages {
    const sessions = new Map<
        string,
        Map<string, { size: number; digest: string; expires: number }>
    >();
    let disposed = false;
    const drop = (session: string, id: string) => {
        const entries = sessions.get(session);
        const entry = entries?.get(id);
        if (!entry || !entries) return;
        entries.delete(id);
        if (!entries.size) sessions.delete(session);
        removeStoredFile(store.path(session, "pending", `preview-${id}.png`));
        store.releaseCommitted(session, entry.size);
    };
    const sweep = () => {
        for (const [session, entries] of sessions)
            for (const [id, entry] of entries) if (entry.expires <= now()) drop(session, id);
    };
    const timer = setInterval(sweep, 30_000);
    timer.unref();
    return {
        stage(session, bytes) {
            if (disposed || !bytes.byteLength || bytes.byteLength > MEDIA_LIMITS.maxImageBytes)
                return null;
            sweep();
            let entries = sessions.get(session);
            if (entries?.size === 64) {
                const oldest = entries.keys().next().value;
                if (oldest) drop(session, oldest);
            }
            const id = randomUUID();
            if (!writeStoredBytes(store, session, "pending", `preview-${id}`, "png", bytes))
                return null;
            entries = sessions.get(session) ?? new Map();
            sessions.set(session, entries);
            entries.set(id, {
                size: bytes.byteLength,
                digest: createHash("sha256").update(bytes).digest("hex"),
                expires: now() + 300_000,
            });
            return id;
        },
        claim(session, id, targetName, availableBytes, expectedDigest) {
            if (disposed || !PREVIEW_ID.test(id)) return null;
            sweep();
            const entries = sessions.get(session);
            const entry = entries?.get(id);
            if (
                !entry ||
                !entries ||
                (expectedDigest !== undefined && entry.digest !== expectedDigest)
            )
                return null;
            const writer = store.openCommittedWriter(session);
            if (!writer || entry.size > availableBytes) {
                writer?.close();
                drop(session, id);
                return null;
            }
            const source = store.path(session, "pending", `preview-${id}.png`);
            const target = store.path(session, "tool", targetName);
            try {
                mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
                renameSync(source, target);
                if (writer.signal.aborted) {
                    removeStoredFile(target);
                    drop(session, id);
                    return null;
                }
                entries.delete(id);
                if (!entries.size) sessions.delete(session);
                return {
                    image: { index: 0, mimeType: "image/png", sizeBytes: entry.size },
                    digest: entry.digest,
                };
            } catch {
                drop(session, id);
                return null;
            } finally {
                writer.close();
            }
        },
        forget(session) {
            for (const id of sessions.get(session)?.keys() ?? []) drop(session, id);
        },
        sweep,
        dispose() {
            disposed = true;
            clearInterval(timer);
            for (const session of sessions.keys()) this.forget(session);
        },
    };
}
