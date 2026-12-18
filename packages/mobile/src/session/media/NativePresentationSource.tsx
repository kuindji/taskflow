import type { MediaItem } from "@taskflow/session-ui/core";
import { useEffect, type ReactElement } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import { mountPresentationSource, viewerSourceId } from "../../lib/viewer-items";
import { NativePresentationSource } from "../../native/media-viewer";

/**
 * The shown thumbnail of a media item (its only child): the full-screen viewer opens from it,
 * closes into it and redraws an SVG from it. Mount it only around pixels, not a placeholder.
 */
export function PresentationSource(props: {
    item: MediaItem;
    style?: StyleProp<ViewStyle>;
    children: ReactElement;
}): ReactElement {
    const identifier = viewerSourceId(props.item);
    useEffect(() => mountPresentationSource(identifier), [identifier]);
    return (
        <NativePresentationSource
            identifier={identifier}
            collapsableChildren={false}
            {...(props.style ? { style: props.style } : {})}>
            {props.children}
        </NativePresentationSource>
    );
}
