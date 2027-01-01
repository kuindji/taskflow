// Ported from t3code (MIT): apps/mobile/src/features/threads/HtmlRenderWebView.tsx and apps/mobile/src/lib/webViewDecelerationRate.ts at 6e8a3394 (HtmlRenderView).
import {
    HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
    MEDIA_LIGHT_PAGE_PARAM,
    htmlRenderFrameHeight,
    htmlRenderThemeFragment,
    htmlRenderThemeMessage,
    readHtmlRenderImageRequest,
    type HtmlRenderTheme,
    type SdkHtmlRender,
    type SdkMediaResource,
} from "@taskflow/shared";
import {
    mediaItemFromDestination,
    recoverHtmlRenderUrl,
    useMediaUrl,
    useSessionMedia,
    type FrozenHtmlRenderUrl,
} from "@taskflow/session-ui/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
    ActivityIndicator,
    Linking,
    Platform,
    Pressable,
    StyleSheet,
    Text,
    View,
    type GestureResponderEvent,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { useConnection } from "../../connection/useConnection";
import { mobileHtmlRenderTheme } from "../../lib/html-render-theme";
import { webLinkUrl } from "../../lib/web-link";
import { BackSwipeGuard } from "../../native/back-swipe-guard";
import { useTheme } from "../../theme/useTheme";
import { TYPE } from "../../ui/type";
import { webViewScrollProps, type PageOverflow } from "./web-view-scroll";

const FULL_SCREEN_GUTTER = 16;
const OVERFLOW_MESSAGE_TYPE = "taskflow-html-render-overflow";
const DOM_READY_MESSAGE_TYPE = "taskflow-html-render-dom-ready";
const VISIBLE_MESSAGE_TYPE = "taskflow-html-render-visible";
const NO_OVERFLOW: PageOverflow = { x: false, y: false };
const USER_ACTIVATION_WINDOW_MS = 1_000;
const TAP_MAX_MOVE_PX = 12;
const LOAD_TIMEOUT_MS = 20_000;
// Route every scheme through onShouldStartLoadWithRequest; react-native-webview otherwise calls
// Linking.openURL for any URL failing its default ['http://*', 'https://*'] whitelist.
const ORIGIN_WHITELIST = ["*"];
const ALLOWED_SUBFRAME_URL = /^(?:https?:|data:|blob:|about:)/i;

// react-native-webview on Fabric leaves an unset rate at 0, which UIKit clamps to "fast"; Android crashes on the string.
const webViewDecelerationRate = Platform.OS === "ios" ? "normal" : undefined;

const DOM_READY_SCRIPT = `(function(){function notify(){if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(DOM_READY_MESSAGE_TYPE)}}));}if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",notify,{once:true});}else{notify();}})();true;`;

/** Reports content on the page while the rest of it is still arriving. */
const VISIBLE_SCRIPT = `(function(){var timer=setInterval(function(){if(document.readyState!=="loading"){clearInterval(timer);return;}var b=document.body;if(!b||!b.firstElementChild||b.scrollHeight<40)return;clearInterval(timer);if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(VISIBLE_MESSAGE_TYPE)}}));},150);})();true;`;

const OVERFLOW_SCRIPT = `(function(){var last,raf=0;function report(){raf=0;var d=document.documentElement,b=document.body;var x=Math.max(d.scrollWidth,b?b.scrollWidth:0)>window.innerWidth+1,y=Math.max(d.scrollHeight,b?b.scrollHeight:0)>window.innerHeight+1,o=x+","+y;if(o===last)return;last=o;if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify({type:${JSON.stringify(OVERFLOW_MESSAGE_TYPE)},x:x,y:y}));}function schedule(){if(raf)return;if(window.requestAnimationFrame){raf=requestAnimationFrame(report);}else{report();}}report();if(window.ResizeObserver){var r=new ResizeObserver(schedule);r.observe(document.documentElement);if(document.body)r.observe(document.body);}if(window.MutationObserver){var m=new MutationObserver(schedule);m.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});}window.addEventListener("resize",schedule);window.addEventListener("load",schedule);document.addEventListener("load",schedule,true);document.addEventListener("input",schedule,true);document.addEventListener("change",schedule,true);document.addEventListener("toggle",schedule,true);document.addEventListener("transitionend",schedule,true);document.addEventListener("animationend",schedule,true);})();true;`;

function postTheme(view: WebView<object> | null, theme: HtmlRenderTheme): void {
    view?.injectJavaScript(
        `window.postMessage(${JSON.stringify(htmlRenderThemeMessage(theme))}, '*'); true;`,
    );
}

function parseMessage(data: string): unknown {
    try {
        return JSON.parse(data);
    } catch {
        return null;
    }
}

function isMessageOfType(message: unknown, type: string): boolean {
    return (
        typeof message === "object" &&
        message !== null &&
        (message as Record<string, unknown>).type === type
    );
}

function readOverflowMessage(message: unknown): PageOverflow | null {
    if (typeof message !== "object" || message === null) return null;
    const record = message as Record<string, unknown>;
    if (
        record.type === OVERFLOW_MESSAGE_TYPE &&
        typeof record.x === "boolean" &&
        typeof record.y === "boolean"
    ) {
        return { x: record.x, y: record.y };
    }
    return null;
}

function withoutFragment(url: string): string {
    return url.split("#", 1)[0] ?? url;
}

function HtmlRenderViewBody(props: {
    render: SdkHtmlRender;
    nested: boolean;
    width: number;
}): ReactElement {
    const { render, nested, width } = props;
    const { renderId, title } = render;
    const uiTheme = useTheme();
    const { themeCss } = useConnection();
    const media = useSessionMedia();

    const pageTheme = useMemo(() => mobileHtmlRenderTheme(themeCss), [themeCss]);
    const pageThemeKey = useMemo(() => JSON.stringify(pageTheme), [pageTheme]);
    const [initialTheme] = useState(() => pageTheme);
    const initialThemeKey = useMemo(() => JSON.stringify(initialTheme), [initialTheme]);

    const resource = useMemo<SdkMediaResource>(
        () => ({ kind: "html-render", renderId }),
        [renderId],
    );
    const urlState = useMediaUrl(resource);

    // Freeze the first ready URL so background re-mints never reload the mounted page.
    const [frozen, setFrozen] = useState<FrozenHtmlRenderUrl | null>(null);
    if (frozen === null && urlState?.status === "ready") {
        setFrozen({ url: urlState.url, expiresAt: urlState.expiresAt, attempt: 0 });
    }

    const [loaded, setLoaded] = useState(false);
    /** The mount whose page shows something already, though it is still loading. */
    const [visibleKey, setVisibleKey] = useState<string | null>(null);
    const [overflow, setOverflow] = useState<PageOverflow>(NO_OVERFLOW);
    const [failed, setFailed] = useState(false);
    const [recovering, setRecovering] = useState(false);

    const webViewRef = useRef<WebView<object> | null>(null);
    const shownThemeKeyRef = useRef<string | null>(null);
    const autoRetriedRef = useRef(false);
    const recoveringRef = useRef(false);
    const erroredKeyRef = useRef<string | null>(null);
    const tapCandidateRef = useRef<{ x: number; y: number } | null>(null);
    const lastTouchAtRef = useRef(0);
    const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastProgressRef = useRef(0);
    const domReadyRef = useRef(false);
    const firstDocumentKeyRef = useRef<string | null>(null);
    const recoverySeqRef = useRef(0);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (shownThemeKeyRef.current === null || shownThemeKeyRef.current === pageThemeKey) return;
        shownThemeKeyRef.current = pageThemeKey;
        postTheme(webViewRef.current, pageTheme);
    }, [pageTheme, pageThemeKey]);

    const renderKey = frozen ? `${frozen.url}:${frozen.attempt}` : null;
    const frozenUrl = frozen?.url ?? null;
    const source = useMemo(
        () =>
            frozenUrl !== null
                ? {
                      uri: `${withoutFragment(frozenUrl)}?${MEDIA_LIGHT_PAGE_PARAM}${htmlRenderThemeFragment(initialTheme)}`,
                  }
                : null,
        [frozenUrl, initialTheme],
    );

    const runRecovery = (manual: boolean) => {
        if (recoveringRef.current) return;
        const cache = media?.cache;
        if (!cache || !media) {
            setFailed(true);
            return;
        }
        recoveringRef.current = true;
        setRecovering(true);
        setLoaded(false);
        setOverflow(NO_OVERFLOW);
        shownThemeKeyRef.current = null;
        tapCandidateRef.current = null;
        lastTouchAtRef.current = 0;
        if (manual) setFailed(false);

        const seq = ++recoverySeqRef.current;
        void recoverHtmlRenderUrl(cache, media.sessionId, resource, frozen).then(
            (next) => {
                if (!mountedRef.current || recoverySeqRef.current !== seq) return;
                recoveringRef.current = false;
                erroredKeyRef.current = null;
                setFrozen(next);
                setFailed(false);
                setLoaded(false);
                setOverflow(NO_OVERFLOW);
                setRecovering(false);
            },
            () => {
                if (!mountedRef.current || recoverySeqRef.current !== seq) return;
                recoveringRef.current = false;
                setFailed(true);
                setRecovering(false);
            },
        );
    };

    const handleWebViewFailure = () => {
        if (recoveringRef.current) return;
        erroredKeyRef.current = renderKey;
        shownThemeKeyRef.current = null;
        if (autoRetriedRef.current) {
            setFailed(true);
            return;
        }
        autoRetriedRef.current = true;
        runRecovery(false);
    };

    const handleWebViewFailureRef = useRef(handleWebViewFailure);
    useLayoutEffect(() => {
        handleWebViewFailureRef.current = handleWebViewFailure;
    });

    const clearLoadTimer = () => {
        if (loadTimerRef.current !== null) {
            clearTimeout(loadTimerRef.current);
            loadTimerRef.current = null;
        }
    };

    const armLoadTimer = () => {
        clearLoadTimer();
        loadTimerRef.current = setTimeout(() => {
            loadTimerRef.current = null;
            handleWebViewFailureRef.current();
        }, LOAD_TIMEOUT_MS);
    };

    // react-native-webview 14.0.1 does not forward WKNavigationDelegate's committed didFailNavigation;
    // a per-attempt inactivity deadline (reset on advancing load progress) catches mid-body drops
    // without cutting off large renders transferring steadily over Tailnet.
    const loadingWebView =
        source !== null && renderKey !== null && !failed && !recovering && !loaded;
    useEffect(() => {
        lastProgressRef.current = 0;
        domReadyRef.current = false;
        if (!loadingWebView) {
            clearLoadTimer();
            return;
        }
        armLoadTimer();
        return clearLoadTimer;
    }, [loadingWebView, renderKey]);

    // The document is usable once it has parsed (DOMContentLoaded) even if a subresource stalls
    // onLoadEnd; whichever comes first hides the spinner and sends a theme changed while loading.
    const markPageReady = (reloaded = false) => {
        clearLoadTimer();
        setLoaded(true);
        if (shownThemeKeyRef.current !== null) return;
        shownThemeKeyRef.current = pageThemeKey;
        if (reloaded || pageThemeKey !== initialThemeKey) postTheme(webViewRef.current, pageTheme);
    };

    const scrollProps = webViewScrollProps(nested, overflow);
    const unavailable =
        !recovering && (failed || (frozen === null && urlState?.status === "unavailable"));
    const containerStyle = nested
        ? { height: htmlRenderFrameHeight(render, width) }
        : {
              flex: 1,
              paddingHorizontal: FULL_SCREEN_GUTTER,
              backgroundColor: pageTheme.variables["--background"],
          };

    const handleTouchStart = (event: GestureResponderEvent) => {
        const { touches } = event.nativeEvent;
        if (touches.length === 1 && touches[0]) {
            tapCandidateRef.current = { x: touches[0].pageX, y: touches[0].pageY };
        } else {
            tapCandidateRef.current = null;
            lastTouchAtRef.current = 0;
        }
    };

    const handleTouchMove = (event: GestureResponderEvent) => {
        const candidate = tapCandidateRef.current;
        if (candidate === null) return;
        const { touches } = event.nativeEvent;
        if (
            touches.length !== 1 ||
            !touches[0] ||
            Math.hypot(touches[0].pageX - candidate.x, touches[0].pageY - candidate.y) >
                TAP_MAX_MOVE_PX
        ) {
            tapCandidateRef.current = null;
        }
    };

    const handleTouchCancel = () => {
        tapCandidateRef.current = null;
    };

    const handleTouchEnd = (event: GestureResponderEvent) => {
        const candidate = tapCandidateRef.current;
        tapCandidateRef.current = null;
        if (candidate === null) return;
        const { touches, changedTouches } = event.nativeEvent;
        const end = changedTouches[0];
        if (
            touches.length === 0 &&
            changedTouches.length === 1 &&
            end &&
            Math.hypot(end.pageX - candidate.x, end.pageY - candidate.y) <= TAP_MAX_MOVE_PX
        ) {
            lastTouchAtRef.current = Date.now();
        }
    };

    return (
        <View
            style={containerStyle}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchCancel={handleTouchCancel}
            onTouchEnd={handleTouchEnd}>
            {source !== null && renderKey !== null && !failed && !recovering ? (
                <>
                    <BackSwipeGuard style={styles.webView}>
                        <WebView<object>
                            key={renderKey}
                            ref={webViewRef}
                            source={source}
                            accessibilityLabel={title}
                            style={styles.webView}
                            allowsInlineMediaPlayback
                            contentInsetAdjustmentBehavior={nested ? "never" : "automatic"}
                            decelerationRate={webViewDecelerationRate}
                            overScrollMode={nested ? "never" : "always"}
                            {...scrollProps}
                            originWhitelist={ORIGIN_WHITELIST}
                            onShouldStartLoadWithRequest={(request) =>
                                !request.isTopFrame
                                    ? ALLOWED_SUBFRAME_URL.test(request.url)
                                    : withoutFragment(request.url) === withoutFragment(source.uri)
                            }
                            onOpenWindow={(event) => {
                                const safeUrl = webLinkUrl(event.nativeEvent.targetUrl);
                                if (safeUrl) void Linking.openURL(safeUrl).catch(() => {});
                            }}
                            onLoadProgress={(event) => {
                                const progress = event.nativeEvent.progress;
                                if (
                                    loadingWebView &&
                                    !domReadyRef.current &&
                                    progress > lastProgressRef.current
                                ) {
                                    lastProgressRef.current = progress;
                                    armLoadTimer();
                                }
                            }}
                            onLoadEnd={(event) => {
                                // iOS ReactNativeHistoryShim fires onLoadingFinish for head
                                // history.replaceState while WKWebView is still loading (loading: true).
                                // Real Fabric didFinishNavigation emits loading: false (and maps absent
                                // navigationType to "other").
                                if (event?.nativeEvent?.loading) return;
                                if (recoveringRef.current || erroredKeyRef.current === renderKey)
                                    return;
                                autoRetriedRef.current = false;
                                markPageReady();
                            }}
                            onError={handleWebViewFailure}
                            onHttpError={handleWebViewFailure}
                            onContentProcessDidTerminate={handleWebViewFailure}
                            onRenderProcessGone={handleWebViewFailure}
                            injectedJavaScriptBeforeContentLoaded={
                                DOM_READY_SCRIPT + VISIBLE_SCRIPT
                            }
                            injectedJavaScript={
                                nested
                                    ? OVERFLOW_SCRIPT + HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT
                                    : HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT
                            }
                            onMessage={(event: WebViewMessageEvent) => {
                                const message = parseMessage(event.nativeEvent.data);
                                if (isMessageOfType(message, DOM_READY_MESSAGE_TYPE)) {
                                    domReadyRef.current = true;
                                    if (
                                        recoveringRef.current ||
                                        erroredKeyRef.current === renderKey
                                    )
                                        return;
                                    // Every document sends this once, a reload too. Only the first
                                    // document of a mount has the theme in its URL: the bootstrap strips
                                    // the fragment, so a reload starts from the baseline theme.
                                    const reloaded = firstDocumentKeyRef.current === renderKey;
                                    firstDocumentKeyRef.current = renderKey;
                                    shownThemeKeyRef.current = null;
                                    markPageReady(reloaded);
                                    return;
                                }
                                if (isMessageOfType(message, VISIBLE_MESSAGE_TYPE)) {
                                    setVisibleKey(renderKey);
                                    return;
                                }
                                const image = readHtmlRenderImageRequest(message, source.uri);
                                if (image !== undefined) {
                                    const touchAt = lastTouchAtRef.current;
                                    const age = Date.now() - touchAt;
                                    if (
                                        touchAt === 0 ||
                                        age < 0 ||
                                        age > USER_ACTIVATION_WINDOW_MS
                                    ) {
                                        return;
                                    }
                                    lastTouchAtRef.current = 0;
                                    const item = mediaItemFromDestination(image.src, {
                                        name: image.name,
                                        kind: "image",
                                    });
                                    if (item && item.kind === "image") {
                                        media?.openViewer([item], 0);
                                    }
                                    return;
                                }
                                const nextOverflow = nested ? readOverflowMessage(message) : null;
                                if (nextOverflow !== null) setOverflow(nextOverflow);
                            }}
                        />
                    </BackSwipeGuard>
                    {loaded || visibleKey === renderKey ? null : (
                        <View pointerEvents="none" style={styles.spinnerOverlay}>
                            <ActivityIndicator color={uiTheme.mutedForeground} />
                        </View>
                    )}
                </>
            ) : unavailable ? (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Reload ${title}`}
                    onPress={() => runRecovery(true)}
                    style={styles.centered}>
                    <Text style={[styles.unavailable, { color: uiTheme.mutedForeground }]}>
                        Page unavailable
                    </Text>
                </Pressable>
            ) : (
                <View style={styles.centered}>
                    <ActivityIndicator color={uiTheme.mutedForeground} />
                </View>
            )}
        </View>
    );
}

/** Live HTML render in a WebView, inline in the chat feed (`nested`) or full screen. */
export function HtmlRenderView(props: {
    render: SdkHtmlRender;
    nested: boolean;
    width: number;
}): ReactElement {
    return (
        <HtmlRenderViewBody
            key={props.render.renderId}
            render={props.render}
            nested={props.nested}
            width={props.width}
        />
    );
}

const styles = StyleSheet.create({
    webView: { flex: 1, backgroundColor: "transparent" },
    spinnerOverlay: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: "center",
        justifyContent: "center",
    },
    centered: { flex: 1, alignItems: "center", justifyContent: "center" },
    unavailable: { fontSize: TYPE.second },
});
