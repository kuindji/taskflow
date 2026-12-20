// Ported from t3code (MIT): apps/web/src/components/chat/HtmlRenderDialog.tsx at 6e8a3394 (full-screen HTML render dialog).
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import {
    HTML_RENDER_COLUMN_WIDTH,
    HTML_RENDER_FULLSCREEN_PARAM,
    htmlRenderFrameHeight,
    type SdkHtmlRender,
    type SdkMediaResource,
} from "@taskflow/shared";
import { cn } from "../utils/cn";
import { useSessionMedia } from "../media/media-context";
import { HtmlRenderDocument } from "./HtmlRenderDocument";
import { recoverHtmlRenderUrl, type FrozenHtmlRenderUrl } from "./recover-url";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 0.25;

const OVERLAY_BUTTON_CLASS =
    "focus-visible:outline-ring inline-flex items-center justify-center rounded-md text-white/90 hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2";

function withFullscreenParam(url: string): string {
    const parsed = new URL(url, window.location.href);
    parsed.searchParams.set(HTML_RENDER_FULLSCREEN_PARAM, "");
    return parsed.href;
}

function stripFullscreenParam(url: string): string {
    const parsed = new URL(url, window.location.href);
    parsed.searchParams.delete(HTML_RENDER_FULLSCREEN_PARAM);
    return parsed.href;
}

interface HtmlRenderDialogProps {
    readonly src: string;
    readonly expiresAt?: number;
    readonly render: SdkHtmlRender;
    readonly onClose: () => void;
}

export function HtmlRenderDialog({ src, expiresAt, render, onClose }: HtmlRenderDialogProps) {
    const { renderId, title } = render;
    const media = useSessionMedia();
    const [zoom, setZoom] = useState(1);
    const previewRef = useRef<HTMLIFrameElement>(null);
    const emptyAreaPressRef = useRef(false);
    const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
    const [contentHeight, setContentHeight] = useState<number>();
    const [dialogUrl, setDialogUrl] = useState<FrozenHtmlRenderUrl>(() => ({
        url: src,
        expiresAt: expiresAt ?? 0,
        attempt: 0,
    }));
    const [frameFailed, setFrameFailed] = useState(false);
    const [retrying, setRetrying] = useState(false);

    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const measureBox = useCallback((box: HTMLDivElement | null) => {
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

    const handleRetry = () => {
        const cache = media?.cache;
        if (!cache || retrying) return;
        setRetrying(true);
        const resource: SdkMediaResource = { kind: "html-render", renderId };
        const baseCurrent: FrozenHtmlRenderUrl = {
            ...dialogUrl,
            url: stripFullscreenParam(dialogUrl.url),
        };
        void recoverHtmlRenderUrl(cache, media.sessionId, resource, baseCurrent).then(
            (next) => {
                if (!mountedRef.current) return;
                setDialogUrl({ ...next, url: withFullscreenParam(next.url) });
                setFrameFailed(false);
                setRetrying(false);
            },
            () => {
                if (!mountedRef.current) return;
                setFrameFailed(true);
                setRetrying(false);
            },
        );
    };

    // Zoom divides the page's layout width so the page reflows to fill the card at every level.
    const height = htmlRenderFrameHeight(render, width / zoom, contentHeight);

    return (
        <Dialog.Root
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}>
            <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-50 bg-black/80" />
                <Dialog.Content
                    aria-describedby={undefined}
                    onOpenAutoFocus={(event) => {
                        event.preventDefault();
                        previewRef.current?.focus();
                        previewRef.current?.contentWindow?.focus();
                    }}
                    onPointerDown={(event) => {
                        emptyAreaPressRef.current = event.target === event.currentTarget;
                    }}
                    onPointerUp={(event) => {
                        if (event.target !== event.currentTarget) emptyAreaPressRef.current = false;
                    }}
                    onClick={(event) => {
                        if (emptyAreaPressRef.current && event.target === event.currentTarget) {
                            onClose();
                        }
                        emptyAreaPressRef.current = false;
                    }}
                    className="fixed inset-0 z-50 flex items-center justify-center outline-none">
                    <Dialog.Title className="sr-only">{`Expanded ${title} preview`}</Dialog.Title>
                    <div className="relative w-[min(92vw,1176px)]">
                        <button
                            type="button"
                            aria-label="Close"
                            onClick={onClose}
                            className={cn(
                                OVERLAY_BUTTON_CLASS,
                                "absolute -top-10 right-0 z-20 size-8",
                            )}>
                            <svg
                                aria-hidden
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                className="size-4">
                                <path d="M18 6 6 18M6 6l12 12" />
                            </svg>
                        </button>
                        <div className="bg-background ring-border/70 max-h-[min(86vh,calc(100vh-160px))] overflow-y-auto overscroll-contain rounded-lg p-4 shadow-2xl ring-1 [scrollbar-gutter:stable]">
                            <div ref={measureBox}>
                                <div style={{ zoom, height }}>
                                    {retrying ? (
                                        <div
                                            aria-busy="true"
                                            className="text-muted-foreground flex size-full items-center justify-center text-xs">
                                            Loading page…
                                        </div>
                                    ) : frameFailed ? (
                                        <div
                                            role="alert"
                                            className="text-muted-foreground flex size-full flex-col items-center justify-center gap-2 px-4 text-center text-xs">
                                            <span>Page unavailable</span>
                                            <button
                                                type="button"
                                                onClick={handleRetry}
                                                disabled={!media?.cache}
                                                className="border-border bg-secondary text-foreground hover:bg-secondary/80 focus-visible:outline-ring rounded-md border px-2.5 py-1 text-xs font-medium focus-visible:outline-2 disabled:opacity-50">
                                                Retry
                                            </button>
                                        </div>
                                    ) : (
                                        <HtmlRenderDocument
                                            key={`${dialogUrl.url}:${dialogUrl.attempt}`}
                                            frameRef={previewRef}
                                            src={dialogUrl.url}
                                            title={title}
                                            className="block size-full outline-none"
                                            onContentHeight={setContentHeight}
                                            onUnhandledEscape={onClose}
                                            onError={() => setFrameFailed(true)}
                                        />
                                    )}
                                </div>
                            </div>
                        </div>
                        <div className="mt-2 flex min-w-0 items-center justify-center gap-3 text-xs text-white/80">
                            <span className="truncate">{title}</span>
                            <div className="flex shrink-0 items-center gap-1">
                                <button
                                    type="button"
                                    aria-label="Zoom out"
                                    disabled={zoom <= MIN_ZOOM}
                                    onClick={() =>
                                        setZoom((value) =>
                                            Math.max(
                                                MIN_ZOOM,
                                                Math.round((value - ZOOM_STEP) * 100) / 100,
                                            ),
                                        )
                                    }
                                    className={cn(OVERLAY_BUTTON_CLASS, "size-7 bg-white/10")}>
                                    <svg
                                        aria-hidden
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        className="size-3.5">
                                        <path d="M5 12h14" />
                                    </svg>
                                </button>
                                <button
                                    type="button"
                                    aria-label="Reset zoom"
                                    onClick={() => setZoom(1)}
                                    className={cn(
                                        OVERLAY_BUTTON_CLASS,
                                        "h-7 min-w-12 bg-white/10 px-2 font-mono text-xs",
                                    )}>
                                    {Math.round(zoom * 100)}%
                                </button>
                                <button
                                    type="button"
                                    aria-label="Zoom in"
                                    disabled={zoom >= MAX_ZOOM}
                                    onClick={() =>
                                        setZoom((value) =>
                                            Math.min(
                                                MAX_ZOOM,
                                                Math.round((value + ZOOM_STEP) * 100) / 100,
                                            ),
                                        )
                                    }
                                    className={cn(OVERLAY_BUTTON_CLASS, "size-7 bg-white/10")}>
                                    <svg
                                        aria-hidden
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        className="size-3.5">
                                        <path d="M12 5v14M5 12h14" />
                                    </svg>
                                </button>
                            </div>
                        </div>
                    </div>
                </Dialog.Content>
            </Dialog.Portal>
        </Dialog.Root>
    );
}
