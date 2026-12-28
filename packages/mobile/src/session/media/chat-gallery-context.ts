import type { MediaItem, SdkTransport } from "@taskflow/session-ui/core";
import { createContext, useContext, useEffect, type Dispatch, type SetStateAction } from "react";

export interface GalleryEntry {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    images: MediaItem[];
}

export const GalleryContext = createContext<Dispatch<SetStateAction<GalleryEntry | null>> | null>(
    null,
);

/** Freeze the list at opening so a resync can't tear down the gallery during pagination. */
export function useGalleryOpener(
    sessionKey: string | null,
    sessionId: string,
    transport: SdkTransport | null,
    dismissKey?: string | number,
) {
    const setEntry = useContext(GalleryContext);
    useEffect(
        () => () => {
            setEntry?.((current) => (current?.sessionKey === sessionKey ? null : current));
        },
        [sessionKey, transport, dismissKey, setEntry],
    );
    return (images: MediaItem[]) => {
        if (sessionKey && transport && images.length)
            setEntry?.({ sessionKey, sessionId, transport, images });
    };
}
