import { mock } from "bun:test";
import type { TerminalGrid } from "@taskflow/shared";
import type { ReactNode, Ref } from "react";

import { createElement, useState } from "../lib/test-react";
import type { TerminalViewHandle } from "../native/terminal-view";

/** Test helper: import it before a terminal screen. It replaces what only runs on a device. */

interface ViewProps {
    ref?: Ref<TerminalViewHandle>;
    fontSize: number;
    readOnly: boolean;
    focusRequest: number;
    theme: { background: string };
    onInput(data: string): void;
    onPaste(text: string): void;
    onSize(grid: TerminalGrid): void;
    onHardwareKeyboard(connected: boolean): void;
}

interface FakeAlertButton {
    text: string;
    onPress?: () => void;
}

/** The device as the test left it. `resetDevice` puts it back. */
export const device = {
    /** What the native view was last given. */
    view: null as ViewProps | null,
    /** How many native views there have been. */
    views: 0,
    viewCalls: [] as string[],
    isFocused: true,
    clipboard: "",
    isKeyboardUp: false,
    appState: "active",
    alert: null as { title: string; buttons: FakeAlertButton[] } | null,
};
export const appStateListeners = new Set<(state: string) => void>();

export function resetDevice(): void {
    Object.assign(device, {
        view: null,
        views: 0,
        viewCalls: [],
        isFocused: true,
        clipboard: "",
        isKeyboardUp: false,
        appState: "active",
        alert: null,
    });
}

const handle: TerminalViewHandle = {
    writeOutput: (data, reset) => {
        device.viewCalls.push(`${reset ? "reset" : "write"} ${data}`);
        return Promise.resolve();
    },
    setGrid: ({ cols, rows }) => {
        device.viewCalls.push(`grid ${cols}x${rows}`);
        return Promise.resolve();
    },
    resetInput: () => {
        device.viewCalls.push("reset input");
        return Promise.resolve();
    },
    dismissKeyboard: () => {
        device.viewCalls.push("dismiss keyboard");
        return Promise.resolve();
    },
    isBracketedPaste: () => Promise.resolve(true),
};

export const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

await mock.module("react-native", () => ({
    Alert: {
        alert: (title: string, _message: string | undefined, buttons: FakeAlertButton[]) => {
            device.alert = { title, buttons };
        },
    },
    AppState: {
        get currentState() {
            return device.appState;
        },
        addEventListener: (_: string, listener: (state: string) => void) => {
            appStateListeners.add(listener);
            return { remove: () => appStateListeners.delete(listener) };
        },
    },
    Pressable: (props: {
        children?: ReactNode;
        onPress?: () => void;
        disabled?: boolean;
        accessibilityLabel?: string;
        accessibilityState?: { selected?: boolean };
    }) =>
        createElement(
            "button",
            {
                type: "button",
                "aria-label": props.accessibilityLabel,
                "aria-pressed": props.accessibilityState?.selected === true,
                disabled: props.disabled,
                onClick: props.onPress,
            },
            props.children,
        ),
    ScrollView: Box,
    StyleSheet: { absoluteFill: {}, create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("@react-navigation/native", () => ({ useIsFocused: () => device.isFocused }));
await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));
await mock.module("expo-clipboard", () => ({
    getStringAsync: () => Promise.resolve(device.clipboard),
    setStringAsync: (text: string) => {
        device.clipboard = text;
        return Promise.resolve(true);
    },
}));
await mock.module("../native/terminal-view", () => ({
    TerminalView: (props: ViewProps) => {
        device.view = props;
        const [isNew, setIsNew] = useState(true);
        if (isNew) {
            device.views += 1;
            setIsNew(false);
        }
        if (props.ref && typeof props.ref === "object") props.ref.current = handle;
        return createElement("div", { "data-terminal": "" });
    },
}));
await mock.module("../native/use-keyboard-visible", () => ({
    useKeyboardVisible: () => device.isKeyboardUp,
}));
await mock.module("../native/preferences", () => ({
    loadTerminalFontSize: () => Promise.resolve(13),
    saveTerminalFontSize: () => Promise.resolve(),
}));
await mock.module("../connection/useSocketUp", () => ({ useSocketUp: () => true }));
await mock.module("../session/KeyboardAvoider", () => ({ KeyboardAvoider: Box }));
await mock.module("../sidebar/StatusDot", () => ({ StatusDot: () => null }));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));
await mock.module("../ui/Chrome", () => ({
    BottomDock: ({ children }: { children?: ReactNode }) => <>{children}</>,
    HEADER_FADE_TAIL: 22,
}));
