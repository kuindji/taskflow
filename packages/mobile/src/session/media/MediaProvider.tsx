import {
    SessionMediaContext,
    acquireMediaUrlCache,
    type MediaUrlCache,
    type SdkTransport,
    type SessionMedia,
} from "@taskflow/session-ui/core";
import {
    useEffect,
    useLayoutEffect,
    useMemo,
    useState,
    type ReactElement,
    type ReactNode,
} from "react";

import { useConnection } from "../../connection/useConnection";
import { mediaFileCache } from "../../native/media-file-store";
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
    const { media, readyEpoch, state } = useConnection();
    const machineId = "machine" in state ? state.machine.id : null;
    const origin = media?.origin ?? "";
    const supported = media?.readSupported ?? false;
    const attachmentsSupported = media?.attachmentsSupported ?? false;
    const [held, setHeld] = useState<HeldCache | null>(null);
    const [machineSet, setMachineSet] = useState(false);

    // The file cache needs the machine before any image asks for a file. Children's effects run
    // first (the renderer resolves images in a layout effect), so the chat mounts only once the
    // first machine is set; the re-render this causes happens before the screen is drawn. The
    // app sets it too on every switch (`useMediaMachine`); setting the same machine is a no-op.
    useLayoutEffect(() => {
        if (machineId === null) return;
        mediaFileCache().setMachine(machineId);
        setMachineSet(true);
    }, [machineId]);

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
                {machineSet || machineId === null ? props.children : null}
            </MobileMediaContext.Provider>
        </SessionMediaContext.Provider>
    );
}
