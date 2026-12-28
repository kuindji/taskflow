import { afterEach, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { SdkTransport } from "@taskflow/session-ui/core";
import { MSG, type FileReadResponse } from "@taskflow/shared";
import { act, createElement, createRoot } from "../../lib/test-react";
import { mobileThemeById } from "../../theme/theme";

const box = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
let initialRow = 0;
let flatListStyle: { minWidth?: number } | undefined;
let flatListContentStyle: { paddingVertical?: number } | undefined;
let scrollContentStyle: { paddingVertical?: number } | undefined;
let codeNumberOfLines: number | undefined;
await mock.module("react-native", () => ({
    ActivityIndicator: () => null,
    View: box,
    Text: (props: { children?: ReactNode; numberOfLines?: number; selectable?: boolean }) => {
        if (props.selectable) codeNumberOfLines = props.numberOfLines;
        return createElement("span", null, props.children);
    },
    ScrollView: (props: {
        children?: ReactNode;
        contentContainerStyle?: { paddingVertical?: number };
    }) => {
        scrollContentStyle = props.contentContainerStyle;
        return createElement("div", null, props.children);
    },
    Modal: box,
    FlatList: (props: {
        data: unknown[];
        style?: { minWidth?: number };
        contentContainerStyle?: { paddingVertical?: number };
        initialScrollIndex: number;
        renderItem: (row: { item: unknown; index: number }) => ReactNode;
    }) => {
        initialRow = props.initialScrollIndex;
        flatListStyle = props.style;
        flatListContentStyle = props.contentContainerStyle;
        return props.data.map((item, index) =>
            createElement("div", { key: index }, props.renderItem({ item, index })),
        );
    },
    StyleSheet: { create: <T,>(style: T) => style, hairlineWidth: 1 },
}));
await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ bottom: 0 }),
}));
await mock.module("../../ui/SheetChrome", () => ({ SheetHeader: () => null }));
await mock.module("../../ui/Button", () => ({
    Button: ({ label, onPress }: { label: string; onPress: () => void }) =>
        createElement("button", { onClick: onPress }, label),
}));
const { ThemeProvider } = await import("../../theme/ThemeProvider");
const { FilePreviewSheet } = await import("./FilePreviewSheet");

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
afterEach(() => act(() => root.unmount()));

async function show(read: () => Promise<FileReadResponse>) {
    const requests: unknown[] = [];
    const transport: SdkTransport = {
        sendRequest: async <T,>(type: string, payload: unknown) => {
            requests.push({ type, payload });
            return (await read()) as T;
        },
        subscribeEvents: () => () => {},
    };
    root = createRoot(container);
    await act(async () =>
        root.render(
            <ThemeProvider theme={mobileThemeById("")}>
                <FilePreviewSheet
                    path="src/file.ts"
                    line={12}
                    sessionId="chat"
                    transport={transport}
                    onClose={() => {}}
                />
            </ThemeProvider>,
        ),
    );
    return requests;
}

test("only the chat preview request is made and the referenced line is in view", async () => {
    const requests = await show(async () => ({ content: "\n".repeat(11) + "const line = 12;" }));
    expect(requests).toEqual([
        { type: MSG.SDK_SESSION_FILE_PREVIEW, payload: { sessionId: "chat", path: "src/file.ts" } },
    ]);
    expect(initialRow).toBe(8);
    expect(container.textContent).toContain("const line = 12;");
});

test("failed previews can retry and explain a binary response", async () => {
    let calls = 0;
    await show(async () => {
        if (!calls++) throw new Error("offline");
        return { state: "binary" };
    });
    expect(container.textContent).toContain("File unavailable");
    await act(async () => container.querySelector("button")?.click());
    expect(container.textContent).toContain("binary file");
});

test("long lines widen the list for horizontal scroll and minified lines skip highlighting", async () => {
    await show(async () => ({ content: `const x = "${"a".repeat(200)}";` }));
    expect(flatListStyle?.minWidth).toBeGreaterThan(1500);
    expect(flatListContentStyle?.paddingVertical).toBe(10);
    expect(scrollContentStyle?.paddingVertical).toBeUndefined();
    expect(codeNumberOfLines).toBe(1);
    // Highlighted code wraps tokens in nested spans inside the code span.
    expect(container.querySelectorAll("span span").length).toBeGreaterThan(0);

    act(() => root.unmount());
    await show(async () => ({ content: `const x = "${"a".repeat(1200)}";` }));
    // Minified single-line files stay plain text (no nested token spans).
    expect(container.querySelectorAll("span span").length).toBe(0);
    expect(flatListStyle?.minWidth).toBeGreaterThan(10_000);
});
