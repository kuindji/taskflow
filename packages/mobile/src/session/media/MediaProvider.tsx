import {
    SessionMediaContext,
    acquireMediaUrlCache,
    type MediaUrlCache,
    type SdkTransport,
    type SessionMedia,
} from "@taskflow/session-ui/core";
import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";

import { useConnection } from "../../connection/useConnection";
import { MobileMediaContext, type MobileMedia } from "./mobile-media";

interface HeldCache {
    cache: MediaUrlCache;
    transport: SdkTransport;
    origin: string;
    supported: boolean;
}

const noop = (): void => {};

/**
 * The chat's media: the shared URL cache of `(transport, origin, supported)`, taken again when
 * any of them changes (an old → new backend reconnect at the same origin turns media on).
 */
export function MediaProvider(props: {
    sessionId: string;
    transport: SdkTransport;
    children: ReactNode;
}): ReactElement {
    const { sessionId, transport } = props;
    const { media, readyEpoch } = useConnection();
    const origin = media?.origin ?? "";
    const supported = media?.readSupported ?? false;
    const attachmentsSupported = media?.attachmentsSupported ?? false;
    const [held, setHeld] = useState<HeldCache | null>(null);

    useEffect(() => {
        const { cache, release } = acquireMediaUrlCache(transport, origin, supported);
        const entry: HeldCache = { cache, transport, origin, supported };
        setHeld(entry);
        return () => {
            release();
            setHeld((current) => (current === entry ? null : current));
        };
    }, [transport, origin, supported]);

    const cache =
        held &&
        held.transport === transport &&
        held.origin === origin &&
        held.supported === supported
            ? held.cache
            : null;

    // The epoch drops to 0 during each handshake; keep the last ready one.
    const [generation, setGeneration] = useState(readyEpoch);
    if (readyEpoch !== 0 && readyEpoch !== generation) setGeneration(readyEpoch);

    const value = useMemo<SessionMedia>(
        () => ({
            sessionId,
            cache,
            attachmentsSupported,
            // The viewer arrives in Section 9.
            openViewer: noop,
            closeViewer: noop,
            host: {},
        }),
        [sessionId, cache, attachmentsSupported],
    );
    const mobile = useMemo<MobileMedia>(() => ({ generation }), [generation]);

    return (
        <SessionMediaContext.Provider value={value}>
            <MobileMediaContext.Provider value={mobile}>
                {props.children}
            </MobileMediaContext.Provider>
        </SessionMediaContext.Provider>
    );
}
