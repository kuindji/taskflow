import { isAbsolutePath, joinRelative, type SdkTurnItem } from "@taskflow/shared";
import { messageMediaItems, type MediaItem } from "./media-items";
import { viewedImageItem } from "./work-group-media";

// Stream updates replace the changed row. Avoid parsing the rest of the transcript again.
const byItem = new WeakMap<SdkTurnItem, MediaItem[]>();
const empty: MediaItem[] = [];

/** Compare paths as the session's backend would, leaving the original resource and cache key intact. */
export function chatImageKey(image: MediaItem, cwd: string | null | undefined, windows: boolean) {
    if (!image.path || !cwd || !isAbsolutePath(cwd)) return image.key;
    // A backslash in a POSIX filename is literal. joinRelative treats it as a separator.
    if (!windows && (image.path.includes("\\") || cwd.includes("\\"))) return image.key;
    const path = joinRelative(cwd, image.path, { decode: false });
    return "file:" + (windows ? path.toLowerCase() : path);
}

export function chatImages(item: SdkTurnItem): MediaItem[] {
    const cached = byItem.get(item);
    if (cached) return cached;
    const images = candidates(item).filter((media) => media.kind === "image");
    byItem.set(item, images);
    return images;
}

function candidates(item: SdkTurnItem): MediaItem[] {
    switch (item.kind) {
        case "user_message":
            return messageMediaItems({ attachments: item.attachments });
        case "assistant_message":
            return messageMediaItems({
                markdown: item.text,
                // Wait for complete link destinations. Embeds and generated images still appear live.
                includeFileLinks: !item.streaming,
                generatedImages: item.generatedImages,
            });
        case "proposed_plan":
            return messageMediaItems({
                markdown: item.markdown,
                includeFileLinks: !item.streaming,
            });
        case "file_read": {
            const image = item.status === "completed" && viewedImageItem(item.path);
            return image ? [image] : empty;
        }
        case "tool_call":
            return item.outputImages?.length
                ? messageMediaItems({
                      outputImages: [{ itemId: item.id, images: item.outputImages }],
                  })
                : empty;
        default:
            return empty;
    }
}
