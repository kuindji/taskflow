// Ported from t3code (MIT): apps/web/src/components/chat/MessagesTimeline.logic.ts at 9fee7d719e (viewedImagesRows: a work group's viewed images, each path once, pending until the read completes).
import type { SdkHtmlRender, SdkOutputImage, SdkTurnItem } from "@taskflow/shared";
import { mediaItemFromFilePath, type MediaItem } from "./media-items";

export interface WorkGroupMedia {
    /** Image paths the group read, first-read order, each once; pending until a read completes. */
    viewed: { path: string; pending: boolean }[];
    outputImages: { itemId: string; images: SdkOutputImage[] }[];
}

/** A `file_read` of an image path shows the image; other reads show text. */
export function viewedImageItem(path: string): MediaItem | null {
    const item = mediaItemFromFilePath(path);
    return item?.kind === "image" ? item : null;
}

/** Failed reads are left out: the file may not be there. */
export function collectWorkGroupMedia(
    itemIds: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
): WorkGroupMedia {
    const viewed = new Map<string, boolean>();
    const outputImages: WorkGroupMedia["outputImages"] = [];
    for (const id of itemIds) {
        const item = itemsById[id];
        if (item?.kind === "file_read") {
            if (item.status === "failed" || !viewedImageItem(item.path)) continue;
            const pending = item.status === "running";
            viewed.set(item.path, (viewed.get(item.path) ?? true) && pending);
        } else if (item?.kind === "tool_call" && item.outputImages?.length) {
            outputImages.push({ itemId: item.id, images: item.outputImages });
        }
    }
    return {
        viewed: Array.from(viewed, ([path, pending]) => ({ path, pending })),
        outputImages,
    };
}

export interface WorkGroupRender {
    itemId: string;
    render: SdkHtmlRender;
}

/** Completed `html_render` tool calls in item order, shown after the collapsed work group. */
export function collectWorkGroupRenders(
    itemIds: readonly string[],
    itemsById: Readonly<Record<string, SdkTurnItem | undefined>>,
): WorkGroupRender[] {
    const renders: WorkGroupRender[] = [];
    for (const id of itemIds) {
        const item = itemsById[id];
        if (item?.kind === "tool_call" && item.status === "completed" && item.htmlRender) {
            renders.push({ itemId: item.id, render: item.htmlRender });
        }
    }
    return renders;
}
