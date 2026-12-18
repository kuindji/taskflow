import type { MediaItem } from "@taskflow/session-ui/core";
import { createContext, useContext } from "react";

interface MessageMedia {
    /** Opens the viewer on `item` within its message's gallery (the item goes first if missing). */
    openItem(item: MediaItem): void;
}

const noop = (): void => {};

/**
 * One Markdown message's media, provided by `ThemedMarkdown` around its renderer: block images
 * and native image/link taps page through this message's gallery, never another message's.
 */
export const MessageMediaContext = createContext<MessageMedia>({ openItem: noop });

export function useMessageMedia(): MessageMedia {
    return useContext(MessageMediaContext);
}
