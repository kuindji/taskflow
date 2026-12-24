import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { htmlRenderFrameHeight, type SdkHtmlRender, type SdkTurnItem } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import type { FeedRow } from "../lib/feed-rows";
import { sdkState, secretRequest } from "../lib/session-test-fixtures";
import { sessionUi } from "./session-ui-store";

interface ScrollToIndexCall {
    index: number;
    animated?: boolean;
    viewPosition?: number;
    viewOffset?: number;
}

interface CapturedLegendListProps {
    ref?: { current: { scrollToIndex?: (args: ScrollToIndexCall) => Promise<void> } | null };
    data: FeedRow[];
    extraData?: unknown;
    contentContainerStyle?: unknown;
    scrollIndicatorInsets?: { top?: number; bottom?: number };
    getItemType?: (item: FeedRow, index: number) => string;
    getFixedItemSize?: (item: FeedRow, index: number, type: string) => number | undefined;
    renderItem?: (info: { item: FeedRow; index: number }) => ReactNode;
}

const captured: {
    listProps: CapturedLegendListProps | null;
    onLayout: ((event: { nativeEvent: { layout: { width: number } } }) => void) | null;
    renderRows: boolean;
    scrollCalls: ScrollToIndexCall[];
} = {
    listProps: null,
    onLayout: null,
    renderRows: false,
    scrollCalls: [],
};

await mock.module("react-native", () => ({
    ActivityIndicator: () => createElement("div", { "data-testid": "spinner" }),
    Linking: { openURL: () => Promise.resolve() },
    Modal: (props: { visible?: boolean; children?: ReactNode }) =>
        props.visible ? createElement("div", { "data-testid": "modal" }, props.children) : null,
    Platform: { OS: "ios" },
    Pressable: (props: {
        children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
        onPress?: () => void;
        accessibilityLabel?: string;
    }) =>
        createElement(
            "button",
            { type: "button", "aria-label": props.accessibilityLabel, onClick: props.onPress },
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
        onLayout?: (event: { nativeEvent: { layout: { width: number } } }) => void;
    }) => {
        if (props.onLayout) captured.onLayout = props.onLayout;
        return createElement("div", null, props.children);
    },
    useWindowDimensions: () => ({ width: 422, height: 844, scale: 3, fontScale: 1 }),
}));

await mock.module("@legendapp/list/react-native", () => ({
    LegendList: (props: CapturedLegendListProps) => {
        captured.listProps = props;
        if (props.ref && typeof props.ref === "object") {
            props.ref.current = {
                scrollToIndex: (args: ScrollToIndexCall) => {
                    captured.scrollCalls.push(args);
                    return Promise.resolve();
                },
            };
        }
        return createElement(
            "div",
            { "data-testid": "legend-list" },
            captured.renderRows && props.renderItem
                ? props.data.map((item, index) =>
                      createElement("div", { key: item.id }, props.renderItem?.({ item, index })),
                  )
                : null,
        );
    },
}));

await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
await mock.module("react-native-svg", () => ({
    default: () => null,
    Defs: () => null,
    LinearGradient: () => null,
    RadialGradient: () => null,
    Stop: () => null,
    Rect: () => null,
    Path: () => null,
    parse: () => null,
    SvgAst: () => null,
}));
await mock.module("expo-glass-effect", () => ({
    GlassView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));
await mock.module("react-native-webview", () => ({
    default: () => null,
    WebView: () => null,
}));

await mock.module("./ApprovalCard", () => ({ ApprovalCard: () => null }));
await mock.module("./AssistantText", () => ({ AssistantText: () => null }));
await mock.module("./PlanCard", () => ({ PlanCard: () => null }));
await mock.module("./QuestionCard", () => ({ QuestionCard: () => null }));
await mock.module("./SecretRequestCard", () => ({ SecretRequestCard: () => null }));
await mock.module("./UserTurn", () => ({ UserTurn: () => null }));
await mock.module("./WorkGroup", () => ({ WorkGroup: () => null, ToolImagesGroup: () => null }));
await mock.module("./media/MediaProvider", () => ({
    MediaProvider: (props: { children?: ReactNode }) => createElement("div", null, props.children),
}));

const { bundledThemes, deriveTheme } = await import("@taskflow/shared");
const { SessionMediaContext, useSdkSessionStore } = await import("@taskflow/session-ui/core");
type SdkTransport = import("@taskflow/session-ui/core").SdkTransport;
type SessionMedia = import("@taskflow/session-ui/core").SessionMedia;
const { ConnectionContext } = await import("../connection/useConnection");
type ConnectionContextValue = import("../connection/useConnection").ConnectionContextValue;
const { buildMobileTheme } = await import("../lib/theme-build");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { fullscreenHtmlRender } = await import("./html-render/fullscreen-render-store");
const { HtmlRenderFullscreenHost } = await import("./html-render/HtmlRenderFullscreenHost");
const { ChatFeed } = await import("./ChatFeed");

const dummyTransport: SdkTransport = {
    sendRequest: () => Promise.reject(new Error("unused in test")),
    subscribeEvents: () => () => {},
    onReconnect: () => () => {},
};

const mobileTheme = buildMobileTheme(bundledThemes[0].source);
const themeCss = deriveTheme(bundledThemes[0].source).css;
const connectionValue: ConnectionContextValue = {
    state: { kind: "no-machines" },
    controller: {} as ConnectionContextValue["controller"],
    machines: [],
    backendId: "b",
    transport: dummyTransport,
    refreshArchived: () => Promise.resolve(true),
    reloadData: () => Promise.resolve(),
    setTaskWorkspaceOpen: () => {},
    setEventTap: () => {},
    readyEpoch: 1,
    terminalsSupported: false,
    platform: "darwin",
    media: {
        origin: "https://machine.ts.net",
        readSupported: true,
        attachmentsSupported: false,
        htmlRenderSupported: true,
    },
    themeCss,
    resetKey: 0,
};

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    fullscreenHtmlRender.close();
    document.body.innerHTML = "";
    captured.listProps = null;
    captured.onLayout = null;
    captured.renderRows = false;
    captured.scrollCalls = [];
    useSdkSessionStore.setState({ sessions: {} });
    sessionUi.clearAll();
});

const sessionMedia: SessionMedia = {
    sessionId: "s1",
    cache: null,
    attachmentsSupported: false,
    htmlRenderSupported: true,
    openViewer: () => {},
    closeViewer: () => {},
    host: {},
};

function renderCall(id: string, htmlRender: SdkHtmlRender): SdkTurnItem {
    return {
        id,
        turnId: "t1",
        createdAt: "2026-01-01T00:00:00Z",
        kind: "tool_call",
        toolName: "taskflow/html_render",
        status: "completed",
        htmlRender,
    };
}

function requireRow(rows: readonly FeedRow[], predicate: (row: FeedRow) => boolean): FeedRow {
    const found = rows.find(predicate);
    if (!found) throw new Error("expected matching row");
    return found;
}

describe("ChatFeed html-render sizing", () => {
    test("computes fixed height for html-render rows and updates extraData on width change", () => {
        const plainRender: SdkHtmlRender = {
            renderId: "r-plain",
            title: "Plain",
            height: 400,
        };
        const measuredRender: SdkHtmlRender = {
            renderId: "r-measured",
            title: "Measured",
            height: 600,
            heights: [
                [320, 520],
                [430, 460],
                [728, 300],
            ],
        };
        const items: SdkTurnItem[] = [
            {
                id: "a1",
                turnId: "t1",
                createdAt: "2026-01-01T00:00:00Z",
                kind: "assistant_message",
                text: "hi",
                streaming: false,
            },
            renderCall("tc1", plainRender),
            renderCall("tc2", measuredRender),
        ];
        useSdkSessionStore.setState({ sessions: { "b:s1": sdkState(items) } });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        act(() => {
            root.render(
                <ThemeProvider theme={mobileTheme}>
                    <SessionMediaContext.Provider value={sessionMedia}>
                        <ChatFeed
                            sessionKey="b:s1"
                            sessionId="s1"
                            transport={dummyTransport}
                            focusRequestId={null}
                            registerScroll={() => {}}
                        />
                    </SessionMediaContext.Provider>
                </ThemeProvider>,
            );
        });

        const initialProps = captured.listProps;
        if (!initialProps) throw new Error("expected LegendList to render");
        const { getItemType, getFixedItemSize } = initialProps;
        if (!getItemType || !getFixedItemSize) {
            throw new Error("expected getItemType and getFixedItemSize");
        }

        // Window width 422 minus 16pt horizontal padding on each side = 390pt content width.
        expect(initialProps.extraData).toBe(390);

        const rows = initialProps.data;
        const assistantRow = requireRow(rows, (r) => r.kind === "assistant");
        const workRow = requireRow(rows, (r) => r.kind === "work");
        const plainRow = requireRow(rows, (r) => r.id === "html-render:tc1");
        const measuredRow = requireRow(rows, (r) => r.id === "html-render:tc2");

        expect(getItemType(assistantRow, 0)).toBe("assistant");
        expect(getItemType(plainRow, 2)).toBe("html-render");
        expect(getFixedItemSize(assistantRow, 0, "assistant")).toBeUndefined();
        expect(getFixedItemSize(workRow, 1, "work")).toBeUndefined();
        expect(getFixedItemSize(plainRow, 2, "html-render")).toBe(440);
        expect(getFixedItemSize(measuredRow, 3, "html-render")).toBe(
            32 + htmlRenderFrameHeight(measuredRender, 390) + 8,
        );

        const initialRowIds = rows.map((r) => r.id);
        const onLayout = captured.onLayout;
        if (!onLayout) throw new Error("expected outer View onLayout handler");

        // Simulate rotation / Split View resize to 760pt container (728pt content width) with same row ids.
        act(() => {
            onLayout({ nativeEvent: { layout: { width: 760 } } });
        });

        const resizedProps = captured.listProps;
        if (!resizedProps?.getFixedItemSize) throw new Error("expected updated LegendList props");
        expect(resizedProps.data.map((r) => r.id)).toEqual(initialRowIds);
        expect(resizedProps.extraData).toBe(728);
        expect(resizedProps.getFixedItemSize(measuredRow, 3, "html-render")).toBe(
            32 + htmlRenderFrameHeight(measuredRender, 728) + 8,
        );
    });

    test("keeps expanded full-screen modal open when the virtualized render row or ChatFeed unmounts", () => {
        captured.renderRows = true;
        const render: SdkHtmlRender = {
            renderId: "r-keep",
            title: "Streaming Chart",
            height: 320,
        };
        useSdkSessionStore.setState({
            sessions: { "b:s1": sdkState([renderCall("tc1", render)]) },
        });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        const renderTree = (showFeed: boolean) => {
            act(() => {
                root.render(
                    <ConnectionContext.Provider value={connectionValue}>
                        <ThemeProvider theme={mobileTheme}>
                            <SessionMediaContext.Provider value={sessionMedia}>
                                {showFeed ? (
                                    <ChatFeed
                                        sessionKey="b:s1"
                                        sessionId="s1"
                                        transport={dummyTransport}
                                        focusRequestId={null}
                                        registerScroll={() => {}}
                                    />
                                ) : null}
                                <HtmlRenderFullscreenHost />
                            </SessionMediaContext.Provider>
                        </ThemeProvider>
                    </ConnectionContext.Provider>,
                );
            });
        };
        renderTree(true);

        const expandBtn = container.querySelector('button[aria-label="Expand Streaming Chart"]');
        expect(expandBtn).not.toBeNull();
        act(() => {
            expandBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.querySelector('[data-testid="modal"]')).not.toBeNull();

        // Simulate LegendList unmounting/recycling the row after scrolling away.
        captured.renderRows = false;
        renderTree(true);
        expect(container.querySelector('[data-testid="modal"]')).not.toBeNull();

        // Simulate crossing the 700pt layout breakpoint (SessionRoute pop / Split View resize),
        // which unmounts ChatFeed completely.
        renderTree(false);
        expect(container.querySelector('[data-testid="modal"]')).not.toBeNull();

        const closeBtn = Array.from(container.querySelectorAll("button")).find(
            (btn) => btn.textContent === "Close",
        );
        expect(closeBtn).toBeDefined();
        act(() => {
            closeBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.querySelector('[data-testid="modal"]')).toBeNull();
    });

    test("gates one-shot alert focus on topInsetReady and applies topInset to insets and scroll offsets", () => {
        const stateWithPending = sdkState(
            [
                {
                    id: "a1",
                    turnId: "t1",
                    createdAt: "2026-01-01T00:00:00Z",
                    kind: "assistant_message",
                    text: "Need permission",
                    streaming: false,
                },
            ],
            [
                {
                    requestId: "req-1",
                    sessionId: "s1",
                    turnId: "t1",
                    kind: "approval",
                    requestKind: "command",
                    title: "Run command",
                    command: "ls",
                    createdAt: "2026-01-01T00:00:01Z",
                    options: ["allow_once", "deny"],
                },
            ],
        );
        useSdkSessionStore.setState({ sessions: { "b:s1": stateWithPending } });

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));

        const scrollHolder: { current: ((requestId: string, offsetY: number) => void) | null } = {
            current: null,
        };
        const renderFeed = (topInset: number, topInsetReady: boolean) => {
            act(() => {
                root.render(
                    <ThemeProvider theme={mobileTheme}>
                        <SessionMediaContext.Provider value={sessionMedia}>
                            <ChatFeed
                                sessionKey="b:s1"
                                sessionId="s1"
                                transport={dummyTransport}
                                focusRequestId="req-1"
                                topInset={topInset}
                                topInsetReady={topInsetReady}
                                registerScroll={(fn) => {
                                    scrollHolder.current = fn;
                                }}
                            />
                        </SessionMediaContext.Provider>
                    </ThemeProvider>,
                );
            });
        };

        // Before the floating header is measured, one-shot focus must not fire or be consumed.
        renderFeed(0, false);
        expect(captured.scrollCalls).toHaveLength(0);
        expect(captured.listProps?.scrollIndicatorInsets).toEqual({ top: 0, bottom: 28 });

        // Once measured, focus fires once with viewOffset = topInset + 8 and bottom clears the skirt.
        renderFeed(96, true);
        expect(captured.listProps?.scrollIndicatorInsets).toEqual({ top: 96, bottom: 28 });
        expect(captured.listProps?.contentContainerStyle).toEqual([
            { paddingTop: 8, paddingBottom: 68 },
            { paddingTop: 104 },
        ]);
        expect(captured.scrollCalls).toEqual([
            { index: 1, animated: true, viewPosition: 0, viewOffset: 104 },
        ]);

        // Re-rendering does not re-trigger the consumed one-shot focus.
        renderFeed(96, true);
        expect(captured.scrollCalls).toHaveLength(1);

        // Imperative request scroll combines topInset + 8 with question offsetY.
        expect(scrollHolder.current).not.toBeNull();
        scrollHolder.current?.("req-1", 40);
        expect(captured.scrollCalls[1]).toEqual({
            index: 1,
            animated: true,
            viewPosition: 0,
            viewOffset: 64,
        });
    });
});

describe("ChatFeed key requests", () => {
    function mountFeed(focusRequestId: string | null) {
        const container = document.createElement("div");
        const root = createRoot(container);
        cleanups.push(() => act(() => root.unmount()));
        act(() => {
            root.render(
                <ThemeProvider theme={mobileTheme}>
                    <SessionMediaContext.Provider value={sessionMedia}>
                        <ChatFeed
                            sessionKey="b:s1"
                            sessionId="s1"
                            transport={dummyTransport}
                            focusRequestId={focusRequestId}
                            registerScroll={() => {}}
                        />
                    </SessionMediaContext.Provider>
                </ThemeProvider>,
            );
        });
    }
    const show = (state: ReturnType<typeof sdkState>) =>
        act(() => useSdkSessionStore.setState({ sessions: { "b:s1": state } }));
    const open = secretRequest();
    const typed = () => sessionUi.getSecret("b:s1", "secret-1:pending").draft.value;
    const withOpen = () => sdkState([open], [], { openSecretRequests: [open] });

    test("an alert's tap scrolls to the card", () => {
        show(withOpen());
        mountFeed(open.id);
        expect(captured.scrollCalls).toEqual([
            { index: 0, animated: true, viewPosition: 0, viewOffset: 0 },
        ]);
    });

    test("typed text outlives a reconnect and goes once the request is settled", () => {
        show(withOpen());
        mountFeed(null);
        act(() => sessionUi.typeSecret("b:s1", "secret-1:pending", "value", "made-up"));
        show({ ...withOpen(), connectionState: "loading" });
        show({ ...withOpen(), generation: "g2" });
        expect(typed()).toBe("made-up");
        show(sdkState([secretRequest({ status: "saved", delivery: "sending" })]));
        expect(typed()).toBeUndefined();
    });

    test("typed text doesn't move into the card of an answer that may not have arrived", () => {
        show(withOpen());
        mountFeed(null);
        act(() => sessionUi.typeSecret("b:s1", "secret-1:pending", "value", "made-up"));
        const unconfirmed = secretRequest({ status: "saved", delivery: "unconfirmed" });
        show(sdkState([unconfirmed], [], { openSecretRequests: [unconfirmed] }));
        expect(typed()).toBeUndefined();
    });
});
