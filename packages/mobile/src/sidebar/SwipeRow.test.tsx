import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { GestureResponderEvent, PanResponderCallbacks } from "react-native";
import { bundledThemes } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

let pan: PanResponderCallbacks = {};

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);

await mock.module("react-native", () => ({
    Animated: {
        Value: class {
            setValue() {}
            stopAnimation() {}
        },
        View: Box,
        timing: () => ({
            start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
        }),
    },
    PanResponder: {
        create: (config: PanResponderCallbacks) => {
            pan = config;
            return { panHandlers: {} };
        },
    },
    Pressable: (props: { children?: ReactNode }) =>
        createElement("button", { type: "button" }, props.children),
    StyleSheet: { absoluteFill: {}, create: <T,>(styles: T): T => styles, hairlineWidth: 1 },
    View: Box,
}));
await mock.module("../ui/AppText", () => ({ AppText: Box }));
await mock.module("../ui/PenIcon", () => ({ PenIcon: () => null }));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { SwipeRow } = await import("./SwipeRow");

const theme = buildMobileTheme(bundledThemes[0].source);
let unmount = () => {};
afterEach(() => unmount());

/** Drags to `points` in steps and lets go. As in React Native, the count restarts at the claim. */
function drag(points: number, step: number): void {
    const event = {} as GestureResponderEvent;
    let claimedAt: number | null = null;
    const at = (x: number) => ({
        dx: x - (claimedAt ?? 0),
        dy: 0,
        vx: 0,
        vy: 0,
        x0: 0,
        y0: 0,
        moveX: x,
        moveY: 0,
        numberActiveTouches: 1,
        stateID: 1,
    });
    act(() => {
        for (let x = step; Math.abs(x) <= Math.abs(points); x += step) {
            if (claimedAt !== null) {
                pan.onPanResponderMove?.(event, at(x));
            } else if (pan.onMoveShouldSetPanResponder?.(event, at(x))) {
                claimedAt = x;
                void pan.onPanResponderGrant?.(event, at(x));
            }
        }
        pan.onPanResponderRelease?.(event, at(points));
    });
}

function mountRow() {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() =>
        root.render(
            <ThemeProvider theme={theme}>
                <SwipeRow actionLabel="Chats" onAction={() => {}} enabled>
                    row
                </SwipeRow>
            </ThemeProvider>,
        ),
    );
    unmount = () => act(() => root.unmount());
    return { isOpen: () => container.textContent?.includes("Chats") ?? false };
}

describe("SwipeRow", () => {
    test("opens by how far the finger went, the way to the claim included", () => {
        const row = mountRow();
        drag(-45, -15);
        expect(row.isOpen()).toBe(true);
    });

    test("closes again after a shorter drag", () => {
        const row = mountRow();
        drag(-40, -10);
        expect(row.isOpen()).toBe(false);
    });
});
