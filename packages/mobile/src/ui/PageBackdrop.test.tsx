import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ComponentProps, ReactNode } from "react";

import { bundledThemes } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";
import type { ChatBackground } from "../native/chat-background";

const Box = (props: { children?: ReactNode }) => createElement("div", null, props.children);
const Nothing = () => null;
const theme = buildMobileTheme(bundledThemes[0].source);
const platform = { OS: "ios", isPad: false };
let tiles: ComponentProps<typeof ChatBackground>[] = [];

await mock.module("react-native", () => ({
    Platform: platform,
    StyleSheet: { absoluteFill: {}, create: <T,>(styles: T): T => styles },
    View: Box,
}));
await mock.module("react-native-safe-area-context", () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
await mock.module("react-native-svg", () => ({
    default: () => createElement("svg", null),
    Defs: Nothing,
    LinearGradient: Nothing,
    RadialGradient: Nothing,
    Rect: Nothing,
    Stop: Nothing,
}));
await mock.module("../theme/useTheme", () => ({ useTheme: () => theme }));
await mock.module("../native/chat-background", () => ({
    ChatBackground: (props: ComponentProps<typeof ChatBackground>) => {
        tiles.push(props);
        return null;
    },
}));

const { PageBackdrop } = await import("./PageBackdrop");

describe("what a page sits on", () => {
    let container: HTMLElement;
    let root: ReturnType<typeof createRoot>;
    beforeEach(() => {
        tiles = [];
        container = document.createElement("div");
        root = createRoot(container);
    });
    afterEach(() => act(() => root.unmount()));
    const render = (isPad: boolean) => {
        platform.isPad = isPad;
        act(() => root.render(<PageBackdrop />));
    };

    test("an iPhone has the chats' tile under the glow", () => {
        render(false);
        expect(tiles.at(-1)).toMatchObject({
            canvasColor: theme.background,
            tileColor: theme.accent,
            tileOpacity: theme.chatTileOpacity,
        });
        expect(container.querySelectorAll("svg").length).toBe(1);
    });

    test("an iPad has only the glow", () => {
        render(true);
        expect(tiles).toEqual([]);
        expect(container.querySelectorAll("svg").length).toBe(1);
    });
});

await mock.module("../native/tab-bar", () => ({
    NativeTabBar: () => createElement("nav"),
}));
const { HomeTabs } = await import("../navigation/HomeTabs");

test("only the iPad sidebar has a fade behind the main tabs", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
        for (const isPad of [false, true]) {
            platform.isPad = isPad;
            act(() =>
                root.render(
                    <HomeTabs
                        selected="projects"
                        onSelect={() => {}}
                        view="projects"
                        screens={{ projects: "Projects" }}
                    />,
                ),
            );
            expect(container.querySelector("nav")).not.toBeNull();
            expect(container.querySelectorAll("svg").length).toBe(isPad ? 1 : 0);
        }
    } finally {
        act(() => root.unmount());
    }
});
