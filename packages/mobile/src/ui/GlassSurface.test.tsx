import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { bundledThemes, contrastRatio, type AnsiColors } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";
import { buildMobileTheme } from "../lib/theme-build";

interface CapturedGlassViewProps {
    colorScheme?: string;
    glassEffectStyle?: string;
    isInteractive?: boolean;
    style?: unknown;
}

const captured = {
    glassViews: [] as CapturedGlassViewProps[],
    fallbackViews: [] as { style?: unknown }[],
};

await mock.module("react-native", () => ({
    AccessibilityInfo: {
        isReduceTransparencyEnabled: () => Promise.resolve(false),
        addEventListener: () => ({ remove: () => {} }),
    },
    Platform: { OS: "ios", Version: "18.4" },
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
        hairlineWidth: 1,
    },
    Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
    View: (props: { children?: ReactNode; style?: unknown }) => {
        captured.fallbackViews.push({ style: props.style });
        return createElement("div", null, props.children);
    },
}));

await mock.module("react-native-svg", () => ({
    parse: () => ({ tag: "svg", props: {}, children: [] }),
    SvgAst: () => createElement("svg", null),
}));

await mock.module("expo-glass-effect", () => ({
    GlassView: (props: CapturedGlassViewProps & { children?: ReactNode }) => {
        const { children, ...rest } = props;
        captured.glassViews.push(rest);
        return createElement("div", { "data-testid": "glass-view" }, children);
    },
    isGlassEffectAPIAvailable: () => false,
    isLiquidGlassAvailable: () => false,
}));

const { ThemeProvider } = await import("../theme/ThemeProvider");
const { createReduceTransparencyTracker, isIos26OrNewer, resolveGlassFallback } =
    await import("./glass-surface-model");
const { GlassIconButton, GlassPillButton, GlassPillGroup, GlassSurface } =
    await import("./GlassSurface");

const darkTheme = buildMobileTheme(
    bundledThemes.find((t) => !t.id.includes("light"))?.source ?? bundledThemes[0].source,
);
const lightTheme = buildMobileTheme(
    bundledThemes.find((t) => t.id === "journal-light")?.source ?? bundledThemes[0].source,
);

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    captured.glassViews.length = 0;
    captured.fallbackViews.length = 0;
});

async function mount(node: ReactNode, theme = darkTheme) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
        root.render(<ThemeProvider theme={theme}>{node}</ThemeProvider>);
        await Promise.resolve();
    });
    cleanups.push(() => act(() => root.unmount()));
    return { container };
}

describe("glass-surface-model helpers", () => {
    test("isIos26OrNewer checks platform and major iOS version", () => {
        expect(isIos26OrNewer("ios", "26.0")).toBe(true);
        expect(isIos26OrNewer("ios", "26.2.1")).toBe(true);
        expect(isIos26OrNewer("ios", 27)).toBe(true);
        expect(isIos26OrNewer("ios", "25.9")).toBe(false);
        expect(isIos26OrNewer("ios", "18.4")).toBe(false);
        expect(isIos26OrNewer("android", "26")).toBe(false);
        expect(isIos26OrNewer("ios", undefined)).toBe(false);
    });

    test("createReduceTransparencyTracker starts unknown and lets live events win over late initial query", () => {
        const tracker = createReduceTransparencyTracker();
        let notifications = 0;
        const unsubscribe = tracker.subscribe(() => {
            notifications += 1;
        });

        expect(tracker.getState()).toBe("unknown");
        expect(tracker.isGlassAllowed()).toBe(false);

        tracker.onInitialQuery(false);
        expect(tracker.getState()).toBe(false);
        expect(tracker.isGlassAllowed()).toBe(true);
        expect(notifications).toBe(1);

        // Duplicate state does not re-notify
        tracker.onInitialQuery(false);
        expect(notifications).toBe(1);

        // Live event flips state and supersedes any later initial query
        const secondTracker = createReduceTransparencyTracker();
        secondTracker.onEvent(true);
        secondTracker.onInitialQuery(false);
        expect(secondTracker.getState()).toBe(true);
        expect(secondTracker.isGlassAllowed()).toBe(false);

        unsubscribe();
    });

    test("resolveGlassFallback returns matched fill and foreground tokens normally and under Reduce Transparency", () => {
        expect(resolveGlassFallback(darkTheme, false, "control")).toEqual({
            backgroundColor: darkTheme.glassFallbackFill,
            borderColor: darkTheme.glassRim,
            foregroundColor: darkTheme.glassFallbackForeground,
            mutedForegroundColor: darkTheme.glassFallbackMutedForeground,
        });
        expect(resolveGlassFallback(darkTheme, false, "dropdown")).toEqual({
            backgroundColor: darkTheme.dropdownSurface,
            borderColor: darkTheme.glassRim,
            foregroundColor: darkTheme.dropdownForeground,
            mutedForegroundColor: darkTheme.dropdownMutedForeground,
        });
        expect(resolveGlassFallback(darkTheme, true, "control")).toEqual({
            backgroundColor: darkTheme.card,
            borderColor: darkTheme.glassRim,
            foregroundColor: darkTheme.cardForeground,
            mutedForegroundColor: darkTheme.cardMutedForeground,
        });
        expect(resolveGlassFallback(lightTheme, true, "dropdown")).toEqual({
            backgroundColor: lightTheme.card,
            borderColor: lightTheme.glassRim,
            foregroundColor: lightTheme.cardForeground,
            mutedForegroundColor: lightTheme.cardMutedForeground,
        });

        const greyAnsi: AnsiColors = {
            black: "#808080",
            red: "#808080",
            green: "#808080",
            yellow: "#808080",
            blue: "#808080",
            magenta: "#808080",
            cyan: "#808080",
            white: "#808080",
            brightBlack: "#808080",
            brightRed: "#808080",
            brightGreen: "#808080",
            brightYellow: "#808080",
            brightBlue: "#808080",
            brightMagenta: "#808080",
            brightCyan: "#808080",
            brightWhite: "#808080",
        };
        for (const grey of ["#757575", "#767676"]) {
            const greyTheme = buildMobileTheme({
                version: 1,
                name: "Grey",
                origin: "imported",
                colors: {
                    background: grey,
                    foreground: "#888888",
                    cursor: "#888888",
                    cursorText: grey,
                    selection: "#808080",
                    selectionText: "#888888",
                    ansi: greyAnsi,
                },
            });
            for (const reduceTransparency of [false, true]) {
                for (const surface of ["control", "dropdown"] as const) {
                    const palette = resolveGlassFallback(greyTheme, reduceTransparency, surface);
                    expect(
                        contrastRatio(palette.foregroundColor, palette.backgroundColor),
                    ).toBeGreaterThanOrEqual(4.5);
                    expect(
                        contrastRatio(palette.mutedForegroundColor, palette.backgroundColor),
                    ).toBeGreaterThanOrEqual(4.5);
                }
            }
        }
    });
});

describe("GlassSurface, GlassIconButton, and GlassPillGroup", () => {
    test("renders GlassView without isInteractive when glassEnabled is true", async () => {
        await mount(<GlassSurface glassEnabled={true} />, darkTheme);
        expect(captured.glassViews.length).toBeGreaterThanOrEqual(1);
        expect(captured.glassViews.at(-1)?.colorScheme).toBe("dark");
        expect(captured.glassViews.at(-1)?.glassEffectStyle).toBe("regular");
        expect(captured.glassViews.at(-1)?.isInteractive).toBeUndefined();

        captured.glassViews.length = 0;
        await mount(<GlassSurface glassEnabled={true} />, lightTheme);
        expect(captured.glassViews.length).toBeGreaterThanOrEqual(1);
        expect(captured.glassViews.at(-1)?.colorScheme).toBe("light");
    });

    test("renders matte fallback View when glassEnabled is false", async () => {
        await mount(<GlassSurface glassEnabled={false} />, darkTheme);
        expect(captured.glassViews).toHaveLength(0);
        const serialized = JSON.stringify(captured.fallbackViews);
        expect(serialized).toContain(darkTheme.glassFallbackFill);
        expect(serialized).toContain(darkTheme.glassRim);
    });

    test("omits hairline border on matte fallback when borderless is true", async () => {
        await mount(<GlassSurface glassEnabled={false} borderless />, darkTheme);
        const serialized = JSON.stringify(captured.fallbackViews);
        expect(serialized).toContain(darkTheme.glassFallbackFill);
        expect(serialized).not.toContain(darkTheme.glassRim);
        expect(serialized).not.toContain("borderWidth");
    });

    test("GlassPillGroup shares one outer surface without double-wrapping child GlassIconButtons", async () => {
        const { container } = await mount(
            <GlassPillGroup>
                <GlassIconButton icon="plus" accessibilityLabel="New task" onPress={() => {}} />
                <GlassIconButton icon="monitor" accessibilityLabel="Machines" onPress={() => {}} />
            </GlassPillGroup>,
            darkTheme,
        );
        const buttons = container.querySelectorAll("button");
        expect(buttons).toHaveLength(2);
        // Only the outer GlassPillGroup gets the fallback fill, not the two inner buttons.
        const fallbackFillMatches = captured.fallbackViews.filter((view) =>
            JSON.stringify(view.style).includes(darkTheme.glassFallbackFill),
        );
        expect(fallbackFillMatches).toHaveLength(1);
    });

    test("GlassPillButton uses contrast-safe fallback foreground on Gruvbox Dark", async () => {
        const gruvbox = buildMobileTheme(
            bundledThemes.find((t) => t.id === "gruvbox-dark")?.source ?? bundledThemes[0].source,
        );
        const palette = resolveGlassFallback(gruvbox, true, "control");
        expect(contrastRatio(palette.foregroundColor, palette.backgroundColor)).toBeGreaterThanOrEqual(
            4.5,
        );
        const { container } = await mount(<GlassPillButton label="Edit" onPress={() => {}} />, gruvbox);
        expect(container.querySelector('button[aria-label="Edit"]')?.textContent).toBe("Edit");
    });

    test("GlassPillButton renders an accessible frosted button with its text label", async () => {
        let pressed = false;
        const { container } = await mount(
            <GlassPillButton
                label="Close"
                onPress={() => {
                    pressed = true;
                }}
            />,
            darkTheme,
        );
        const button = container.querySelector('button[aria-label="Close"]');
        expect(button).not.toBeNull();
        expect(button?.textContent).toBe("Close");
        act(() => {
            button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(pressed).toBe(true);
    });
});
