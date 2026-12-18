/**
 * The composer's image drafts, one controller per chat (by session key), kept outside React so a
 * chat's drafts survive its composer unmounting and all of them go on a machine switch. Each draft
 * owns local files (the pick or its render): they are discarded when the draft goes. Pure: the
 * drafts controller and file deletion come in as dependencies (production wiring:
 * `attachment-drafts-store.ts`).
 */
import type { createAttachmentDrafts, SdkTransport } from "@taskflow/session-ui/core";

type AttachmentDrafts = ReturnType<typeof createAttachmentDrafts>;

/** Where a chat's images go: the session, over its backend's transport and HTTP origin. */
export interface DraftsTarget {
    transport: SdkTransport;
    origin: string;
    sessionId: string;
}

interface DraftFile {
    uri: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
}

export interface SessionDrafts {
    drafts: AttachmentDrafts;
    /**
     * Adds a prepared file; the file (and `extra` files) are discarded when the draft goes
     * (remove, clear after send, dispose) or right away when add fails.
     */
    addFile(file: DraftFile, extra?: string[]): { localId: string } | { error: string };
    /** Marks a pick being prepared until the returned release (idempotent) runs. */
    beginPreparing(): () => void;
    preparing(): boolean;
    /** Draft changes and preparing changes. */
    subscribe(listener: () => void): () => void;
}

interface RegistryDeps {
    create(target: DraftsTarget): AttachmentDrafts;
    discardFile(uri: string): void;
}

interface Held {
    target: DraftsTarget;
    session: SessionDrafts;
    dispose(): void;
}

function sameTarget(a: DraftsTarget, b: DraftsTarget): boolean {
    return a.transport === b.transport && a.origin === b.origin && a.sessionId === b.sessionId;
}

function createSessionDrafts(target: DraftsTarget, deps: RegistryDeps): Held {
    const drafts = deps.create(target);
    /** Files each draft owns, by local id. */
    const files = new Map<string, string[]>();
    const listeners = new Set<() => void>();
    let preparingCount = 0;
    let disposed = false;

    const notify = () => {
        for (const listener of [...listeners]) listener();
    };
    const discard = (uris: string[]) => {
        for (const uri of uris) deps.discardFile(uri);
    };

    drafts.subscribe(() => {
        const present = new Set(drafts.list().map((draft) => draft.localId));
        for (const [localId, uris] of files) {
            if (present.has(localId)) continue;
            files.delete(localId);
            discard(uris);
        }
        notify();
    });

    const session: SessionDrafts = {
        drafts,
        addFile(file, extra = []) {
            const result = drafts.add({ ...file, body: file.uri, previewUri: file.uri });
            if ("error" in result) discard([file.uri, ...extra]);
            else files.set(result.localId, [file.uri, ...extra]);
            return result;
        },
        beginPreparing() {
            if (disposed) return () => {};
            preparingCount++;
            notify();
            let released = false;
            return () => {
                if (released || disposed) return;
                released = true;
                preparingCount--;
                notify();
            };
        },
        preparing: () => preparingCount > 0,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };

    return {
        target,
        session,
        dispose() {
            if (disposed) return;
            // Aborts the uploads and empties the list (its change discards the files).
            drafts.dispose();
            disposed = true;
            preparingCount = 0;
            for (const uris of files.values()) discard(uris);
            files.clear();
            notify();
            listeners.clear();
        },
    };
}

export function createAttachmentDraftsRegistry(deps: RegistryDeps) {
    const bySession = new Map<string, Held>();
    return {
        /** The chat's drafts; a different transport, origin or session disposes the old ones. */
        forSession(sessionKey: string, target: DraftsTarget): SessionDrafts {
            const held = bySession.get(sessionKey);
            if (held && sameTarget(held.target, target)) return held.session;
            held?.dispose();
            const next = createSessionDrafts({ ...target }, deps);
            bySession.set(sessionKey, next);
            return next.session;
        },
        peek(sessionKey: string): SessionDrafts | null {
            return bySession.get(sessionKey)?.session ?? null;
        },
        /** The session exited: aborts its uploads and discards its drafts' files. */
        disposeSession(sessionKey: string): void {
            const held = bySession.get(sessionKey);
            if (!held) return;
            bySession.delete(sessionKey);
            held.dispose();
        },
        /** Machine switch: aborts every upload and discards every draft's files. */
        disposeAll(): void {
            const all = [...bySession.values()];
            bySession.clear();
            for (const held of all) held.dispose();
        },
    };
}
