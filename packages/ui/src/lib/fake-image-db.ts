import type { DraftImage, DraftImageDb } from "./draft-image-db";

/** The image database of the tests: what it holds outlives a "relaunch". */
export function createFakeImageDb() {
    const stored = new Map<string, DraftImage>();
    let gate: Promise<void> = Promise.resolve();
    let reading: Promise<void> = Promise.resolve();
    let failure: Error | null = null;
    const db: DraftImageDb = {
        async all() {
            await reading;
            return [...stored.values()];
        },
        async put(image) {
            await gate;
            if (failure) throw failure;
            stored.set(image.id, image);
        },
        async delete(id) {
            await gate;
            if (failure) throw failure;
            stored.delete(id);
        },
    };
    return {
        db,
        names: () => [...stored.values()].map(({ file }) => file.name),
        fail(error: Error | null) {
            failure = error;
        },
        /** Holds the loading until the returned function runs. */
        pauseReading(): () => void {
            let resume: () => void = () => {};
            reading = new Promise((resolve) => (resume = resolve));
            return resume;
        },
        /** Holds every write until the returned function runs. */
        pause(): () => void {
            let resume: () => void = () => {};
            gate = new Promise((resolve) => (resume = resolve));
            return resume;
        },
    };
}
