import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import {
    makeSdkSessionKey,
    useSdkSessionStore,
    type SdkTransport,
} from "@taskflow/session-ui/core";
import { bundledThemes } from "@taskflow/shared";

import type { ConnectionContextValue } from "../connection/useConnection";
import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import { sessionUi } from "./session-ui-store";

interface CapturedInput {
    id: number;
    value?: string;
    autoFocus?: boolean;
    onChangeText?: (text: string) => void;
    clearCalls: number;
    focused: boolean;
}

let nextInputId = 0;
const mountedInputs: CapturedInput[] = [];
let nextFocused = false;
const keyboardListeners = new Map<string, (event?: unknown) => void>();
let keyboardDismissals = 0;

function FakeTextInput(props: {
    value?: string;
    autoFocus?: boolean;
    onChangeText?: (text: string) => void;
    ref?: { current: unknown } | ((instance: unknown) => void);
}) {
    const id = ++nextInputId;
    const entry: CapturedInput = {
        id,
        value: props.value,
        autoFocus: props.autoFocus,
        onChangeText: props.onChangeText,
        clearCalls: 0,
        focused: nextFocused,
    };
    const handle = {
        clear: () => {
            entry.clearCalls += 1;
        },
        isFocused: () => entry.focused,
    };
    if (typeof props.ref === "function") props.ref(handle);
    else if (props.ref) props.ref.current = handle;

    const existingIndex = mountedInputs.findIndex((item) => item.id === id);
    if (existingIndex === -1) mountedInputs.push(entry);
    else mountedInputs[existingIndex] = entry;

    return createElement("textarea", {
        "data-input-id": String(id),
        value: props.value ?? "",
        readOnly: true,
    });
}

await mock.module("react-native", () => ({
    AccessibilityInfo: {
        isReduceTransparencyEnabled: () => Promise.resolve(false),
        addEventListener: () => ({ remove: () => {} }),
    },
    Keyboard: {
        addListener: (name: string, listener: (event?: unknown) => void) => {
            keyboardListeners.set(name, listener);
            return { remove: () => keyboardListeners.delete(name) };
        },
        dismiss: () => {
            keyboardDismissals += 1;
        },
    },
    Dimensions: { get: () => ({ width: 834, height: 1210 }) },
    Platform: { OS: "ios", Version: "18.4", isPad: true },
    Pressable: (props: {
        children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
        onPress?: () => void;
        disabled?: boolean;
        accessibilityLabel?: string;
    }) =>
        createElement(
            "button",
            {
                type: "button",
                "aria-label": props.accessibilityLabel,
                disabled: props.disabled,
                onClick: props.disabled ? undefined : props.onPress,
            },
            typeof props.children === "function"
                ? props.children({ pressed: false })
                : props.children,
        ),
    StyleSheet: {
        create: <T extends Record<string, unknown>>(styles: T): T => styles,
        hairlineWidth: 1,
    },
    Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
    TextInput: FakeTextInput,
    View: (props: { children?: ReactNode }) => createElement("div", null, props.children),
}));

await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => createElement("svg", null),
}));

await mock.module("expo-image-picker", () => ({
    launchImageLibraryAsync: () => Promise.resolve({ canceled: true }),
}));

await mock.module("expo-glass-effect", () => ({
    GlassView: (props: { children?: ReactNode }) => createElement("div", null, props.children),
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));

await mock.module("../native/composer-image-deps", () => ({
    composerImageDeps: {},
}));

await mock.module("../native/local-file-holds-store", () => ({
    localFileHolds: () => ({ discard: () => {} }),
}));

await mock.module("./attachment-drafts-store", () => ({
    attachmentDrafts: { forSession: () => null },
}));

await mock.module("./media/ComposerAttachments", () => ({
    ComposerAttachments: () => null,
}));

const { ConnectionContext } = await import("../connection/useConnection");
const { ThemeProvider } = await import("../theme/ThemeProvider");
const { Composer } = await import("./Composer");

const mockConnection = { backendId: "b1", media: null } as unknown as ConnectionContextValue;

const theme = buildMobileTheme(bundledThemes[0].source);
const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    mountedInputs.length = 0;
    nextInputId = 0;
    nextFocused = false;
    useSdkSessionStore.setState({
        sessions: {},
        draftsBySession: {},
        draftRevisionsBySession: {},
    });
    sessionUi.clearAll();
});

function mountComposer(transport: SdkTransport, sessionId = "s1") {
    const sessionKey = makeSdkSessionKey("b1", sessionId);
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
        root.render(
            <ConnectionContext.Provider value={mockConnection}>
                <ThemeProvider theme={theme}>
                    <Composer sessionKey={sessionKey} sessionId={sessionId} transport={transport} />
                </ThemeProvider>
            </ConnectionContext.Provider>,
        );
    });
    cleanups.push(() => act(() => root.unmount()));
    return { container, sessionKey };
}

describe("Composer", () => {
    test("clears draft, resets native TextInput, preserves focus, and drops stale onChangeText after send", async () => {
        const sent: unknown[] = [];
        const transport: SdkTransport = {
            sendRequest: async <TRes,>(_type: string, payload: unknown) => {
                sent.push(payload);
                return {} as TRes;
            },
            subscribeEvents: () => () => {},
        };

        nextFocused = true;
        const { container, sessionKey } = mountComposer(transport);
        const beforeSendInput = mountedInputs.at(-1);
        expect(beforeSendInput).toBeDefined();

        act(() => {
            beforeSendInput?.onChangeText?.("Hello agent");
        });
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBe("Hello agent");

        const sendButton = container.querySelector('button[aria-label="Send"]');
        expect(sendButton).not.toBeNull();
        const staleOnChange = mountedInputs.at(-1)?.onChangeText;

        await act(async () => {
            sendButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ sessionId: "s1", text: "Hello agent" });
        expect(typeof (sent[0] as { clientMessageId?: unknown } | undefined)?.clientMessageId).toBe(
            "string",
        );
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBeUndefined();

        const afterSendInput = mountedInputs.at(-1);
        expect(afterSendInput?.value).toBe("");
        expect(afterSendInput?.autoFocus).toBe(true);
        expect(mountedInputs.some((entry) => entry.clearCalls > 0)).toBe(true);

        // A queued native onChange from the pre-clear TextInput must not restore the sent text.
        act(() => {
            staleOnChange?.("Hello agent");
        });
        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBeUndefined();
    });

    test("offers Hide keyboard on iPad only while the keyboard is up", () => {
        const transport: SdkTransport = {
            sendRequest: async <TRes,>() => ({}) as TRes,
            subscribeEvents: () => () => {},
        };
        const { container } = mountComposer(transport);
        const hideButton = () =>
            Array.from(container.querySelectorAll("button")).find((button) =>
                button.textContent?.includes("Hide keyboard"),
            );
        expect(hideButton()).toBeUndefined();

        const show = (screenY: number) =>
            act(() => keyboardListeners.get("keyboardWillShow")?.({ endCoordinates: { screenY } }));
        show(870);
        const button = hideButton();
        expect(button).toBeDefined();
        const before = keyboardDismissals;
        act(() => button?.click());
        expect(keyboardDismissals).toBe(before + 1);

        act(() => keyboardListeners.get("keyboardWillHide")?.());
        expect(hideButton()).toBeUndefined();

        // The system hide key ends with a frame below the window.
        show(870);
        expect(hideButton()).toBeDefined();
        show(1210);
        expect(hideButton()).toBeUndefined();
    });

    test("preserves draft when sendPrompt rejects", async () => {
        const transport: SdkTransport = {
            sendRequest: async () => {
                throw new Error("offline");
            },
            subscribeEvents: () => () => {},
        };

        const { container, sessionKey } = mountComposer(transport);
        act(() => {
            mountedInputs.at(-1)?.onChangeText?.("Keep me");
        });

        const sendButton = container.querySelector('button[aria-label="Send"]');
        await act(async () => {
            sendButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(useSdkSessionStore.getState().draftsBySession[sessionKey]).toBe("Keep me");
        expect(mountedInputs.at(-1)?.value).toBe("Keep me");
        expect(mountedInputs.every((entry) => entry.clearCalls === 0)).toBe(true);
    });
});
