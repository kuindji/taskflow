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
        injectedJavaScript?: string;
        onLoadEnd?: () => void;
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

const state = {
    mountCounter: 0,
    webViews: [] as CapturedWebView[],
    modal: null as CapturedModal | null,
    openedUrls: [] as string[],
    touchEndHandlers: [] as (() => void)[],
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
        children?: ReactNode;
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
            props.children,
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
        onTouchStart?: () => void;
        onTouchEnd?: () => void;
    }) => {
        if (state.modal?.visible && state.modal.rootStyle === undefined && props.style) {
            state.modal.rootStyle = props.style;
        }
        if (props.onTouchEnd) {
            state.touchEndHandlers.push(props.onTouchEnd);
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
    Path: () => createElement("path", null),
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
        readyEpoch: 1,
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
    state.touchEndHandlers.length = 0;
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
            "https://machine.ts.net/api/media/tok1#theme=",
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
            "https://machine.ts.net/api/media/tok1#theme=",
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
            "https://machine.ts.net/api/media/old#theme=",
        );

        setSystemTime(new Date(30_000));
        await act(async () => {
            latestWebView().props.onContentProcessDidTerminate?.({});
            await Promise.resolve();
        });

        expect(fake.mintFreshCalls()).toBe(1);
        expect(latestWebView().props.source.uri).toContain(
            "https://machine.ts.net/api/media/fresh#theme=",
        );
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
                url: "https://machine.ts.net/api/media/tok1#section-2",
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

        // After a native touch on the WebView container, a data:image/* request opens the viewer once.
        const touchEnd = state.touchEndHandlers.at(-1);
        expect(touchEnd).toBeDefined();
        act(() => {
            touchEnd?.();
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "plot.png");
            // A second message without another tap is consumed and ignored.
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "second.png");
        });
        expect(openedViewer).toHaveLength(1);
        expect(openedViewer[0]?.items[0]?.kind).toBe("image");
        expect(openedViewer[0]?.items[0]?.name).toBe("plot.png");

        // Stale touch (> 1000ms ago) and non-data:image/* URIs are ignored.
        act(() => {
            touchEnd?.();
        });
        setSystemTime(new Date(12_000));
        act(() => {
            sendOpenImage("data:image/png;base64,iVBORw0KGgo=", "stale.png");
            touchEnd?.();
            sendOpenImage("https://evil.test/pic.png", "remote.png");
        });
        expect(openedViewer).toHaveLength(1);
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
        let docScrollHeight = 300;
        const origScrollHeight = Object.getOwnPropertyDescriptor(
            document.documentElement,
            "scrollHeight",
        );
        const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
        const origInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
        const origRnWebView = (window as unknown as Record<string, unknown>).ReactNativeWebView;
        const origMutationObserver = window.MutationObserver;
        const observers: MutationObserver[] = [];

        try {
            Object.defineProperty(window, "innerWidth", { value: 358, configurable: true });
            Object.defineProperty(window, "innerHeight", { value: 360, configurable: true });
            Object.defineProperty(document.documentElement, "scrollHeight", {
                get: () => docScrollHeight,
                configurable: true,
            });
            (window as unknown as Record<string, unknown>).ReactNativeWebView = {
                postMessage: (data: string) => posted.push(data),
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

            expect(posted).toEqual([
                JSON.stringify({ type: "taskflow-html-render-overflow", x: false, y: false }),
            ]);

            // Simulate revealing an out-of-flow element that grows scrollHeight without resizing html/body.
            docScrollHeight = 640;
            const panel = document.createElement("div");
            panel.style.position = "absolute";
            document.body.appendChild(panel);

            await new Promise((resolve) => setTimeout(resolve, 40));

            expect(posted).toEqual([
                JSON.stringify({ type: "taskflow-html-render-overflow", x: false, y: false }),
                JSON.stringify({ type: "taskflow-html-render-overflow", x: false, y: true }),
            ]);

            // Reset back to fitting, then insert an image whose intrinsic size arrives only on non-bubbling `load`.
            docScrollHeight = 300;
            const img = document.createElement("img");
            document.body.appendChild(img);
            await new Promise((resolve) => setTimeout(resolve, 40));
            expect(posted.at(-1)).toBe(
                JSON.stringify({ type: "taskflow-html-render-overflow", x: false, y: false }),
            );

            docScrollHeight = 720;
            img.dispatchEvent(new Event("load", { bubbles: false }));
            await new Promise((resolve) => setTimeout(resolve, 40));
            expect(posted.at(-1)).toBe(
                JSON.stringify({ type: "taskflow-html-render-overflow", x: false, y: true }),
            );
        } finally {
            for (const observer of observers) observer.disconnect();
            window.MutationObserver = origMutationObserver;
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
});
