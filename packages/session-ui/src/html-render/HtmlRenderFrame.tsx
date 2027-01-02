// Ported from t3code (MIT): apps/web/src/components/chat/HtmlRenderFrame.tsx at 6e8a3394 (inline HTML render frame).
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
    HTML_RENDER_COLUMN_WIDTH,
    HTML_RENDER_FULLSCREEN_PARAM,
    htmlRenderFrameHeight,
    type SdkHtmlRender,
    type SdkMediaResource,
} from "@taskflow/shared";
import { useMediaUrl, useSessionMedia, type SessionMedia } from "../media/media-context";
import { HtmlRenderDialog } from "./HtmlRenderDialog";
import { HtmlRenderDocument } from "./HtmlRenderDocument";
import { recoverHtmlRenderUrl, type FrozenHtmlRenderUrl } from "./recover-url";

const MIN_URL_LIFE_MS = 5 * 60_000;
const MAX_MEASURED_CONTENT_HEIGHTS = 200;

// The height each render's page last reported, so a remounted frame opens at it before its page loads.
const measuredContentHeights = new Map<string, number>();

function rememberContentHeight(renderId: string, height: number): void {
    measuredContentHeights.delete(renderId);
    measuredContentHeights.set(renderId, height);
    if (measuredContentHeights.size > MAX_MEASURED_CONTENT_HEIGHTS) {
        const oldest = measuredContentHeights.keys().next().value;
        if (oldest !== undefined) measuredContentHeights.delete(oldest);
    }
}

function HtmlRenderFrameBody({
    itemId,
    render,
    media,
}: {
    itemId: string;
    render: SdkHtmlRender;
    media: SessionMedia;
}): ReactElement {
    const { renderId, title } = render;
    const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
    const [contentHeight, setContentHeight] = useState<number | undefined>(() =>
        measuredContentHeights.get(renderId),
    );
    const height = htmlRenderFrameHeight(render, width, contentHeight);

    const observeBox = useCallback((box: HTMLDivElement | null) => {
        if (!box) return;
        if (box.clientWidth > 0) setWidth(box.clientWidth);
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(([entry]) => {
            if (!entry) return;
            const next = Math.round(entry.contentRect.width);
            if (next > 0) setWidth(next);
        });
        observer.observe(box);
        return () => observer.disconnect();
    }, []);

    const resource: SdkMediaResource = useMemo(
        () => ({ kind: "html-render", renderId }),
        [renderId],
    );

    const [frozen, setFrozen] = useState<FrozenHtmlRenderUrl | null>(null);
    const [frameFailed, setFrameFailed] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [retryFailed, setRetryFailed] = useState(false);
    const [expanded, setExpanded] = useState<{ src: string; expiresAt: number } | null>(null);
    const [openingFullscreen, setOpeningFullscreen] = useState(false);
    const [fullscreenFailed, setFullscreenFailed] = useState(false);

    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const urlState = useMediaUrl(resource);
    if (frozen === null && urlState?.status === "ready") {
        setFrozen({ url: urlState.url, expiresAt: urlState.expiresAt, attempt: 0 });
    }

    const unavailable =
        !retrying &&
        (frameFailed || (frozen === null && (retryFailed || urlState?.status === "unavailable")));

    const handleRetry = () => {
        const cache = media.cache;
        if (!cache || retrying) return;
        setRetrying(true);
        setRetryFailed(false);
        setFullscreenFailed(false);
        void recoverHtmlRenderUrl(cache, media.sessionId, resource, frozen).then(
            (next) => {
                if (!mountedRef.current) return;
                setFrozen(next);
                setFrameFailed(false);
                setRetrying(false);
            },
            () => {
                if (!mountedRef.current) return;
                setRetryFailed(true);
                setRetrying(false);
            },
        );
    };

    const handleOpenFullscreen = () => {
        if (!frozen || openingFullscreen) return;
        setOpeningFullscreen(true);
        setFullscreenFailed(false);
        const resolveUrl = async (): Promise<{ url: string; expiresAt: number }> => {
            if (frozen.expiresAt - Date.now() >= MIN_URL_LIFE_MS) {
                return { url: frozen.url, expiresAt: frozen.expiresAt };
            }
            if (!media.cache) throw new Error("Media cache unavailable");
            const fresh = await media.cache.mintFresh(media.sessionId, resource);
            return { url: fresh.url, expiresAt: fresh.expiresAt };
        };
        void resolveUrl().then(
            ({ url, expiresAt }) => {
                if (!mountedRef.current) return;
                const parsed = new URL(url, window.location.href);
                parsed.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
                setExpanded({ src: parsed.href, expiresAt });
                setOpeningFullscreen(false);
            },
            () => {
                if (!mountedRef.current) return;
                setFullscreenFailed(true);
                setOpeningFullscreen(false);
            },
        );
    };

    const renderKey = frozen ? `${frozen.url}:${frozen.attempt}` : null;

    return (
        <div
            data-html-render-frame=""
            data-item-id={itemId}
            data-render-key={renderKey ?? undefined}
            className="border-border/60 bg-background overflow-hidden rounded-xl border">
            <div className="border-border/50 bg-card/40 flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
                <span className="text-foreground truncate font-medium">{title}</span>
                <div className="flex shrink-0 items-center gap-2">
                    {fullscreenFailed ? (
                        <span className="text-destructive">Page unavailable</span>
                    ) : null}
                    {frozen !== null && !frameFailed ? (
                        <button
                            type="button"
                            aria-label="Full screen"
                            disabled={openingFullscreen}
                            onClick={handleOpenFullscreen}
                            className="text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-ring inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition-colors focus-visible:outline-2 disabled:opacity-50">
                            <svg
                                aria-hidden
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                className="size-3.5">
                                <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                            </svg>
                            <span>Full screen</span>
                        </button>
                    ) : null}
                </div>
            </div>
            <div ref={observeBox} className="relative" style={{ height }}>
                {frozen !== null && !frameFailed && !retrying ? (
                    <HtmlRenderDocument
                        key={renderKey}
                        src={frozen.url}
                        title={title}
                        className="block size-full"
                        containScroll
                        onContentHeight={(next) => {
                            rememberContentHeight(renderId, next);
                            setContentHeight(next);
                        }}
                        onError={() => setFrameFailed(true)}
                    />
                ) : unavailable ? (
                    <div
                        role="alert"
                        className="text-muted-foreground flex size-full flex-col items-center justify-center gap-2 px-4 text-center text-xs">
                        <span>Page unavailable</span>
                        <button
                            type="button"
                            onClick={handleRetry}
                            disabled={!media.cache}
                            className="border-border bg-secondary text-foreground hover:bg-secondary/80 focus-visible:outline-ring rounded-md border px-2.5 py-1 text-xs font-medium focus-visible:outline-2 disabled:opacity-50">
                            Retry
                        </button>
                    </div>
                ) : (
                    <div
                        aria-busy="true"
                        className="text-muted-foreground flex size-full items-center justify-center text-xs">
                        Loading page…
                    </div>
                )}
            </div>
            {expanded !== null ? (
                <HtmlRenderDialog
                    src={expanded.src}
                    expiresAt={expanded.expiresAt}
                    render={render}
                    onClose={() => setExpanded(null)}
                />
            ) : null}
        </div>
    );
}

export const HtmlRenderFrame = memo(function HtmlRenderFrame({
    itemId,
    render,
}: {
    itemId: string;
    render: SdkHtmlRender;
}): ReactElement | null {
    const media = useSessionMedia();
    if (!media?.htmlRenderSupported) return null;
    return <HtmlRenderFrameBody itemId={itemId} render={render} media={media} />;
});
