/**
 * Files the app made on the phone (composer drafts' picks and renders) that several owners use:
 * a draft *discards* its file when it goes; the viewer, Share and Save *hold* it while they read.
 * A discarded file is deleted once nothing holds it. Pure: deleting comes in as a dependency
 * (production wiring: `local-file-holds-store.ts`).
 */

interface LocalFileHoldsDeps {
    /** Ignores a missing file. */
    deleteFile(uri: string): void;
}

export interface LocalFileHolds {
    /** Keeps `uri` until the returned release (idempotent) runs. */
    hold(uri: string): () => void;
    /** Deletes `uri` now when nothing holds it, else when the last hold is released. */
    discard(uri: string): void;
}

export function createLocalFileHolds(deps: LocalFileHoldsDeps): LocalFileHolds {
    const holds = new Map<string, number>();
    /** Held files whose owner discarded them. */
    const discarded = new Set<string>();

    return {
        hold(uri) {
            holds.set(uri, (holds.get(uri) ?? 0) + 1);
            let released = false;
            return () => {
                if (released) return;
                released = true;
                const count = (holds.get(uri) ?? 1) - 1;
                if (count > 0) {
                    holds.set(uri, count);
                    return;
                }
                holds.delete(uri);
                if (discarded.delete(uri)) deps.deleteFile(uri);
            };
        },
        discard(uri) {
            if (holds.has(uri)) discarded.add(uri);
            else deps.deleteFile(uri);
        },
    };
}
