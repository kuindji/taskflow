// Ported from t3code (MIT): apps/web/src/components/chat/ExpandedImageDialog.tsx at 9fee7d719e (wrap-around prev/next, arrow keys that pan a zoomed image first, a press that starts and ends on the empty area closes, focus returns to the opener, the "(i/n)" header, the unavailable state with "Open original").
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type KeyboardEvent,
    type ReactNode,
    type Ref,
    type SyntheticEvent,
} from "react";
import type { SdkMediaResource } from "@taskflow/shared";
import { flushSync } from "react-dom";
import { Dialog } from "radix-ui";
import { cn } from "../utils/cn";
import { MediaUnavailable } from "./ChatImage";
import { MediaActions } from "./MediaActions";
import { useSessionMedia } from "./media-context";
import { openExternalUrl } from "./open-external-url";
import type { MediaItem } from "./media-items";
import type { MediaUrlCache } from "./media-url-cache";
import { ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";

/** Pixels an arrow key scrolls a zoomed image. */
const PAN_STEP_PX = 40;
const PAN_KEYS: Record<string, [number, number]> = {
    ArrowLeft: [-PAN_STEP_PX, 0],
    ArrowRight: [PAN_STEP_PX, 0],
    ArrowUp: [0, -PAN_STEP_PX],
    ArrowDown: [0, PAN_STEP_PX],
};

const STATE_BOX_CLASS =
    "border-border/70 bg-background text-muted-foreground flex h-48 w-[min(92vw,32rem)] flex-col items-center justify-center gap-3 rounded-lg border p-6 text-center text-sm shadow-2xl";
const ICON_BUTTON_CLASS =
    "focus-visible:outline-ring inline-flex size-8 shrink-0 items-center justify-center rounded-md focus-visible:outline-2";

type ShownUrl =
    { status: "loading" } | { status: "ready"; url: string } | { status: "unavailable" };

/** What a mint answers for: a reattach (a new cache) or a navigation asks again. */
interface MintKey {
    cache: MediaUrlCache;
    sessionId: string;
    showing: number;
}

function sameMint(a: MintKey | null, b: MintKey | null): boolean {
    return (
        a !== null &&
        b !== null &&
        a.cache === b.cache &&
        a.sessionId === b.sessionId &&
        a.showing === b.showing
    );
}

interface MediaLightboxProps {
    /** Lets the desktop host keep native browser tabs behind the preview. */
    ref?: Ref<HTMLDivElement>;
    items: MediaItem[];
    index: number;
    /** Appended to the start item's URL (a media link's `#t=…`, an SVG's `#view`). */
    fragment?: string;
    onClose: () => void;
}

/**
 * The full-screen media viewer: one item at a time from `items`, starting at `index`. Every time
 * a resource item becomes current it gets a freshly minted URL; direct and local items load
 * their URI.
 */
export function MediaLightbox({
    ref,
    items,
    index: startIndex,
    fragment = "",
    onClose,
}: MediaLightboxProps) {
    const media = useSessionMedia();
    const cache = media?.cache ?? null;
    const sessionId = media?.sessionId ?? "";
    // Each navigation is a new showing, and a reattach a new cache: either mints again, and a
    // late answer (or a disposed cache's rejection) for an older key is dropped.
    const [nav, setNav] = useState({ offset: 0, showing: 0 });
    const [minted, setMinted] = useState<{ key: MintKey; url: ShownUrl } | null>(null);
    /** The URL that failed to load, in the showing it failed in. */
    const [loadError, setLoadError] = useState<{ showing: number; url: string } | null>(null);
    const mintedKeyRef = useRef<MintKey | null>(null);
    const currentKeyRef = useRef<MintKey | null>(null);
    /** The showing whose URL already failed once and was minted again. */
    const retriedKeyRef = useRef<MintKey | null>(null);
    /** Where a failed video or audio was, restored once its fresh URL loads in that showing. */
    const resumeAtRef = useRef<{ showing: number; time: number } | null>(null);
    const zoomableImageRef = useRef<ZoomableImageHandle>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    // Only a press that starts and ends on the empty area closes; a drag across it does not.
    const emptyAreaPressRef = useRef(false);
    const [returnFocus] = useState(() =>
        document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );

    const count = items.length;
    const index = count > 0 ? (((startIndex + nav.offset) % count) + count) % count : 0;
    const item = items[index];
    const resource = item?.source.kind === "resource" ? item.source.resource : null;

    const mint = useCallback((key: MintKey, mediaResource: SdkMediaResource) => {
        const settle = (url: ShownUrl) => {
            if (sameMint(currentKeyRef.current, key)) setMinted({ key, url });
        };
        key.cache.mintFresh(key.sessionId, mediaResource).then(
            ({ url }) => settle({ status: "ready", url }),
            () => settle({ status: "unavailable" }),
        );
    }, []);

    const mintKey = cache ? { cache, sessionId, showing: nav.showing } : null;
    useEffect(() => {
        const key = cache ? { cache, sessionId, showing: nav.showing } : null;
        currentKeyRef.current = key;
        if (!resource || !key || sameMint(mintedKeyRef.current, key)) return;
        mintedKeyRef.current = key;
        mint(key, resource);
    }, [cache, sessionId, resource, nav.showing, mint]);

    // The host unmounts the dialog outright; focus goes back to what opened it.
    const close = () => {
        flushSync(onClose);
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };

    const navigate = (direction: -1 | 1) => {
        setNav((current) => ({ offset: current.offset + direction, showing: current.showing + 1 }));
    };

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || event.target instanceof HTMLMediaElement) return;
        const pan = PAN_KEYS[event.key];
        if (pan && zoomableImageRef.current?.pan(pan[0], pan[1])) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (count <= 1) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        navigate(event.key === "ArrowLeft" ? -1 : 1);
    };

    if (!item) return null;

    let url: ShownUrl;
    if (item.source.kind !== "resource") url = { status: "ready", url: item.source.uri };
    else if (minted && sameMint(minted.key, mintKey)) url = minted.url;
    else url = { status: "loading" };

    const readyUrl =
        url.status !== "ready" ? null : index === startIndex ? `${url.url}${fragment}` : url.url;
    const shownUrl =
        readyUrl !== null && loadError?.showing === nav.showing && loadError.url === readyUrl
            ? null
            : readyUrl;
    // A minted URL can expire while the viewer stays open (a paused video's next Range request):
    // the first failure of a video or audio in a showing mints once more; a second one shows
    // unavailable. An image fetches its URL once, so its failure is the file's, not the URL's.
    const onError = (event?: SyntheticEvent<HTMLElement>) => {
        if (readyUrl === null) return;
        const key = currentKeyRef.current;
        if (
            item.kind !== "image" &&
            resource &&
            key &&
            minted &&
            sameMint(minted.key, key) &&
            !sameMint(retriedKeyRef.current, key)
        ) {
            retriedKeyRef.current = key;
            const target = event?.currentTarget;
            const time = target instanceof HTMLMediaElement ? target.currentTime : 0;
            resumeAtRef.current = { showing: nav.showing, time };
            mint(key, resource);
            return;
        }
        setLoadError({ showing: nav.showing, url: readyUrl });
    };
    const onLoadedMetadata = (event: SyntheticEvent<HTMLMediaElement>) => {
        const resume = resumeAtRef.current;
        if (!resume || resume.showing !== nav.showing) return;
        resumeAtRef.current = null;
        if (resume.time > 0) event.currentTarget.currentTime = resume.time;
    };
    const originalUrl =
        item.source.kind === "direct" && /^https?:/i.test(item.source.uri) ? item.source.uri : null;

    // The current item's element: the one place a later wrapper (media actions) goes around.
    let content: ReactNode;
    if (url.status === "loading") {
        content = (
            <div aria-busy="true" aria-label={`Loading ${item.name}`} className={STATE_BOX_CLASS} />
        );
    } else if (shownUrl === null) {
        content = (
            <div role="alert" className={STATE_BOX_CLASS}>
                <MediaUnavailable kind={item.kind} />
                {originalUrl ? (
                    <a
                        href={originalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        // Electron would open a link's new window as an app window.
                        onClick={(event) => {
                            event.preventDefault();
                            openExternalUrl(media?.host ?? {}, originalUrl);
                        }}
                        className="border-border bg-muted text-foreground hover:bg-muted/80 rounded-md border px-3 py-1.5 text-xs font-medium">
                        Open original
                    </a>
                ) : null}
            </div>
        );
    } else if (item.kind === "video") {
        content = (
            <video
                key={nav.showing}
                src={shownUrl}
                controls
                autoPlay
                playsInline
                aria-label={item.name}
                onError={onError}
                onLoadedMetadata={onLoadedMetadata}
                className="border-border/70 max-h-[min(86vh,calc(100vh-160px))] max-w-[92vw] rounded-lg border bg-black shadow-2xl sm:max-w-[calc(92vw-96px)]"
            />
        );
    } else if (item.kind === "audio") {
        content = (
            <audio
                key={nav.showing}
                src={shownUrl}
                controls
                aria-label={item.name}
                onError={onError}
                onLoadedMetadata={onLoadedMetadata}
                className="w-[min(92vw,32rem)]"
            />
        );
    } else {
        content = (
            <ZoomableImage
                key={nav.showing}
                ref={zoomableImageRef}
                src={shownUrl}
                alt={item.name}
                isSvg={item.isSvg}
                onError={onError}
            />
        );
    }

    return (
        <Dialog.Root
            open
            onOpenChange={(open) => {
                if (!open) close();
            }}>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
                <Dialog.Content
                    ref={ref}
                    data-slot="dialog-content"
                    aria-describedby={undefined}
                    onKeyDown={onKeyDown}
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        closeButtonRef.current?.focus();
                    }}
                    // Focus is returned by `close`, after the host unmounts the dialog.
                    onCloseAutoFocus={(event) => event.preventDefault()}
                    onPointerDown={(event) => {
                        emptyAreaPressRef.current = event.target === event.currentTarget;
                    }}
                    // A press released on the image still clicks the content, their common ancestor.
                    onPointerUp={(event) => {
                        if (event.target !== event.currentTarget) emptyAreaPressRef.current = false;
                    }}
                    onClick={(event) => {
                        if (emptyAreaPressRef.current && event.target === event.currentTarget)
                            close();
                        emptyAreaPressRef.current = false;
                    }}
                    className="fixed inset-0 z-50 flex items-center justify-center outline-none [-webkit-app-region:no-drag]">
                    <Dialog.Title className="sr-only">
                        {item.kind === "image"
                            ? "Image preview"
                            : item.kind === "video"
                              ? "Video preview"
                              : "Audio preview"}
                    </Dialog.Title>
                    {count > 1 ? (
                        <NavButton
                            side="left"
                            label="Previous media"
                            onClick={() => navigate(-1)}
                        />
                    ) : null}
                    {/* Layout only: a press on its empty space (beside a narrow image) reaches the
                        content and closes; the item and the controls take their own. */}
                    <div
                        data-lightbox-frame=""
                        className="pointer-events-none relative flex max-h-full max-w-[92vw] flex-col items-center">
                        <div
                            data-lightbox-header=""
                            className="pointer-events-none mb-2 flex w-full min-w-[min(14rem,92vw)] items-center gap-2">
                            <span
                                data-lightbox-title=""
                                className="pointer-events-auto me-auto truncate text-sm font-medium text-white/90"
                                aria-live="polite"
                                aria-atomic="true">
                                {item.name}
                                {count > 1 ? ` (${index + 1}/${count})` : ""}
                            </span>
                            <button
                                ref={closeButtonRef}
                                type="button"
                                onClick={close}
                                aria-label="Close preview"
                                className={cn(
                                    ICON_BUTTON_CLASS,
                                    "pointer-events-auto text-white/90 hover:bg-white/10 hover:text-white",
                                )}>
                                <Icon path="M18 6 6 18M6 6l12 12" />
                            </button>
                        </div>
                        {/* A preview that can't decode (TIFF) can still be saved or opened. */}
                        <MediaActions item={item} previewFailed={shownUrl === null}>
                            <div data-lightbox-item="" className="pointer-events-auto contents">
                                {content}
                            </div>
                        </MediaActions>
                    </div>
                    {count > 1 ? (
                        <NavButton side="right" label="Next media" onClick={() => navigate(1)} />
                    ) : null}
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

function Icon({ path }: { path: string }) {
    return (
        <svg
            aria-hidden
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-5">
            <path d={path} />
        </svg>
    );
}

function NavButton({
    side,
    label,
    onClick,
}: {
    side: "left" | "right";
    label: string;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            onClick={onClick}
            className={cn(
                ICON_BUTTON_CLASS,
                "absolute top-1/2 size-10 -translate-y-1/2 rounded-full bg-black/40 text-white/90 hover:bg-black/60 hover:text-white",
                side === "left" ? "left-3" : "right-3",
            )}>
            <Icon path={side === "left" ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
        </button>
    );
}
