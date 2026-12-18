import { requireOptionalNativeModule } from "expo";

export type ThumbnailResult =
    { uri: string; width: number; height: number } | { error: "too-large" | "unreadable" };

interface ThumbnailBudget {
    maxPixels: number;
    maxFrames: number;
}

interface NativeMediaViewerModule {
    makeThumbnail(
        fileUri: string,
        outputUri: string,
        maxPixel: number,
        budget: ThumbnailBudget,
    ): Promise<ThumbnailResult>;
}

const native = requireOptionalNativeModule<NativeMediaViewerModule>("TaskflowMediaViewer");

/**
 * A bounded thumbnail of the image at `fileUri`, written next to `outputUri` (".png" or ".jpg"
 * appended). ImageIO checks the budget from the header before decoding anything. A dev client
 * built before the module existed reports every image unreadable.
 */
export function makeThumbnail(
    fileUri: string,
    outputUri: string,
    maxPixel: number,
    budget: ThumbnailBudget,
): Promise<ThumbnailResult> {
    if (!native) return Promise.resolve({ error: "unreadable" });
    return native.makeThumbnail(fileUri, outputUri, maxPixel, budget);
}
