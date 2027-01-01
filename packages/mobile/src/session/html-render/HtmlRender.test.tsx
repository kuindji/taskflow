import { afterEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { Script } from "node:vm";
import type { ReactNode, Ref } from "react";
import {
    bundledThemes,
    deriveTheme,
    HOST_CONTEXT_CHANGED_METHOD,
    OPEN_IMAGE_METHOD,
    type CssVariables,
    type SdkHtmlRender,
    type SdkMediaResource,
} from "@taskflow/shared";

import { act, createElement, createRoot } from "../../lib/test-react";
import type { FeedRow } from "../../lib/feed-rows";

interface MockWebViewHandle {
    injectJavaScript: (script: string) => void;
}

interface CapturedWebView {
    mountId: number;
    props: {
        source: { uri: string };
        originWhitelist?: string[];
        scrollEnabled?: boolean;
        nestedScrollEnabled?: boolean;
        bounces?: boolean;
        allowsInlineMediaPlayback?: boolean;
        injectedJavaScriptBeforeContentLoaded?: string;
        injectedJavaScript?: string;
        onLoadEnd?: (event?: {
            nativeEvent?: { loading?: boolean; navigationType?: string };
        }) => void;
        onLoadProgress?: (event: { nativeEvent: { progress: number } }) => void;
        onError?: (event: unknown) => void;
        onHttpError?: (event: unknown) => void;
        onContentProcessDidTerminate?: (event: unknown) => void;
        onShouldStartLoadWithRequest?: (request: { url: string; isTopFrame: boolean }) => boolean;
        onOpenWindow?: (event: { nativeEvent: { targetUrl: string } }) => void;
        onMessage?: (event: { nativeEvent: { data: string } }) => void;
    };
    injected: string[];
}

interface CapturedModal {
    visible?: boolean;
    presentationStyle?: string;
    supportedOrientations?: readonly string[];
    onRequestClose?: () => void;
    rootStyle?: unknown;
}

interface MockTouchEvent {
    nativeEvent: {
        touches: { pageX: number; pageY: number }[];
        changedTouches: { pageX: number; pageY: number }[];
    };
}

interface TouchHandlers {
    onTouchStart?: (event: MockTouchEvent) => void;
    onTouchMove?: (event: MockTouchEvent) => void;
    onTouchEnd?: (event: MockTouchEvent) => void;
    onTouchCancel?: (event: MockTouchEvent) => void;
}

const state = {
    mountCounter: 0,
    webViews: [] as CapturedWebView[],
    modal: null as CapturedModal | null,
    openedUrls: [] as string[],
    touchHandlers: [] as TouchHandlers[],
};

await mock.module("react-native", () => ({
    ActivityIndicator: () => createElement("div", { "data-testid": "spinner" }),
    Linking: {
        canOpenURL: () => Promise.resolve(true),
        openURL: (url: string) => {
            state.openedUrls.push(url);
            return Promise.resolve();
        },
    },
    Modal: (props: CapturedModal & { children?: ReactNode }) => {
        state.modal = {
            visible: props.visible,
            presentationStyle: props.presentationStyle,
            supportedOrientations: props.supportedOrientations,
            onRequestClose: props.onRequestClose,
        };
        return props.visible
            ? createElement("div", { "data-testid": "modal" }, props.children)
            : null;
    },
    Platform: { OS: "ios" },
    Pressable: (props: {
        children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
        onPress?: () => void;
        accessibilityLabel?: string;
        disabled?: boolean;
    }) =>
        createElement(
            "button",
            {
                type: "button",
                "aria-label": props.accessibilityLabel,
                disabled: props.disabled,
                onClick: props.onPress,
            },
            typeof props.children === "function"
                ? props.children({ pressed: false })
                : props.children,
        ),
    StyleSheet: {
        create: <T extends Record<string, unknown>>(styles: T): T => styles,
        absoluteFillObject: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
        hairlineWidth: 1,
    },
    Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
    View: (props: {
        children?: ReactNode;
        style?: unknown;
        onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
        onTouchStart?: (event: MockTouchEvent) => void;
        onTouchMove?: (event: MockTouchEvent) => void;
        onTouchEnd?: (event: MockTouchEvent) => void;
        onTouchCancel?: (event: MockTouchEvent) => void;
    }) => {
        if (state.modal?.visible && state.modal.rootStyle === undefined && props.style) {
            state.modal.rootStyle = props.style;
        }
        if (props.onTouchStart || props.onTouchEnd) {
            state.touchHandlers.push({
                onTouchStart: props.onTouchStart,
                onTouchMove: props.onTouchMove,
                onTouchEnd: props.onTouchEnd,
                onTouchCancel: props.onTouchCancel,
            });
        }
        return createElement("div", null, props.children);
    },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
}));

await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 59, right: 59 }),
}));

await mock.module("react-native-svg", () => ({
    default: (props: { children?: ReactNode }) => createElement("svg", null, props.children),
    Defs: (props: { children?: ReactNode }) => createElement("defs", null, props.children),
    LinearGradient: (props: { children?: ReactNode }) =>
        createElement("linearGradient", null, props.children),
    RadialGradient: (props: { children?: ReactNode }) =>
        createElement("radialGradient", null, props.children),
    Stop: () => createElement("stop", null),
    Rect: () => createElement("rect", null),
    Path: () => createElement("path", null),
    parse: () => null,
    SvgAst: () => createElement("svg", null),
}));

await mock.module("expo-glass-effect", () => ({
    GlassView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));

await mock.module("../../native/back-swipe-guard", () => ({
    BackSwipeGuard: (props: { children?: ReactNode }) =>
        createElement("div", { "data-testid": "back-swipe-guard" }, props.children),
}));

const { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } = await import("react");

await mock.module("react-native-webview", () => {
    function MockWebView({
        ref,
        ...webViewProps
    }: CapturedWebView["props"] & { ref?: Ref<MockWebViewHandle> }) {
        const entryRef = useRef<CapturedWebView | null>(null);

        useLayoutEffect(() => {
            if (entryRef.current === null) {
                state.mountCounter += 1;
                entryRef.current = {
                    mountId: state.mountCounter,
                    props: webViewProps,
                    injected: [],
                };
            } else {
                entryRef.current.props = webViewProps;
            }
        });

        useImperativeHandle(
            ref,
            () => ({
                injectJavaScript: (script: string) => {
                    entryRef.current?.injected.push(script);
                },
            }),
            [],
        );

        useEffect(() => {
            const entry = entryRef.current;
            if (!entry) return;
            state.webViews.push(entry);
            return () => {
                const idx = state.webViews.indexOf(entry);
                if (idx >= 0) state.webViews.splice(idx, 1);
            };
        }, []);

        return createElement("div", {
            "data-testid": "webview",
            "data-uri": webViewProps.source.uri,
        });
    }
    return {
        default: MockWebView,
        WebView: MockWebView,
    };
});

const { SessionMediaContext } = await import("@taskflow/session-ui/core");
type MediaItem = import("@taskflow/session-ui/core").MediaItem;
type MediaUrlCache = import("@taskflow/session-ui/core").MediaUrlCache;
type MediaUrlState = import("@taskflow/session-ui/core").MediaUrlState;
type SessionMedia = import("@taskflow/session-ui/core").SessionMedia;

const { ConnectionContext } = await import("../../connection/useConnection");
type ConnectionContextValue = import("../../connection/useConnection").ConnectionContextValue;
const { buildMobileTheme } = await import("../../lib/theme-build");
const { ThemeProvider } = await import("../../theme/ThemeProvider");
const { HtmlRenderRow } = await import("./HtmlRenderRow");
const { HtmlRenderScreen } = await import("./HtmlRenderScreen");
const { HtmlRenderView } = await import("./HtmlRenderView");

const darkSource =
    bundledThemes.find((t) => t.id === "catppuccin-mocha")?.source ?? bundledThemes[0].source;
const lightSource =
    bundledThemes.find((t) => t.id === "journal-light")?.source ?? bundledThemes[1].source;
const darkCss = deriveTheme(darkSource).css;
const lightCss = deriveTheme(lightSource).css;
const mobileTheme = buildMobileTheme(darkSource);

const RENDER: SdkHtmlRender = {
    renderId: "render-1",
    title: "Revenue Chart",
    height: 360,
};

const ROW: Extract<FeedRow, { kind: "html-render" }> = {
    kind: "html-render",
    id: "html-render:tc1",
    itemId: "tc1",
    render: RENDER,
};

interface FakeCacheControls {
    cache: MediaUrlCache;
    setUrlState: (next: MediaUrlState) => void;
    mintFreshCalls: () => number;
}

function makeFakeCache(
    initial: MediaUrlState,
    mintFreshImpl: () => Promise<{ url: string; expiresAt: number }>,
): FakeCacheControls {
    let current = initial;
    let mints = 0;
    const listeners = new Set<() => void>();
    const cache: MediaUrlCache = {
        get: () => current,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        retain: () => () => {},
        whenReady: () => {
            if (current.status === "ready") {
                return Promise.resolve({
                    url: current.url,
                    expiresAt: current.expiresAt,
                    revision: current.revision,
                });
            }
            return Promise.reject(new Error("unavailable"));
        },
        mintFresh: (_sessionId: string, _resource: SdkMediaResource) => {
            mints++;
            return mintFreshImpl();
        },
        reportLoadError: () => {},
        dispose: () => {},
    };
    return {
        cache,
        setUrlState: (next) => {
            current = next;
            for (const listener of listeners) listener();
        },
        mintFreshCalls: () => mints,
    };
}

function makeConnection(themeCss: CssVariables): ConnectionContextValue {
    return {
        state: { kind: "no-machines" },
        controller: {} as ConnectionContextValue["controller"],
        machines: [],
        backendId: "b",
        transport: null,
        refreshArchived: () => Promise.resolve(true),
        reloadData: () => Promise.resolve(),
        setTaskWorkspaceOpen: () => {},
        setEventTap: () => {},
        chatShown: () => () => {},
        chatLeft: () => {},
        flushDrafts: () => Promise.resolve(),
        readyEpoch: 1,
        terminalsSupported: false,
        platform: "darwin",
        media: {
            origin: "https://machine.ts.net",
            readSupported: true,
            attachmentsSupported: true,
            htmlRenderSupported: true,
        },
        themeCss,
        resetKey: 0,
    };
}

const cleanups: (() => void)[] = [];

function mount(
    node: ReactNode,
    opts: {
        cache: MediaUrlCache;
        themeCss?: CssVariables;
        openViewer?: SessionMedia["openViewer"];
    },
) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const media: SessionMedia = {
        sessionId: "s1",
        cache: opts.cache,
        attachmentsSupported: false,
        htmlRenderSupported: true,
        openViewer: opts.openViewer ?? (() => {}),
        closeViewer: () => {},
        host: {},
    };
    const render = (element: ReactNode, themeCss: CssVariables = opts.themeCss ?? darkCss) => {
        act(() => {
            root.render(
                <ConnectionContext.Provider value={makeConnection(themeCss)}>
                    <ThemeProvider theme={mobileTheme}>
                        <SessionMediaContext.Provider value={media}>
                            {element}
                        </SessionMediaContext.Provider>
                    </ThemeProvider>
                </ConnectionContext.Provider>,
            );
        });
    };
    render(node);
    cleanups.push(() => act(() => root.unmount()));
    return { container, render };
}

afterEach(() => {
    setSystemTime();
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    state.webViews.length = 0;
    state.modal = null;
    state.openedUrls.length = 0;
    state.touchHandlers.length = 0;
});

function latestWebView(index = state.webViews.length - 1): CapturedWebView {
    const view = state.webViews[index];
    if (!view) throw new Error(`expected WebView at index ${index}`);
    return view;
}

describe("HtmlRenderRow and HtmlRenderScreen", () => {
    test("shows title and expand button, and expand opens full-screen modal with close", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 10_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 10_000,
                }),
        );
        function Harness() {
            const [expanded, setExpanded] = useState<SdkHtmlRender | null>(null);
            return (
                <>
                    <HtmlRenderRow row={ROW} width={358} onExpand={setExpanded} />
                    {expanded ? (
                        <HtmlRenderScreen render={expanded} onClose={() => setExpanded(null)} />
                    ) : null}
                </>
            );
        }
        const { container } = mount(<Harness />, {
            cache: fake.cache,
        });

        expect(container.textContent).toContain("Revenue Chart");
        const expandBtn = container.querySelector('button[aria-label="Expand Revenue Chart"]');
        expect(expandBtn).not.toBeNull();
        expect(container.querySelector('[data-testid="modal"]')).toBeNull();
        expect(state.webViews).toHaveLength(1);

        act(() => {
            expandBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(container.querySelector('[data-testid="modal"]')).not.toBeNull();
        expect(state.modal?.presentationStyle).toBe("fullScreen");
        expect(state.modal?.supportedOrientations).toEqual([
            "portrait",
            "portrait-upside-down",
            "landscape",
            "landscape-left",
            "landscape-right",
        ]);
        expect(JSON.stringify(state.modal?.rootStyle)).toContain('"paddingLeft":59');
        expect(JSON.stringify(state.modal?.rootStyle)).toContain('"paddingRight":59');
        expect(state.webViews).toHaveLength(2);
        expect(latestWebView().props.bounces).toBe(true);
        expect(latestWebView().props.scrollEnabled).toBe(true);

        const closeBtn = Array.from(container.querySelectorAll("button")).find(
            (btn) => btn.textContent === "Close",
        );
        expect(closeBtn).toBeDefined();
        act(() => {
            closeBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.querySelector('[data-testid="modal"]')).toBeNull();
        expect(state.webViews).toHaveLength(1);
    });
});

describe("HtmlRenderView", () => {
    test("keeps the page inside the back swipe guard", () => {
        const url = "https://machine.ts.net/api/media/tok1";
        const fake = makeFakeCache({ status: "ready", url, expiresAt: 10_000 }, () =>
            Promise.resolve({ url, expiresAt: 10_000 }),
        );
        const { container } = mount(<HtmlRenderRow row={ROW} width={358} onExpand={() => {}} />, {
            cache: fake.cache,
        });
        expect(
            container.querySelector('[data-testid="back-swipe-guard"] [data-testid="webview"]'),
        ).not.toBeNull();
    });

    test("includes #theme= in source.uri and ignores background re-mints", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok2",
                    expiresAt: 90_000,
                }),
        );
        mount(<HtmlRenderView render={RENDER} nested width={358} />, { cache: fake.cache });

        const firstView = latestWebView();
        expect(firstView.props.source.uri).toContain(
            "https://machine.ts.net/api/media/tok1?light#theme=",
        );
        expect(firstView.props.allowsInlineMediaPlayback).toBe(true);

        // Background re-mint updates the cache URL: the mounted WebView must keep the first URI.
        act(() => {
            fake.setUrlState({
                status: "ready",
                url: "https://machine.ts.net/api/media/tok-remint",
                expiresAt: 120_000,
            });
        });

        expect(latestWebView().mountId).toBe(firstView.mountId);
        expect(latestWebView().props.source.uri).toBe(firstView.props.source.uri);
    });

    test("onError same-URL recovery remounts the WebView and a second error shows Page unavailable", async () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        const { container } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
        });

        const initialMountId = latestWebView().mountId;
        await act(async () => {
            latestWebView().props.onError?.({});
            await Promise.resolve();
        });

        expect(fake.mintFreshCalls()).toBe(1);
        expect(state.webViews).toHaveLength(1);
        const remounted = latestWebView();
        expect(remounted.mountId).not.toBe(initialMountId);
        expect(remounted.props.source.uri).toContain(
            "https://machine.ts.net/api/media/tok1?light#theme=",
        );

        // Second error shows "Page unavailable" and stops auto-retrying.
        await act(async () => {
            remounted.props.onError?.({});
            await Promise.resolve();
        });

        expect(fake.mintFreshCalls()).toBe(1);
        expect(state.webViews).toHaveLength(0);
        expect(container.textContent).toContain("Page unavailable");

        // Tapping "Page unavailable" runs recovery again.
        const retryBtn = container.querySelector('button[aria-label="Reload Revenue Chart"]');
        expect(retryBtn).not.toBeNull();
        await act(async () => {
            retryBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
        });

        expect(fake.mintFreshCalls()).toBe(2);
        expect(state.webViews).toHaveLength(1);
    });

    test("stalled load enters the automatic recovery and Page unavailable flow after timeout", async () => {
        const scheduled: (() => void)[] = [];
        const origSetTimeout = globalThis.setTimeout;
        const origClearTimeout = globalThis.clearTimeout;
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );

        try {
            globalThis.setTimeout = ((fn: () => void, ms?: number) => {
                if (ms === 20_000) {
                    scheduled.push(fn);
                    return scheduled.length as unknown as ReturnType<typeof setTimeout>;
                }
                return origSetTimeout(fn, ms);
            }) as typeof setTimeout;
            globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
                if (typeof id === "number" && id >= 1 && id <= scheduled.length) {
                    scheduled[id - 1] = () => {};
                    return;
                }
                origClearTimeout(id);
            }) as typeof clearTimeout;

            const { container } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
                cache: fake.cache,
            });
            const initialMountId = latestWebView().mountId;
            expect(scheduled).toHaveLength(1);

            // Bootstrap's head history.replaceState triggers iOS's history shim onLoadEnd
            // (navigationType: "other", loading: true): must NOT clear the watchdog or mark loaded.
            act(() => {
                latestWebView().props.onLoadEnd?.({
                    nativeEvent: { loading: true, navigationType: "other" },
                });
            });
            expect(container.querySelector('[data-testid="spinner"]')).not.toBeNull();

            // Meaningful load progress resets the inactivity watchdog so slow Tailnet transfers finish.
            act(() => {
                latestWebView().props.onLoadProgress?.({ nativeEvent: { progress: 0.4 } });
            });
            expect(scheduled).toHaveLength(2);
            // The replaced first timer must now be a no-op.
            await act(async () => {
                scheduled[0]?.();
                await Promise.resolve();
            });
            expect(fake.mintFreshCalls()).toBe(0);

            // First stalled load times out -> one automatic recovery remounts the WebView.
            await act(async () => {
                scheduled[1]?.();
                await Promise.resolve();
            });
            expect(fake.mintFreshCalls()).toBe(1);
            expect(state.webViews).toHaveLength(1);
            expect(latestWebView().mountId).not.toBe(initialMountId);
            expect(scheduled).toHaveLength(3);

            // Second consecutive stalled load -> shows Page unavailable.
            await act(async () => {
                scheduled[2]?.();
                await Promise.resolve();
            });
            expect(state.webViews).toHaveLength(0);
            expect(container.textContent).toContain("Page unavailable");
        } finally {
            globalThis.setTimeout = origSetTimeout;
            globalThis.clearTimeout = origClearTimeout;
        }
    });

    test("iOS Fabric didFinishNavigation event (loading: false, navigationType: other) completes load", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        const { container } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
        });
        expect(container.querySelector('[data-testid="spinner"]')).not.toBeNull();

        act(() => {
            latestWebView().props.onLoadEnd?.({
                nativeEvent: { loading: false, navigationType: "other" },
            });
        });
        expect(container.querySelector('[data-testid="spinner"]')).toBeNull();
    });

    test("disarms the load watchdog once DOMContentLoaded reports the main document ready", async () => {
        const scheduled: (() => void)[] = [];
        const origSetTimeout = globalThis.setTimeout;
        const origClearTimeout = globalThis.clearTimeout;
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );

        try {
            globalThis.setTimeout = ((fn: () => void, ms?: number) => {
                if (ms === 20_000) {
                    scheduled.push(fn);
                    return scheduled.length as unknown as ReturnType<typeof setTimeout>;
                }
                return origSetTimeout(fn, ms);
            }) as typeof setTimeout;
            globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
                if (typeof id === "number" && id >= 1 && id <= scheduled.length) {
                    scheduled[id - 1] = () => {};
                    return;
                }
                origClearTimeout(id);
            }) as typeof clearTimeout;

            mount(<HtmlRenderView render={RENDER} nested width={358} />, {
                cache: fake.cache,
            });
            const initialMountId = latestWebView().mountId;
            expect(scheduled).toHaveLength(1);
            expect(latestWebView().props.injectedJavaScriptBeforeContentLoaded).toContain(
                "taskflow-html-render-dom-ready",
            );

            // Main HTML finished parsing while a CDN subresource still stalls onLoadEnd.
            act(() => {
                latestWebView().props.onMessage?.({
                    nativeEvent: {
                        data: JSON.stringify({ type: "taskflow-html-render-dom-ready" }),
                    },
                });
            });

            // Firing the cleared timer must be a no-op; the usable WebView stays mounted.
            await act(async () => {
                scheduled[0]?.();
                await Promise.resolve();
            });
            expect(fake.mintFreshCalls()).toBe(0);
            expect(state.webViews).toHaveLength(1);
            expect(latestWebView().mountId).toBe(initialMountId);
        } finally {
            globalThis.setTimeout = origSetTimeout;
            globalThis.clearTimeout = origClearTimeout;
        }
    });

    test("content-process termination after frozen expiresAt loads the fresh URL", async () => {
        setSystemTime(new Date(10_000));
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/old", expiresAt: 20_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/fresh",
                    expiresAt: 80_000,
                }),
        );
        mount(<HtmlRenderView render={RENDER} nested width={358} />, { cache: fake.cache });

        expect(latestWebView().props.source.uri).toContain(
            "https://machine.ts.net/api/media/old?light#theme=",
        );

        setSystemTime(new Date(30_000));
        await act(async () => {
            latestWebView().props.onContentProcessDidTerminate?.({});
            await Promise.resolve();
        });

        expect(fake.mintFreshCalls()).toBe(1);
        expect(latestWebView().props.source.uri).toContain(
            "https://machine.ts.net/api/media/fresh?light#theme=",
        );

        // Once the recovered page loads cleanly, a subsequent content-process termination
        // automatically recovers again instead of immediately showing "Page unavailable".
        act(() => {
            latestWebView().props.onLoadEnd?.();
        });
        const recoveredMountId = latestWebView().mountId;
        await act(async () => {
            latestWebView().props.onContentProcessDidTerminate?.({});
            await Promise.resolve();
        });
        expect(fake.mintFreshCalls()).toBe(2);
        expect(state.webViews).toHaveLength(1);
        expect(latestWebView().mountId).not.toBe(recoveredMountId);
    });

    test("live theme changes after onLoadEnd inject host-context-changed without changing source.uri", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        const { render } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            themeCss: darkCss,
        });

        const view = latestWebView();
        const initialUri = view.props.source.uri;

        // First load completes with the initial theme: nothing injected.
        act(() => {
            view.props.onLoadEnd?.();
        });
        expect(view.injected).toHaveLength(0);

        // Theme switches to light: injects host-context-changed and keeps source.uri identical.
        render(<HtmlRenderView render={RENDER} nested width={358} />, lightCss);
        expect(view.props.source.uri).toBe(initialUri);
        expect(view.injected).toHaveLength(1);
        expect(view.injected[0]).toContain(HOST_CONTEXT_CHANGED_METHOD);
        expect(view.injected[0]).toContain('"theme":"light"');

        // Re-rendering with the same theme (even a cloned CssVariables object) injects nothing.
        render(<HtmlRenderView render={RENDER} nested width={358} />, { ...lightCss });
        expect(view.injected).toHaveLength(1);
    });

    test("a theme change before onLoadEnd is injected when onLoadEnd fires", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        const { render } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            themeCss: darkCss,
        });

        const view = latestWebView();
        const initialUri = view.props.source.uri;

        // Switch theme while still loading: nothing injected yet, URI stays frozen.
        render(<HtmlRenderView render={RENDER} nested width={358} />, lightCss);
        expect(view.injected).toHaveLength(0);
        expect(view.props.source.uri).toBe(initialUri);

        // When onLoadEnd fires, the pending light theme is injected once.
        act(() => {
            view.props.onLoadEnd?.();
        });
        expect(view.injected).toHaveLength(1);
        expect(view.injected[0]).toContain(HOST_CONTEXT_CHANGED_METHOD);
        expect(view.injected[0]).toContain('"theme":"light"');
    });

    test("DOMContentLoaded hides the spinner and applies theme changes while a subresource stalls", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        const { container, render } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            themeCss: darkCss,
        });
        const view = latestWebView();
        render(<HtmlRenderView render={RENDER} nested width={358} />, lightCss);
        expect(view.injected).toHaveLength(0);

        // The document is ready; a stalled image keeps onLoadEnd from firing.
        act(() => {
            view.props.onMessage?.({
                nativeEvent: { data: JSON.stringify({ type: "taskflow-html-render-dom-ready" }) },
            });
        });
        expect(container.querySelector('[data-testid="spinner"]')).toBeNull();
        expect(view.injected).toHaveLength(1);
        expect(view.injected[0]).toContain('"theme":"light"');

        render(<HtmlRenderView render={RENDER} nested width={358} />, darkCss);
        expect(view.injected).toHaveLength(2);
        expect(view.injected[1]).toContain('"theme":"dark"');

        // The late onLoadEnd re-sends nothing the page already has.
        act(() => {
            view.props.onLoadEnd?.({ nativeEvent: { loading: false, navigationType: "other" } });
        });
        expect(view.injected).toHaveLength(2);
    });

    test("a page that reloads itself gets the theme switched after its first load", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        const { render } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            themeCss: darkCss,
        });
        const view = latestWebView();
        const domReady = () =>
            act(() => {
                view.props.onMessage?.({
                    nativeEvent: {
                        data: JSON.stringify({ type: "taskflow-html-render-dom-ready" }),
                    },
                });
            });
        domReady();
        act(() => {
            view.props.onLoadEnd?.({ nativeEvent: { loading: false, navigationType: "other" } });
        });
        render(<HtmlRenderView render={RENDER} nested width={358} />, lightCss);
        expect(view.injected).toHaveLength(1);

        // location.reload(): the new document starts from the URL's dark fragment.
        domReady();
        expect(view.injected).toHaveLength(2);
        expect(view.injected[1]).toContain('"theme":"light"');
    });

    test("a page that reloads itself gets the current theme even when it never changed", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            themeCss: lightCss,
        });
        const view = latestWebView();
        const domReady = () =>
            act(() => {
                view.props.onMessage?.({
                    nativeEvent: {
                        data: JSON.stringify({ type: "taskflow-html-render-dom-ready" }),
                    },
                });
            });
        // The first document has the theme in its URL fragment.
        domReady();
        expect(view.injected).toHaveLength(0);
        // The bootstrap strips the fragment, so a reloaded document starts from the baseline.
        domReady();
        expect(view.injected).toHaveLength(1);
        expect(view.injected[0]).toContain('"theme":"light"');
    });

    test("navigation, openWindow, overflow, and open-image messages follow the contract", () => {
        const openedViewer: { items: MediaItem[]; index: number }[] = [];
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            openViewer: (items, index) => openedViewer.push({ items, index }),
        });

        const view = latestWebView();
        const shouldStart = view.props.onShouldStartLoadWithRequest;
        if (!shouldStart) throw new Error("expected onShouldStartLoadWithRequest");

        expect(shouldStart({ url: "https://evil.test", isTopFrame: true })).toBe(false);
        expect(shouldStart({ url: "taskflow://pair?code=123", isTopFrame: true })).toBe(false);
        expect(shouldStart({ url: "taskflow://pair?code=123", isTopFrame: false })).toBe(false);
        expect(shouldStart({ url: "tel:1234567", isTopFrame: true })).toBe(false);
        expect(shouldStart({ url: "file:///etc/passwd", isTopFrame: false })).toBe(false);
        expect(
            shouldStart({
                url: "https://machine.ts.net/api/media/tok1?light#section-2",
                isTopFrame: true,
            }),
        ).toBe(true);
        expect(shouldStart({ url: "https://cdn.example/embed", isTopFrame: false })).toBe(true);
        expect(shouldStart({ url: "about:blank", isTopFrame: false })).toBe(true);
        // Route all schemes through onShouldStartLoadWithRequest so react-native-webview never
        // auto-calls Linking.openURL for non-whitelisted schemes.
        expect(view.props.originWhitelist).toEqual(["*"]);

        // onOpenWindow allows web links and ignores non-http(s) schemes.
        view.props.onOpenWindow?.({ nativeEvent: { targetUrl: "https://example.com/docs" } });
        view.props.onOpenWindow?.({ nativeEvent: { targetUrl: "taskflow://pair" } });
        expect(state.openedUrls).toEqual(["https://example.com/docs"]);

        // Overflow message toggles scrollEnabled and nestedScrollEnabled.
        expect(view.props.scrollEnabled).toBe(false);
        expect(view.props.nestedScrollEnabled).toBe(false);
        act(() => {
            view.props.onMessage?.({
                nativeEvent: {
                    data: JSON.stringify({
                        type: "taskflow-html-render-overflow",
                        x: false,
                        y: true,
                    }),
                },
            });
        });
        expect(latestWebView().props.scrollEnabled).toBe(true);
        expect(latestWebView().props.nestedScrollEnabled).toBe(true);

        // Open-image message without a prior native touch is ignored (prevents unsolicited popups).
        setSystemTime(new Date(10_000));
        const sendOpenImage = (src: string, name: string) =>
            view.props.onMessage?.({
                nativeEvent: {
                    data: JSON.stringify({
                        jsonrpc: "2.0",
                        method: OPEN_IMAGE_METHOD,
                        params: { src, name },
                    }),
                },
            });
        act(() => {
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "unsolicited.png");
        });
        expect(openedViewer).toHaveLength(0);

        // After a native touch on the WebView container, only a completed single-finger tap
        // authorizes opening the viewer (touch-down, drag, cancel, and multitouch do not).
        const touch = state.touchHandlers.at(-1);
        expect(touch?.onTouchStart).toBeDefined();
        expect(touch?.onTouchEnd).toBeDefined();
        const pt = (pageX: number, pageY: number) => ({ pageX, pageY });
        const completeTap = () => {
            touch?.onTouchStart?.({
                nativeEvent: { touches: [pt(100, 100)], changedTouches: [pt(100, 100)] },
            });
            touch?.onTouchEnd?.({
                nativeEvent: { touches: [], changedTouches: [pt(102, 101)] },
            });
        };

        // Touch-down alone does not authorize.
        act(() => {
            touch?.onTouchStart?.({
                nativeEvent: { touches: [pt(100, 100)], changedTouches: [pt(100, 100)] },
            });
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "down-only.png");
            // Dragging past tap slop cancels the tap.
            touch?.onTouchMove?.({
                nativeEvent: { touches: [pt(100, 140)], changedTouches: [pt(100, 140)] },
            });
            touch?.onTouchEnd?.({
                nativeEvent: { touches: [], changedTouches: [pt(100, 140)] },
            });
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "drag.png");
            // Multitouch pinch cancels the tap.
            touch?.onTouchStart?.({
                nativeEvent: {
                    touches: [pt(100, 100), pt(150, 100)],
                    changedTouches: [pt(150, 100)],
                },
            });
            touch?.onTouchEnd?.({
                nativeEvent: { touches: [], changedTouches: [pt(100, 100)] },
            });
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "pinch.png");
        });
        expect(openedViewer).toHaveLength(0);

        // Completed single-finger tap opens the viewer once, then consumes authorization.
        act(() => {
            completeTap();
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "plot.png");
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "second.png");
        });
        expect(openedViewer).toHaveLength(1);
        expect(openedViewer[0]?.items[0]?.kind).toBe("image");
        expect(openedViewer[0]?.items[0]?.name).toBe("plot.png");

        // Stale tap (> 1000ms ago) and non-data:image/* URIs are ignored.
        act(() => {
            completeTap();
        });
        setSystemTime(new Date(12_000));
        act(() => {
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "stale.png");
            completeTap();
            sendOpenImage("https://evil.test/pic.png", "remote.png");
        });
        expect(openedViewer).toHaveLength(1);
    });

    test("a tapped image that the backend serves apart from the page opens", () => {
        const openedViewer: MediaItem[] = [];
        const url = "https://machine.ts.net/api/media/a.b/page.html";
        const fake = makeFakeCache({ status: "ready", url, expiresAt: 60_000 }, () =>
            Promise.resolve({ url, expiresAt: 60_000 }),
        );
        mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
            openViewer: (items) => openedViewer.push(...items),
        });
        const view = latestWebView();
        const touch = state.touchHandlers.at(-1);
        const point = { pageX: 100, pageY: 100 };
        const tap = (src: string) =>
            act(() => {
                touch?.onTouchStart?.({
                    nativeEvent: { touches: [point], changedTouches: [point] },
                });
                touch?.onTouchEnd?.({ nativeEvent: { touches: [], changedTouches: [point] } });
                const params = { src, name: "Plot" };
                view.props.onMessage?.({
                    nativeEvent: {
                        data: JSON.stringify({ jsonrpc: "2.0", method: OPEN_IMAGE_METHOD, params }),
                    },
                });
            });
        tap("https://evil.test/api/media/c.d/image.png");
        expect(openedViewer).toHaveLength(0);
        const src = "https://machine.ts.net/api/media/c.d/image.png?part";
        tap(src);
        expect(openedViewer).toMatchObject([
            { name: "Plot", kind: "image", source: { kind: "direct", uri: src } },
        ]);
    });

    test("the spinner goes once the page shows something, and a failure is still noticed", async () => {
        const url = "https://machine.ts.net/api/media/a.b/page.html";
        const fake = makeFakeCache({ status: "ready", url, expiresAt: 60_000 }, () =>
            Promise.resolve({ url, expiresAt: 60_000 }),
        );
        const { container } = mount(<HtmlRenderView render={RENDER} nested width={358} />, {
            cache: fake.cache,
        });
        const spinner = () => container.querySelector('[data-testid="spinner"]');
        expect(spinner()).not.toBeNull();
        act(() => {
            latestWebView().props.onMessage?.({
                nativeEvent: { data: JSON.stringify({ type: "taskflow-html-render-visible" }) },
            });
        });
        expect(spinner()).toBeNull();
        // The page is not loaded yet: a failure still starts the recovery, which mounts it anew.
        const { mountId } = latestWebView();
        await act(async () => {
            latestWebView().props.onError?.({});
            await Promise.resolve();
        });
        expect(latestWebView().mountId).not.toBe(mountId);
        expect(spinner()).not.toBeNull();
    });

    test("overflow script rechecks scroll extents when out-of-flow DOM content changes", async () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        mount(<HtmlRenderView render={RENDER} nested width={358} />, { cache: fake.cache });

        const injected = latestWebView().props.injectedJavaScript;
        if (!injected) throw new Error("expected injectedJavaScript");

        const posted: string[] = [];
        const frames: FrameRequestCallback[] = [];
        const flushFrames = async () => {
            // Drain MutationObserver microtasks, then run any scheduled animation frame callbacks.
            await Promise.resolve();
            await Promise.resolve();
            while (frames.length > 0) {
                const next = frames.shift();
                next?.(0);
            }
        };
        let docScrollHeight = 300;
        const origScrollHeight = Object.getOwnPropertyDescriptor(
            document.documentElement,
            "scrollHeight",
        );
        const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
        const origInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
        const origRnWebView = (window as unknown as Record<string, unknown>).ReactNativeWebView;
        const origRaf = window.requestAnimationFrame;
        const origGlobalRaf = globalThis.requestAnimationFrame;
        const origMutationObserver = window.MutationObserver;
        const observers: MutationObserver[] = [];

        try {
            Object.defineProperty(window, "innerWidth", { value: 358, configurable: true });
            Object.defineProperty(window, "innerHeight", { value: 360, configurable: true });
            Object.defineProperty(document.documentElement, "scrollHeight", {
                get: () => docScrollHeight,
                configurable: true,
            });
            const stubRaf = (cb: FrameRequestCallback) => {
                frames.push(cb);
                return frames.length;
            };
            window.requestAnimationFrame = stubRaf;
            globalThis.requestAnimationFrame = stubRaf;
            (window as unknown as Record<string, unknown>).ReactNativeWebView = {
                postMessage: (data: string) => {
                    posted.push(data);
                },
            };
            window.MutationObserver = class extends origMutationObserver {
                constructor(callback: MutationCallback) {
                    super(callback);
                    observers.push(this);
                }
            };

            // Execute the overflow script in the happy-dom window.
            const overflowOnly = injected.split("(()=>{")[0] ?? injected;
            new Script(overflowOnly).runInThisContext();

            const noOverflow = JSON.stringify({
                type: "taskflow-html-render-overflow",
                x: false,
                y: false,
            });
            const yOverflow = JSON.stringify({
                type: "taskflow-html-render-overflow",
                x: false,
                y: true,
            });
            expect(posted).toEqual([noOverflow]);

            // Simulate revealing an out-of-flow element that grows scrollHeight without resizing html/body.
            docScrollHeight = 640;
            const panel = document.createElement("div");
            panel.style.position = "absolute";
            document.body.appendChild(panel);
            await flushFrames();
            expect(posted.at(-1)).toBe(yOverflow);

            // Reset back to fitting, then insert an image whose intrinsic size arrives only on non-bubbling `load`.
            docScrollHeight = 300;
            const img = document.createElement("img");
            document.body.appendChild(img);
            await flushFrames();
            expect(posted.at(-1)).toBe(noOverflow);

            docScrollHeight = 720;
            img.dispatchEvent(new Event("load", { bubbles: false }));
            await flushFrames();
            expect(posted.at(-1)).toBe(yOverflow);

            // Reset back to fitting, then toggle a checkbox whose CSS :checked reveals an out-of-flow panel.
            docScrollHeight = 300;
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            document.body.appendChild(checkbox);
            await flushFrames();
            expect(posted.at(-1)).toBe(noOverflow);

            docScrollHeight = 680;
            checkbox.checked = true;
            checkbox.dispatchEvent(new Event("change", { bubbles: true }));
            await flushFrames();
            expect(posted.at(-1)).toBe(yOverflow);

            // Reset back to fitting, then finish a CSS transition that reveals an out-of-flow panel.
            docScrollHeight = 300;
            panel.className = "expanded";
            await flushFrames();
            expect(posted.at(-1)).toBe(noOverflow);

            docScrollHeight = 760;
            panel.dispatchEvent(new Event("transitionend", { bubbles: true }));
            await flushFrames();
            expect(posted.at(-1)).toBe(yOverflow);
        } finally {
            for (const observer of observers) observer.disconnect();
            window.MutationObserver = origMutationObserver;
            window.requestAnimationFrame = origRaf;
            globalThis.requestAnimationFrame = origGlobalRaf;
            if (origScrollHeight) {
                Object.defineProperty(document.documentElement, "scrollHeight", origScrollHeight);
            } else {
                delete (document.documentElement as unknown as Record<string, unknown>)
                    .scrollHeight;
            }
            if (origInnerHeight) Object.defineProperty(window, "innerHeight", origInnerHeight);
            if (origInnerWidth) Object.defineProperty(window, "innerWidth", origInnerWidth);
            if (origRnWebView === undefined) {
                delete (window as unknown as Record<string, unknown>).ReactNativeWebView;
            } else {
                (window as unknown as Record<string, unknown>).ReactNativeWebView = origRnWebView;
            }
        }
    });

    test("native open-image script posts only the tapped image src and name without gallery copies", () => {
        const fake = makeFakeCache(
            { status: "ready", url: "https://machine.ts.net/api/media/tok1", expiresAt: 60_000 },
            () =>
                Promise.resolve({
                    url: "https://machine.ts.net/api/media/tok1",
                    expiresAt: 60_000,
                }),
        );
        mount(<HtmlRenderView render={RENDER} nested={false} width={358} />, {
            cache: fake.cache,
        });

        const injected = latestWebView().props.injectedJavaScript;
        if (!injected) throw new Error("expected injectedJavaScript");

        const posted: string[] = [];
        const listeners: {
            type: string;
            fn: EventListenerOrEventListenerObject;
            capture: boolean;
        }[] = [];
        const origAdd = window.addEventListener.bind(window);
        const origRemove = window.removeEventListener.bind(window);
        const origRnWebView = (window as unknown as Record<string, unknown>).ReactNativeWebView;

        try {
            window.addEventListener = ((
                type: string,
                fn: EventListenerOrEventListenerObject,
                opts?: boolean | AddEventListenerOptions,
            ) => {
                const capture = typeof opts === "boolean" ? opts : Boolean(opts?.capture);
                listeners.push({ type, fn, capture });
                origAdd(type, fn, opts);
            }) as typeof window.addEventListener;
            (window as unknown as Record<string, unknown>).ReactNativeWebView = {
                postMessage: (data: string) => posted.push(data),
            };

            const tapped = document.createElement("img");
            tapped.src = "data:image/png;base64,TAPPED";
            tapped.alt = "tapped.png";
            const other = document.createElement("img");
            other.src = "data:image/png;base64,OTHER_HUGE_PAYLOAD";
            other.alt = "other.png";
            document.body.appendChild(tapped);
            document.body.appendChild(other);

            new Script(injected).runInThisContext();

            // Dispatch a trusted click event through capture + bubble listeners as the browser does.
            const clickEvent = new MouseEvent("click", {
                bubbles: true,
                cancelable: true,
                button: 0,
            });
            Object.defineProperty(clickEvent, "isTrusted", { value: true });
            Object.defineProperty(clickEvent, "composedPath", { value: () => [tapped] });
            tapped.getAnimations = () => [];
            for (const entry of [...listeners]) {
                if (entry.type === "click" && entry.capture && typeof entry.fn === "function") {
                    entry.fn(clickEvent);
                }
            }
            for (const entry of [...listeners]) {
                if (entry.type === "click" && !entry.capture && typeof entry.fn === "function") {
                    entry.fn(clickEvent);
                }
            }

            expect(posted).toHaveLength(1);
            expect(posted[0]).not.toContain("OTHER_HUGE_PAYLOAD");
            expect(JSON.parse(posted[0] ?? "{}")).toEqual({
                jsonrpc: "2.0",
                method: OPEN_IMAGE_METHOD,
                params: { src: "data:image/png;base64,TAPPED", name: "tapped.png" },
            });
        } finally {
            window.addEventListener = origAdd;
            for (const entry of listeners) origRemove(entry.type, entry.fn, entry.capture);
            if (origRnWebView === undefined) {
                delete (window as unknown as Record<string, unknown>).ReactNativeWebView;
            } else {
                (window as unknown as Record<string, unknown>).ReactNativeWebView = origRnWebView;
            }
        }
    });
});
