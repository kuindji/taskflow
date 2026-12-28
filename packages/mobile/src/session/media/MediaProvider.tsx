import {
    SessionMediaContext,
    acquireMediaUrlCache,
    mediaItemFromFilePath,
    type MediaItem,
    type MediaUrlCache,
    type SdkTransport,
    type SessionMedia,
} from "@taskflow/session-ui/core";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useState,
    type ReactElement,
    type ReactNode,
} from "react";

import { useConnection } from "../../connection/useConnection";
import { mediaFileCache } from "../../native/media-file-store";
import { AudioSheet } from "./AudioSheet";
import { FilePreviewSheet } from "./FilePreviewSheet";
import { mediaViewerSession } from "./media-viewer-store";
import { MobileMediaContext, type MobileMedia } from "./mobile-media";

interface HeldCache {
    cache: MediaUrlCache;
    transport: SdkTransport;
    origin: string;
    supported: boolean;
}

/**
 * The chat's media: the shared URL cache of `(transport, origin, supported)`, taken again when
 * any of them changes (an old → new backend reconnect at the same origin turns media on), and
 * the viewer: images open in the native pager, a video in the native player, audio in a sheet.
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
    const htmlRenderSupported = media?.htmlRenderSupported ?? false;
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

    const [audioItem, setAudioItem] = useState<MediaItem | null>(null);
    const closeAudio = useCallback(() => setAudioItem(null), []);
    const openViewer = useCallback<SessionMedia["openViewer"]>(
        (items, index, opts) => {
            const target = mediaViewerSession().open({ sessionId, cache }, items, index, opts);
            if (target?.kind === "audio") setAudioItem(target.item);
        },
        [sessionId, cache],
    );

    const [file, setFile] = useState<{ path: string; line?: number } | null>(null);
    const onOpenFile = useCallback(
        (path: string, line?: number) => {
            const item = mediaItemFromFilePath(path);
            if (item) openViewer([item], 0);
            else setFile({ path, line });
        },
        [openViewer],
    );

    const value = useMemo<SessionMedia>(
        () => ({
            sessionId,
            cache,
            attachmentsSupported,
            htmlRenderSupported,
            openViewer,
            closeViewer: (items) => mediaViewerSession().close(items),
            host: { onOpenFile },
        }),
        [sessionId, cache, attachmentsSupported, htmlRenderSupported, openViewer, onOpenFile],
    );
    const mobile = useMemo<MobileMedia>(() => ({ generation }), [generation]);

    return (
        <SessionMediaContext.Provider value={value}>
            <MobileMediaContext.Provider value={mobile}>
                {machineSet || machineId === null ? props.children : null}
                {audioItem ? <AudioSheet item={audioItem} onClose={closeAudio} /> : null}
                {file ? (
                    <FilePreviewSheet
                        key={file.path}
                        {...file}
                        sessionId={sessionId}
                        transport={transport}
                        onClose={() => setFile(null)}
                    />
                ) : null}
            </MobileMediaContext.Provider>
        </SessionMediaContext.Provider>
    );
}
