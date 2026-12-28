import { useEffect, useMemo, useState } from "react";
import {
    MSG,
    type SdkSessionHistoryPagePayload,
    type SdkSessionHistoryPageResponse,
} from "@taskflow/shared";
import type { SdkTransport } from "../types";
import { useSdkSessionStore } from "../store/sdk-session-store";
import { chatImages } from "./chat-images";
import type { MediaItem } from "./media-items";

const EMPTY: MediaItem[] = [];
// Search pages outside the visible transcript without prepending them to the timeline.
// Older backends return ordinary history pages, which use the same item and cursor format.
export function useChatImages(
    sessionKey: string | null,
    sessionId: string,
    transport: SdkTransport | null,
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
            }
        }
        // A delta reconnect keeps the snapshot. Resume at the first missing page.
        function resume() {
            if (!cursor || reading || cancelled) return;
            reading = true;
            void read()
                .catch(() => {})
                .finally(() => {
                    reading = false;
                });
        }
        const off = transport.onReconnect?.(resume);
        resume();
        return () => {
            cancelled = true;
            off?.();
        };
    }, [epoch, sessionKey, sessionId, transport]);

    const order = useSdkSessionStore((s) =>
        sessionKey ? s.sessions[sessionKey]?.itemOrder : undefined,
    );
    const items = useSdkSessionStore((s) =>
        sessionKey ? s.sessions[sessionKey]?.itemsById : undefined,
    );
    return useMemo(() => {
        const unique = new Map(earlier.map((image) => [image.key, image]));
        if (items && order) {
            for (const id of order) {
                const item = items[id];
                if (item) for (const image of chatImages(item)) unique.set(image.key, image);
            }
        }
        return [...unique.values()];
    }, [earlier, order, items]);
}
