import type { ComposerImageStore } from "@taskflow/session-ui";
import type { DraftImage, DraftImageDb } from "./draft-image-db";
import { forgetDraftPart, saveDraftPart } from "./draft-writes";

/** The unsent images of every chat: in memory, and stored so that they survive a relaunch. */

const images = new Map<string, DraftImage>();
/** The last write of an image; it is deleted only after that. */
const writes = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const composers = new Map<string, ComposerImageStore>();
/** What was forgotten before the stored images were loaded. */
let forgotten: Array<(image: DraftImage) => boolean> = [];
let db: DraftImageDb | null = null;
let loaded = false;
let lastAddedAt = 0;

function changed(): void {
    for (const listener of [...listeners]) listener();
}

function partOf(id: string): string {
    return `image:${id}`;
}

function store(image: DraftImage): void {
    images.set(image.id, image);
    const target = db;
    if (!target) return;
    const { id, sessionKey } = image;
    const write = saveDraftPart(sessionKey, partOf(id), () => target.put(image)).then(() => {
        if (writes.get(id) === write) writes.delete(id);
    });
    writes.set(id, write);
}

async function deleteStored(id: string): Promise<void> {
    await writes.get(id);
    try {
        await db?.delete(id);
    } catch (error) {
        console.error("[drafts] Couldn't delete a stored image:", error);
    }
}

function drop(matches: (image: DraftImage) => boolean): void {
    const dropped = [...images.values()].filter(matches);
    for (const { id, sessionKey } of dropped) {
        images.delete(id);
        forgetDraftPart(sessionKey, partOf(id));
        void deleteStored(id);
    }
    if (dropped.length > 0) changed();
}

/** Without a scope, all of the chat's images. */
export function forgetDraftImages(sessionKey: string, scope?: string): void {
    const matches = (image: DraftImage) =>
        image.sessionKey === sessionKey && (scope === undefined || image.scope === scope);
    if (!loaded) forgotten.push(matches);
    drop(matches);
}

/** The same object for the same chat, so that a composer can depend on it. */
export function composerImages(sessionKey: string): ComposerImageStore {
    const existing = composers.get(sessionKey);
    if (existing) return existing;
    const inScope = (scope: string) =>
        [...images.values()]
            .filter((image) => image.sessionKey === sessionKey && image.scope === scope)
            .sort((a, b) => a.addedAt - b.addedAt);
    const created: ComposerImageStore = {
        list: inScope,
        add(scope, files) {
            for (const file of files) {
                lastAddedAt = Math.max(lastAddedAt + 1, Date.now());
                store({ id: crypto.randomUUID(), sessionKey, scope, addedAt: lastAddedAt, file });
            }
            changed();
        },
        remove(ids) {
            drop((image) => ids.includes(image.id));
        },
        move(fromScope, toScope) {
            const moved = inScope(fromScope);
            for (const image of moved) store({ ...image, scope: toScope });
            if (moved.length > 0) changed();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    composers.set(sessionKey, created);
    return created;
}

/** Answers with the chats that have stored images. Images added meanwhile stay. */
export async function loadDraftImages(from: DraftImageDb): Promise<string[]> {
    db = from;
    // Added before there was a place to store them.
    for (const image of images.values()) store(image);
    let stored: DraftImage[] = [];
    try {
        stored = await from.all();
    } catch (error) {
        console.error("[drafts] Couldn't load the stored images:", error);
    }
    if (db !== from) return [];
    for (const image of stored) {
        if (images.has(image.id)) continue;
        if (forgotten.some((matches) => matches(image))) {
            void deleteStored(image.id);
            continue;
        }
        images.set(image.id, image);
        lastAddedAt = Math.max(lastAddedAt, image.addedAt);
    }
    loaded = true;
    forgotten = [];
    changed();
    return [...new Set(stored.map(({ sessionKey }) => sessionKey))];
}

/** As if the app had just started. */
export function unloadDraftImages(): void {
    images.clear();
    writes.clear();
    forgotten = [];
    loaded = false;
    db = null;
    changed();
}
