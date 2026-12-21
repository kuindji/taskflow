import { createContext, useContext, useSyncExternalStore } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";

import type { MobileTheme } from "../lib/theme-build";

export type ReduceTransparencyState = "unknown" | boolean;

export type GlassFallbackSurface = "control" | "dropdown";

export interface GlassFallbackPalette {
    readonly backgroundColor: string;
    readonly borderColor: string;
    readonly foregroundColor: string;
    readonly mutedForegroundColor: string;
}

/**
 * Pure tracker for Accessibility Reduce Transparency.
 * Starts at `"unknown"` (safe matte default) and lets any live change event
 * supersede a late initial async query result.
 */
export function createReduceTransparencyTracker() {
    let state: ReduceTransparencyState = "unknown";
    let eventReceived = false;
    const listeners = new Set<() => void>();

    const publish = (next: ReduceTransparencyState) => {
        if (state === next) return;
        state = next;
        for (const listener of [...listeners]) listener();
    };

    return {
        getState: (): ReduceTransparencyState => state,
        isGlassAllowed: (): boolean => state === false,
        onInitialQuery: (enabled: boolean): void => {
            if (!eventReceived) publish(enabled);
        },
        onEvent: (enabled: boolean): void => {
            eventReceived = true;
            publish(enabled);
        },
        subscribe: (listener: () => void): (() => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

/** Checks whether the given OS and version string represent iOS 26 or newer. */
export function isIos26OrNewer(os: string, version: string | number | undefined): boolean {
    if (os !== "ios") return false;
    const major = Number.parseInt(String(version ?? ""), 10);
    return Number.isFinite(major) && major >= 26;
}

/**
 * Safe runtime check for iOS 26+ Liquid Glass; returns `false` on iOS < 26,
 * non-iOS platforms, or when the native module is absent (e.g. unit tests).
 */
export function isLiquidGlassRuntimeAvailable(): boolean {
    if (!isIos26OrNewer(Platform.OS, Platform.Version)) return false;
    try {
        return isGlassEffectAPIAvailable() && isLiquidGlassAvailable();
    } catch {
        return false;
    }
}

/**
 * Pure fallback colors for `GlassSurface` on iOS 18–25, Reduce Transparency, and unit tests.
 * Uses solid `theme.card` when Reduce Transparency is on, or the theme's translucent matte
 * fill (`glassFallbackFill` / `dropdownSurface`) otherwise.
 */
export function resolveGlassFallback(
    theme: MobileTheme,
    reduceTransparency: boolean,
    surface: GlassFallbackSurface = "control",
): GlassFallbackPalette {
    if (reduceTransparency) {
        return {
            backgroundColor: theme.card,
            borderColor: theme.glassRim,
            foregroundColor: theme.cardForeground,
            mutedForegroundColor: theme.cardMutedForeground,
        };
    }
    if (surface === "dropdown") {
        return {
            backgroundColor: theme.dropdownSurface,
            borderColor: theme.glassRim,
            foregroundColor: theme.dropdownForeground,
            mutedForegroundColor: theme.dropdownMutedForeground,
        };
    }
    return {
        backgroundColor: theme.glassFallbackFill,
        borderColor: theme.glassRim,
        foregroundColor: theme.glassFallbackForeground,
        mutedForegroundColor: theme.glassFallbackMutedForeground,
    };
}

const reduceTransparencyTracker = createReduceTransparencyTracker();
let reduceTransparencyInitialized = false;

function ensureReduceTransparencyStore(): void {
    if (reduceTransparencyInitialized) return;
    reduceTransparencyInitialized = true;
    const info = AccessibilityInfo as Partial<typeof AccessibilityInfo> | undefined;
    if (typeof info?.addEventListener === "function") {
        info.addEventListener("reduceTransparencyChanged", (enabled: boolean) => {
            reduceTransparencyTracker.onEvent(enabled);
        });
    }
    if (typeof info?.isReduceTransparencyEnabled === "function") {
        void info
            .isReduceTransparencyEnabled()
            .then((enabled) => {
                reduceTransparencyTracker.onInitialQuery(enabled);
            })
            .catch(() => {
                reduceTransparencyTracker.onInitialQuery(false);
            });
    } else {
        reduceTransparencyTracker.onInitialQuery(false);
    }
}

const subscribeReduceTransparency = (listener: () => void): (() => void) => {
    ensureReduceTransparencyStore();
    return reduceTransparencyTracker.subscribe(listener);
};

const getReduceTransparencySnapshot = (): ReduceTransparencyState => {
    ensureReduceTransparencyStore();
    return reduceTransparencyTracker.getState();
};

const getServerSnapshot = (): ReduceTransparencyState => "unknown";

/** Resolved glass rendering state for the current runtime and accessibility setting. */
export function useGlassState(): {
    readonly glassEnabled: boolean;
    readonly reduceTransparency: boolean;
} {
    const runtime = isLiquidGlassRuntimeAvailable();
    const state = useSyncExternalStore(
        subscribeReduceTransparency,
        getReduceTransparencySnapshot,
        getServerSnapshot,
    );
    return {
        glassEnabled: runtime && state === false,
        reduceTransparency: state === true,
    };
}

/** Context set by `GlassPillGroup` so child `GlassIconButton`s do not nest a second `GlassView`. */
export const GlassPillGroupContext = createContext<boolean>(false);

export function useInsideGlassPillGroup(): boolean {
    return useContext(GlassPillGroupContext);
}
