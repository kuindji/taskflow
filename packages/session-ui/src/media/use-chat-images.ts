import { useEffect, useRef, useState } from "react";
import {
    MSG,
    type SdkSessionHistoryPagePayload,
    type SdkSessionHistoryPageResponse,
    type SdkTurnItem,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import { useSdkSessionStore } from "../store/sdk-session-store";
import { chatImageKey, chatImages } from "./chat-images";
import type { MediaItem } from "./media-items";

const EMPTY: MediaItem[] = [];
const RETRY_DELAYS_MS = [500, 1500];

function canHaveChatImages(item: SdkTurnItem): boolean {
    switch (item.kind) {
        case "user_message":
        case "assistant_message":
        case "proposed_plan":
        case "file_read":
        case "tool_call":
            return true;
        default:
            return false;
    }
}

function sameMediaItem(a: MediaItem, b: MediaItem): boolean {
    if (a === b) return true;
    if (
        a.key !== b.key ||
        a.name !== b.name ||
        a.kind !== b.kind ||
        a.isSvg !== b.isSvg ||
        a.path !== b.path ||
        a.source.kind !== b.source.kind
    ) {
        return false;
    }
    if (a.source.kind === "direct" && b.source.kind === "direct") {
        return a.source.uri === b.source.uri;
    }
    if (a.source.kind === "local" && b.source.kind === "local") {
        return a.source.uri === b.source.uri;
    }
    return a.source.kind === "resource" && b.source.kind === "resource";
}

function sameMediaItems(a: readonly MediaItem[], b: readonly MediaItem[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const ai = a[i];
        const bi = b[i];
        if (!ai || !bi || !sameMediaItem(ai, bi)) return false;
    }
    return true;
}

function sameImageGroups(
    a: readonly (readonly MediaItem[])[],
    b: readonly (readonly MediaItem[])[],
): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const ai = a[i];
        const bi = b[i];
        if (!ai || !bi || !sameMediaItems(ai, bi)) return false;
    }
    return true;
}

function buildUniqueImages(
    earlier: readonly MediaItem[],
    groups: readonly (readonly MediaItem[])[],
    cwd: string | null | undefined,
    windows: boolean,
): MediaItem[] {
    const unique = new Map<string, MediaItem>();
    const add = (image: MediaItem) => {
        unique.set(chatImageKey(image, cwd, windows), image);
    };
    for (const image of earlier) add(image);
    for (const group of groups) {
        for (const image of group) add(image);
    }
    return unique.size === 0 ? EMPTY : [...unique.values()];
}

interface ChatImagesCache {
    sessionKey: string | null;
    order: readonly string[] | undefined;
    itemsById: Record<string, SdkTurnItem> | undefined;
    earlier: readonly MediaItem[];
    cwd: string | null | undefined;
    windows: boolean;
    mediaIds: readonly string[];
    mediaItems: readonly (SdkTurnItem | undefined)[];
    itemImages: readonly (readonly MediaItem[])[];
    nonEmptyGroups: readonly (readonly MediaItem[])[];
    result: MediaItem[];
}
// Search pages outside the visible transcript without prepending them to the timeline.
// Older backends return ordinary history pages, which use the same item and cursor format.
export function useChatImages(
    sessionKey: string | null,
    sessionId: string,
    transport: SdkTransport | null,
    cwd: string | null | undefined,
    windows: boolean,
): MediaItem[] {
    const epoch = useSdkSessionStore((s) =>
        sessionKey ? s.sessions[sessionKey]?.snapshotEpoch : undefined,
    );
    const [history, setHistory] = useState<{
        key: string;
        epoch: number;
        images: MediaItem[];
    } | null>(null);
    const earlier =
        history && history.key === sessionKey && history.epoch === epoch ? history.images : EMPTY;
    useEffect(() => {
        let cancelled = false;
        setHistory(null);
        if (!sessionKey || !transport || epoch === undefined) return;
        const client = transport;
        const snapshot = { key: sessionKey, epoch };
        let cursor = useSdkSessionStore.getState().sessions[sessionKey]?.historyCursor;
        if (!cursor) return;
        let reading = false;
        let failures = 0;
        let retry: ReturnType<typeof setTimeout> | undefined;
        async function read() {
            while (cursor && !cancelled) {
                const payload: SdkSessionHistoryPagePayload = {
                    sessionId,
                    cursor,
                    imageCandidatesOnly: true,
                };
                const page = await client.sendRequest<SdkSessionHistoryPageResponse>(
                    MSG.SDK_SESSION_HISTORY_PAGE,
                    payload,
                );
                if (cancelled) return;
                const images = page.items.flatMap(chatImages);
                if (images.length)
                    setHistory((current) => ({
                        ...snapshot,
                        images: [...images, ...(current?.images ?? EMPTY)],
                    }));
                cursor =
                    page.hasMore && page.nextCursor !== cursor
                        ? (page.nextCursor ?? undefined)
                        : undefined;
                failures = 0;
            }
        }
        // A delta reconnect keeps the snapshot. Resume at the first missing page.
        function resume() {
            if (!cursor || reading || cancelled) return;
            clearTimeout(retry);
            reading = true;
            void read()
                .catch(() => {
                    // A timeout need not disconnect the socket. Retry only the missing page.
                    const delay = RETRY_DELAYS_MS[failures++];
                    if (!cancelled && delay !== undefined) retry = setTimeout(resume, delay);
                })
                .finally(() => {
                    reading = false;
                });
        }
        const off = transport.onReconnect?.(() => {
            failures = 0;
            resume();
        });
        resume();
        return () => {
            cancelled = true;
            clearTimeout(retry);
            off?.();
        };
    }, [epoch, sessionKey, sessionId, transport]);

    const cacheRef = useRef<ChatImagesCache | null>(null);
    return useSdkSessionStore((s) => {
        const session = sessionKey ? s.sessions[sessionKey] : undefined;
        const order = session?.itemOrder;
        const itemsById = session?.itemsById;
        const cached = cacheRef.current;

        if (
            cached &&
            cached.sessionKey === sessionKey &&
            cached.order === order &&
            cached.earlier === earlier &&
            cached.cwd === cwd &&
            cached.windows === windows
        ) {
            if (cached.itemsById === itemsById) {
                return cached.result;
            }
            // Only `itemsById` changed (an existing item updated via delta).
            // Check only image-capable items so non-media deltas short-circuit without
            // walking the transcript or re-rendering consumers.
            let nextMediaItems: (SdkTurnItem | undefined)[] | null = null;
            let nextItemImages: (readonly MediaItem[])[] | null = null;
            let imagesChanged = false;
            const { mediaIds, mediaItems, itemImages } = cached;
            for (let i = 0; i < mediaIds.length; i++) {
                const id = mediaIds[i];
                const prevItem = mediaItems[i];
                const nextItem = id !== undefined ? itemsById?.[id] : undefined;
                if (nextItem === prevItem) continue;
                if (!nextMediaItems) nextMediaItems = mediaItems.slice();
                nextMediaItems[i] = nextItem;
                if (
                    prevItem?.kind === "tool_call" &&
                    nextItem?.kind === "tool_call" &&
                    prevItem.outputImages === nextItem.outputImages
                ) {
                    continue;
                }
                const prevImages = itemImages[i] ?? EMPTY;
                const nextImages = nextItem ? chatImages(nextItem) : EMPTY;
                if (!sameMediaItems(prevImages, nextImages)) {
                    if (!nextItemImages) nextItemImages = itemImages.slice();
                    nextItemImages[i] = nextImages;
                    imagesChanged = true;
                }
            }
            const resolvedMediaItems = nextMediaItems ?? mediaItems;
            const resolvedItemImages = nextItemImages ?? itemImages;
            if (!imagesChanged) {
                cacheRef.current = {
                    ...cached,
                    itemsById,
                    mediaItems: resolvedMediaItems,
                    itemImages: resolvedItemImages,
                };
                return cached.result;
            }
            const nextNonEmpty = resolvedItemImages.filter((group) => group.length > 0);
            const candidate = buildUniqueImages(earlier, nextNonEmpty, cwd, windows);
            const result = sameMediaItems(cached.result, candidate) ? cached.result : candidate;
            cacheRef.current = {
                ...cached,
                itemsById,
                mediaItems: resolvedMediaItems,
                itemImages: resolvedItemImages,
                nonEmptyGroups: nextNonEmpty,
                result,
            };
            return result;
        }

        const mediaIds: string[] = [];
        const mediaItems: (SdkTurnItem | undefined)[] = [];
        const itemImages: (readonly MediaItem[])[] = [];
        const nonEmptyGroups: (readonly MediaItem[])[] = [];
        if (itemsById && order) {
            for (const id of order) {
                const item = itemsById[id];
                if (item && !canHaveChatImages(item)) continue;
                mediaIds.push(id);
                mediaItems.push(item);
                const images = item ? chatImages(item) : EMPTY;
                itemImages.push(images);
                if (images.length > 0) nonEmptyGroups.push(images);
            }
        }

        let result: MediaItem[];
        if (
            cached &&
            cached.earlier === earlier &&
            cached.cwd === cwd &&
            cached.windows === windows &&
            sameImageGroups(cached.nonEmptyGroups, nonEmptyGroups)
        ) {
            result = cached.result;
        } else {
            const candidate = buildUniqueImages(earlier, nonEmptyGroups, cwd, windows);
            result = cached && sameMediaItems(cached.result, candidate) ? cached.result : candidate;
        }

        cacheRef.current = {
            sessionKey,
            order,
            itemsById,
            earlier,
            cwd,
            windows,
            mediaIds,
            mediaItems,
            itemImages,
            nonEmptyGroups,
            result,
        };
        return result;
    });
}
