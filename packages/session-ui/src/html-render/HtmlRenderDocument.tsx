// Ported from t3code (MIT): apps/web/src/components/files/BrowserDocumentFrame.tsx at 6e8a3394 (HtmlRenderDocument).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
    HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
    SIZE_CHANGED_METHOD,
    createHtmlRenderHeightFollower,
    htmlRenderThemeFragment,
    htmlRenderThemeMessage,
} from "@taskflow/shared";
import { cn } from "../utils/cn";
import { useSessionMedia } from "../media/media-context";
import { mediaItemFromDestination } from "../media/media-items";
import { openExternalUrl } from "../media/open-external-url";
import { htmlRenderBridgeAction } from "./html-render-bridge";
import { useHtmlRenderTheme } from "./use-html-render-theme";

/** Grace window after iframe `load` for bootstrap.js to deliver its initial size-changed postMessage. */
const LOAD_VERIFY_DELAY_MS = 250;

function isBootstrapReadyMessage(data: unknown): boolean {
    if (typeof data !== "object" || data === null) return false;
    const { jsonrpc, method } = data as Record<string, unknown>;
    return jsonrpc === "2.0" && method === SIZE_CHANGED_METHOD;
}

interface HtmlRenderDocumentProps {
    readonly src: string;
    readonly title: string;
    readonly frameRef?: RefObject<HTMLIFrameElement | null>;
    readonly className?: string;
    readonly onContentHeight?: (height: number) => void;
    readonly onUnhandledEscape?: () => void;
    readonly onError?: () => void;
    /** Keeps the page's scrollIntoView calls from scrolling the host, for frames inline in the chat. */
    readonly containScroll?: boolean | undefined;
}

/** Keep the initial URL while mounted; re-signing or theme changes must not reload the page. */
export function HtmlRenderDocument({
    src: initialSrc,
    title,
    frameRef: externalFrameRef,
    className,
    onContentHeight,
    onUnhandledEscape,
    onError,
    containScroll,
}: HtmlRenderDocumentProps) {
    const theme = useHtmlRenderTheme();
    const media = useSessionMedia();
    const internalFrameRef = useRef<HTMLIFrameElement>(null);
    const frameRef = externalFrameRef ?? internalFrameRef;
    const [src] = useState(
        () =>
            `${initialSrc.split("#", 1)[0]}${htmlRenderThemeFragment(theme)}${containScroll ? HTML_RENDER_CONTAIN_SCROLL_FRAGMENT : ""}`,
    );
    const [loaded, setLoaded] = useState(false);
    const [followHeight] = useState(createHtmlRenderHeightFollower);
    const bridgeSeenForLoadRef = useRef(false);
    const awaitingBootstrapRef = useRef(false);
    const completedLoadCountRef = useRef(0);
    const verifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const verifyAbortRef = useRef<AbortController | null>(null);

    const clearPendingVerification = () => {
        if (verifyTimerRef.current !== null) {
            clearTimeout(verifyTimerRef.current);
            verifyTimerRef.current = null;
        }
        if (verifyAbortRef.current !== null) {
            verifyAbortRef.current.abort();
            verifyAbortRef.current = null;
        }
        awaitingBootstrapRef.current = false;
    };

    useEffect(() => {
        frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
    }, [frameRef, theme]);

    const handleFrameMessage = useRef<(frame: HTMLIFrameElement, event: MessageEvent) => void>(
        () => {},
    );
    useLayoutEffect(() => {
        handleFrameMessage.current = (frame, event) => {
            const view = frame.ownerDocument.defaultView ?? window;
            const userActivation = (
                view.navigator as Navigator & { userActivation?: { isActive: boolean } }
            ).userActivation;
            const action = htmlRenderBridgeAction(event.data, {
                fromFrame: event.source === frame.contentWindow,
                frameFocused: frame.ownerDocument.activeElement === frame,
                userActivated: userActivation ? userActivation.isActive : true,
                imageOpen: media?.viewerOpen === true,
            });
            switch (action.kind) {
                case "height":
                    onContentHeight?.(followHeight(action.height, event.timeStamp));
                    break;
                case "escape":
                    onUnhandledEscape?.();
                    break;
                case "open-link":
                    openExternalUrl(media?.host ?? {}, action.url);
                    frame.contentWindow?.postMessage(action.reply, "*");
                    break;
                case "open-image": {
                    const item = mediaItemFromDestination(action.src, {
                        name: action.name,
                        kind: "image",
                    });
                    if (item && item.kind === "image") media?.openViewer([item], 0);
                    break;
                }
                case "ignore":
                    break;
            }
        };
    });

    const onErrorRef = useRef(onError);
    useLayoutEffect(() => {
        onErrorRef.current = onError;
    });

    // Attach at commit because a fast page may post its initial height before passive effects run.
    useLayoutEffect(() => {
        const frame = frameRef.current;
        if (frame === null) return;
        const onMessage = (event: MessageEvent) => {
            if (event.source !== frame.contentWindow) return;
            if (isBootstrapReadyMessage(event.data)) {
                if (awaitingBootstrapRef.current) {
                    clearPendingVerification();
                    completedLoadCountRef.current += 1;
                    setLoaded(true);
                } else {
                    bridgeSeenForLoadRef.current = true;
                }
            }
            handleFrameMessage.current(frame, event);
        };
        // React does not bind non-bubbling `error` directly on `<iframe>`, so listen on the element.
        const onFrameError = () => {
            clearPendingVerification();
            onErrorRef.current?.();
        };
        const view = frame.ownerDocument.defaultView ?? window;
        view.addEventListener("message", onMessage);
        frame.addEventListener("error", onFrameError);
        return () => {
            clearPendingVerification();
            view.removeEventListener("message", onMessage);
            frame.removeEventListener("error", onFrameError);
        };
    }, [frameRef]);

    return (
        <iframe
            ref={frameRef}
            src={src}
            title={title}
            // Never allow-same-origin: the opaque origin keeps the page out of the app's session.
            sandbox="allow-scripts allow-forms"
            // Lets a page's video or image viewer take the screen.
            allow="fullscreen"
            loading={onUnhandledEscape === undefined ? "lazy" : "eager"}
            onLoad={(event) => {
                const frame = event.currentTarget;
                // A navigation can leave the frame element focused while keys still go to the old document.
                if (
                    onUnhandledEscape !== undefined &&
                    frame.ownerDocument.activeElement === frame
                ) {
                    frame.contentWindow?.focus();
                }
                // Covers a theme change that landed while the page was loading.
                frame.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");

                clearPendingVerification();
                const seenBeforeLoad = bridgeSeenForLoadRef.current;
                bridgeSeenForLoadRef.current = false;
                const isReload = completedLoadCountRef.current > 0;

                if (seenBeforeLoad && !isReload) {
                    completedLoadCountRef.current += 1;
                    setLoaded(true);
                    return;
                }

                if (seenBeforeLoad && isReload) {
                    // On a reload, `seenBeforeLoad` could have come from an earlier resize of the
                    // prior document; verify the URL directly with an abortable HEAD probe.
                    const baseUrl = src.split("#", 1)[0] ?? "";
                    const view = frame.ownerDocument.defaultView ?? window;
                    let probeUrl: URL | null = null;
                    try {
                        const parsed = new URL(baseUrl, view.location.href);
                        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
                            probeUrl = parsed;
                        }
                    } catch {
                        probeUrl = null;
                    }
                    if (probeUrl === null) {
                        completedLoadCountRef.current += 1;
                        setLoaded(true);
                        return;
                    }
                    const controller = new AbortController();
                    verifyAbortRef.current = controller;
                    void fetch(probeUrl.href, {
                        method: "HEAD",
                        cache: "no-store",
                        signal: controller.signal,
                    }).then(
                        (response) => {
                            if (controller.signal.aborted) return;
                            verifyAbortRef.current = null;
                            const contentType = response.headers.get("content-type");
                            const htmlOk =
                                contentType === null || /^text\/html\b/i.test(contentType);
                            if (!response.ok || !htmlOk) {
                                onErrorRef.current?.();
                                return;
                            }
                            completedLoadCountRef.current += 1;
                            setLoaded(true);
                        },
                        () => {
                            if (controller.signal.aborted) return;
                            verifyAbortRef.current = null;
                            onErrorRef.current?.();
                        },
                    );
                    return;
                }

                // Browsers fire `load` (not `error`) for HTTP 404/503 and network error pages; a
                // real Taskflow render page posts `size-changed` from injected bootstrap.js on each load.
                awaitingBootstrapRef.current = true;
                verifyTimerRef.current = setTimeout(() => {
                    verifyTimerRef.current = null;
                    if (awaitingBootstrapRef.current) {
                        awaitingBootstrapRef.current = false;
                        onErrorRef.current?.();
                    }
                }, LOAD_VERIFY_DELAY_MS);
            }}
            // Match the blank document's scheme to avoid dark-mode white flashes, then follow the app after load.
            className={cn("border-0 scheme-light", className)}
            style={loaded ? { colorScheme: theme.appearance } : { colorScheme: "light" }}
        />
    );
}
