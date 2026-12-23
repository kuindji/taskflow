import type { DraftImage, DraftImageDb } from "./draft-image-db";

/** The image database of the tests: what it holds outlives a "relaunch". */
export function createFakeImageDb() {
    const stored = new Map<string, DraftImage>();
    let gate: Promise<void> = Promise.resolve();
    let failure: Error | null = null;
    const db: DraftImageDb = {
        all: () => Promise.resolve([...stored.values()]),
        async put(image) {
            await gate;
            if (failure) throw failure;
            stored.set(image.id, image);
        },
        delete(id) {
            stored.delete(id);
            return Promise.resolve();
        },
    };
    return {
        db,
        names: () => [...stored.values()].map(({ file }) => file.name),
        fail(error: Error | null) {
            failure = error;
        },
        /** Holds every write until the returned function runs. */
        pause(): () => void {
            let resume: () => void = () => {};
            gate = new Promise((resolve) => (resume = resolve));
            return resume;
        },
    };
}
