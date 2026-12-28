import {
    createContext,
    memo,
    useContext,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
    MSG,
    type SdkSessionHistoryPagePayload,
    type SdkSessionHistoryPageResponse,
} from "@taskflow/shared";
import {
    useMediaItemUrl,
    useSeen,
    useSdkSessionStore,
    useSessionMedia,
    type MediaItem,
    type SdkTransport,
} from "@taskflow/session-ui";
import { Button } from "@/components/ui/button";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { chatImages } from "./chat-images";

// Only the focused SDK pane contributes a button. Keep its state and viewer in the pane.
const Header = createContext<HTMLElement | null>(null);
const HeaderRef = createContext<((node: HTMLElement | null) => void) | null>(null);

export function ChatGalleryHost({ children }: { children: ReactNode }) {
    const [target, setTarget] = useState<HTMLElement | null>(null);
    return (
        <HeaderRef value={setTarget}>
            <Header value={target}>{children}</Header>
        </HeaderRef>
    );
}

export function ChatGallerySlot() {
    return <span className="contents" ref={useContext(HeaderRef)} />;
}

interface GalleryProps {
    focused: boolean;
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
}

// Search pages outside the visible transcript without prepending them to the timeline.
// Older backends return ordinary history pages, which use the same item and cursor format.
function useEarlierImages({ sessionKey, sessionId, transport }: GalleryProps) {
    const epoch = useSdkSessionStore((s) => s.sessions[sessionKey]?.snapshotEpoch);
    const [earlier, setEarlier] = useState<MediaItem[]>([]);
    useEffect(() => {
        let cancelled = false;
        setEarlier([]);
        let cursor = useSdkSessionStore.getState().sessions[sessionKey]?.historyCursor;
        if (!cursor) return;
        let reading = false;
        async function read() {
            while (cursor && !cancelled) {
                const payload: SdkSessionHistoryPagePayload = {
                    sessionId,
                    cursor,
                    imageCandidatesOnly: true,
                };
                const page = await transport.sendRequest<SdkSessionHistoryPageResponse>(
                    MSG.SDK_SESSION_HISTORY_PAGE,
                    payload,
                );
                if (cancelled) return;
                const images = page.items.flatMap(chatImages);
                if (images.length) setEarlier((current) => [...images, ...current]);
                cursor =
                    page.hasMore && page.nextCursor !== cursor
                        ? (page.nextCursor ?? undefined)
                        : undefined;
            }
        }
        // A delta reconnect keeps the snapshot. Resume at the first missing page.
        function resume() {
            if (!cursor || reading || cancelled) return;
            reading = true;
            void read()
                .catch(() => {})
                .finally(() => {
                    reading = false;
                });
        }
        const off = transport.onReconnect?.(resume);
        resume();
        return () => {
            cancelled = true;
            off?.();
        };
    }, [epoch, sessionKey, sessionId, transport]);
    return earlier;
}

export function ChatGallery(props: GalleryProps) {
    const earlier = useEarlierImages(props);
    return props.focused ? (
        <FocusedGallery sessionKey={props.sessionKey} earlier={earlier} />
    ) : null;
}

function FocusedGallery({ sessionKey, earlier }: { sessionKey: string; earlier: MediaItem[] }) {
    const target = useContext(Header);
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const panelId = useId();
    const order = useSdkSessionStore((s) => s.sessions[sessionKey]?.itemOrder);
    const items = useSdkSessionStore((s) => s.sessions[sessionKey]?.itemsById);
    const images = useMemo(() => {
        const unique = new Map(earlier.map((image) => [image.key, image]));
        if (items && order) {
            for (const id of order) {
                const item = items[id];
                if (item) for (const image of chatImages(item)) unique.set(image.key, image);
            }
        }
        return [...unique.values()];
    }, [earlier, order, items]);

    if (!target || !images.length) return null;
    const label = open ? "Hide chat gallery" : "Show chat gallery";
    const close = () => {
        setOpen(false);
        trigger.current?.focus();
    };
    return (
        <>
            {createPortal(
                <Button
                    ref={trigger}
                    variant={open ? "secondary" : "ghost"}
                    size="icon-xs"
                    onClick={() => setOpen(!open)}
                    aria-label={label}
                    aria-expanded={open}
                    aria-controls={open ? panelId : undefined}
                    tooltip={label}
                    tooltipSide="bottom"
                    className="ml-auto [-webkit-app-region:no-drag]">
                    <PenIcon name="images" className="size-4" />
                </Button>,
                target,
            )}
            {open && (
                <aside
                    id={panelId}
                    aria-label="Chat gallery"
                    className="bg-card border-border absolute inset-y-0 right-0 z-20 flex w-72 max-w-full flex-col border-l shadow-lg @min-[42rem]:static @min-[42rem]:w-[clamp(15rem,30%,22rem)] @min-[42rem]:shrink-0 @min-[42rem]:shadow-none"
                    onKeyDown={(event) => {
                        if (event.key === "Escape") {
                            event.stopPropagation();
                            close();
                        }
                    }}>
                    <div className="flex h-9 shrink-0 items-center gap-2 pr-1.5 pl-3 text-xs">
                        <h2 className="font-medium">Chat gallery</h2>
                        <span className="text-muted-foreground tabular-nums">{images.length}</span>
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            className="ml-auto"
                            aria-label="Close chat gallery"
                            onClick={close}>
                            <PenIcon name="close" className="size-4" />
                        </Button>
                    </div>
                    <div className="grid min-h-0 grid-cols-2 content-start gap-x-2 gap-y-3 overflow-y-auto overscroll-contain p-2">
                        {images.map((image, index) => (
                            <GalleryImage
                                key={image.key}
                                image={image}
                                index={index}
                                images={images}
                            />
                        ))}
                    </div>
                </aside>
            )}
        </>
    );
}

function GalleryImage({
    image,
    images,
    index,
}: {
    image: MediaItem;
    images: MediaItem[];
    index: number;
}) {
    const media = useSessionMedia();
    const [seen, ref] = useSeen();
    return (
        <button
            ref={ref}
            type="button"
            className="group focus-visible:outline-ring min-w-0 rounded-md text-left focus-visible:outline-2"
            aria-label={`Preview ${image.name}`}
            title={image.path ?? image.name}
            onClick={() => media?.openViewer(images, index)}>
            <span className="bg-muted/50 group-hover:bg-muted flex aspect-square items-center justify-center overflow-hidden rounded-md">
                {seen || image.source.kind === "direct" ? <Thumbnail image={image} /> : null}
            </span>
            <span className="text-muted-foreground group-hover:text-foreground mt-1 block truncate text-[11px]">
                {image.name}
            </span>
        </button>
    );
}

const Thumbnail = memo(function Thumbnail({ image }: { image: MediaItem }) {
    const { state, onLoadError } = useMediaItemUrl(image);
    return state.status === "ready" ? (
        <img
            alt=""
            src={state.url}
            onError={onLoadError}
            loading="lazy"
            decoding="async"
            className="size-full object-contain"
        />
    ) : state.status === "loading" ? (
        <PenIcon name="spinner" className="size-4 motion-safe:animate-spin" aria-label="Loading" />
    ) : (
        <span className="text-muted-foreground text-xs">Unavailable</span>
    );
});
