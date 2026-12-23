import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";

import { act, createElement, createRoot } from "../lib/test-react";

interface KeyboardFrame {
    duration: number;
    endCoordinates: { screenX: number; screenY: number; width: number; height: number };
}

const keyboardListeners = new Map<string, (event?: KeyboardFrame) => void>();
const configured: Record<string, unknown>[] = [];

const measurable = {
    measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) =>
        done(0, 100, 400, 700),
};

await mock.module("react-native", () => ({
    Dimensions: { get: () => ({ width: 400, height: 800 }) },
    Keyboard: {
        addListener: (name: string, listener: (event?: KeyboardFrame) => void) => {
            keyboardListeners.set(name, listener);
            return { remove: () => keyboardListeners.delete(name) };
        },
    },
    LayoutAnimation: {
        configureNext: (config: Record<string, unknown>) => configured.push(config),
    },
    Platform: { OS: "ios" },
    StyleSheet: { create: <T,>(styles: T): T => styles },
    View: (props: { children?: ReactNode; ref?: { current: unknown } }) => {
        if (props.ref) props.ref.current = measurable;
        return createElement("div", null, props.children);
    },
}));

const { KeyboardAvoider } = await import("./KeyboardAvoider");

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    configured.length = 0;
});

function mount() {
    const root = createRoot(document.createElement("div"));
    act(() => root.render(<KeyboardAvoider>chat</KeyboardAvoider>));
    cleanups.push(() => act(() => root.unmount()));
}

function moveKeyboard(top: number) {
    act(() =>
        keyboardListeners.get("keyboardWillChangeFrame")?.({
            duration: 250,
            endCoordinates: { screenX: 0, screenY: top, width: 400, height: 300 },
        }),
    );
}

describe("KeyboardAvoider", () => {
    test("animates updates only, never views being removed", () => {
        mount();
        moveKeyboard(500);
        expect(configured).toEqual([{ duration: 250, update: { type: "keyboard" } }]);
    });

    test("leaves no animation armed when the keyboard covers as much as before", () => {
        mount();
        moveKeyboard(800);
        expect(configured).toHaveLength(0);
        moveKeyboard(500);
        moveKeyboard(500);
        expect(configured).toHaveLength(1);
    });

    test("animates again after the keyboard has gone", () => {
        mount();
        moveKeyboard(500);
        act(() => keyboardListeners.get("keyboardDidHide")?.());
        moveKeyboard(500);
        expect(configured).toHaveLength(2);
    });
});
