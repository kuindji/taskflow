import { useMemo, type ReactElement } from "react";

import { markdownBlockMedia } from "../../lib/markdown-media-route";
import { ChatAudio } from "./ChatAudio";
import { ChatImage } from "./ChatImage";
import { ChatVideo } from "./ChatVideo";
import { MediaUnavailable } from "./MediaUnavailable";

/**
 * An image paragraph of agent Markdown (`![alt](url)`), shown by what its URL names: video,
 * audio, or an image (extensionless URLs included). Reads its media from context, so the
 * renderer function that creates it never changes.
 */
export function MarkdownMediaBlock(props: { url: string; alt: string }): ReactElement {
    const media = useMemo(() => markdownBlockMedia(props.url), [props.url]);
    if (media === null) return <MediaUnavailable label="Image unavailable" />;
    switch (media.kind) {
        case "video":
            return <ChatVideo item={media.item} />;
        case "audio":
            return <ChatAudio item={media.item} />;
        case "image":
            return <ChatImage item={media.item} {...(props.alt ? { alt: props.alt } : {})} />;
    }
}
