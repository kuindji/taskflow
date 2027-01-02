import type { ComposerImageStore } from "@taskflow/session-ui";
import type { DraftImage, DraftImageDb } from "./draft-image-db";
import { forgetDraftPart, saveDraftPart } from "./draft-writes";

/** The unsent images of every chat: in memory, and stored so that they survive a relaunch. */

const images = new Map<string, DraftImage>();
/** The last write of an image; it is deleted only after that. */
const writes = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const composers = new Map<string, ComposerImageStore>();
/** What happened to images before they were loaded, in order. Null drops the image. */
let missedChanges: Array<(image: DraftImage) => DraftImage | null> = [];
let db: DraftImageDb | null = null;
let loading = false;
/** The composers wait for the stored images, but not forever. */
let awaited = false;
let lastAddedAt = 0;

const LOAD_LIMIT_MS = 5_000;
/** Images that are gone but may still be in the database: the app can end before the deletion. */
const REMOVED_KEY = "taskflow.removed-draft-images";

function removedIds(): string[] {
    try {
        const ids: unknown = JSON.parse(localStorage.getItem(REMOVED_KEY) ?? "[]");
        return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
    } catch {
        return [];
    }
}

function saveRemovedIds(ids: string[]): void {
    try {
        if (ids.length === 0) localStorage.removeItem(REMOVED_KEY);
        else localStorage.setItem(REMOVED_KEY, JSON.stringify(ids));
    } catch (error) {
        console.error("[drafts] Couldn't note the removed images:", error);
    }
}

function nextAddedAt(): number {
    lastAddedAt = Math.max(lastAddedAt + 1, Date.now());
    return lastAddedAt;
}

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
    void saveDraftPart(sessionKey, partOf(id), () => {
        const write = target.put(image);
        const settled = write
            .catch(() => {})
            .then(() => {
                if (writes.get(id) === settled) writes.delete(id);
            });
        writes.set(id, settled);
        return write;
    });
}

async function deleteStored(id: string): Promise<void> {
    const target = db;
    if (!target) return;
    saveRemovedIds([...new Set([...removedIds(), id])]);
    await writes.get(id);
    try {
        await target.delete(id);
        saveRemovedIds(removedIds().filter((removed) => removed !== id));
    } catch (error) {
        console.error("[drafts] Couldn't delete a stored image:", error);
    }
}

function drop(matches: (image: DraftImage) => boolean): void {
    if (loading) missedChanges.push((image) => (matches(image) ? null : image));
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
    drop(
        (image) =>
            image.sessionKey === sessionKey && (scope === undefined || image.scope === scope),
    );
    if (scope === undefined) {
        composers.delete(sessionKey);
    }
}

export function chatsWithImages(): string[] {
    return [...new Set([...images.values()].map(({ sessionKey }) => sessionKey))];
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
                store({
                    id: crypto.randomUUID(),
                    sessionKey,
                    scope,
                    addedAt: nextAddedAt(),
                    file,
                });
            }
            changed();
        },
        remove(ids) {
            drop((image) => ids.includes(image.id));
        },
        move(fromScope, toScope) {
            if (loading) {
                missedChanges.push((image) =>
                    image.sessionKey === sessionKey && image.scope === fromScope
                        ? { ...image, scope: toScope, addedAt: nextAddedAt() }
                        : image,
                );
            }
            const moved = inScope(fromScope);
            for (const image of moved) store({ ...image, scope: toScope, addedAt: nextAddedAt() });
            if (moved.length > 0) changed();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        isLoaded: () => !awaited,
    };
    composers.set(sessionKey, created);
    return created;
}

/** Images added meanwhile stay. */
export async function loadDraftImages(from: DraftImageDb): Promise<void> {
    db = from;
    loading = true;
    awaited = true;
    const stopWaiting = () => {
        if (db !== from || !awaited) return;
        awaited = false;
        changed();
    };
    const limit = setTimeout(stopWaiting, LOAD_LIMIT_MS);
    // Added before there was a place to store them.
    for (const image of images.values()) store(image);
    let stored: DraftImage[] = [];
    try {
        stored = await from.all();
    } catch (error) {
        console.error("[drafts] Couldn't load the stored images:", error);
    }
    clearTimeout(limit);
    if (db !== from) return;
    loading = false;
    const removed = new Set(removedIds());
    for (const image of stored) {
        if (images.has(image.id)) continue;
        const now = missedChanges.reduce<DraftImage | null>(
            (current, change) => current && change(current),
            removed.has(image.id) ? null : image,
        );
        if (!now) {
            void deleteStored(image.id);
            continue;
        }
        if (now === image) images.set(image.id, image);
        else store(now);
        lastAddedAt = Math.max(lastAddedAt, image.addedAt);
    }
    missedChanges = [];
    awaited = false;
    changed();
}

/** As if the app had just started. */
export function unloadDraftImages(): void {
    images.clear();
    writes.clear();
    composers.clear();
    missedChanges = [];
    loading = false;
    awaited = false;
    db = null;
    changed();
}
