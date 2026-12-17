// Adapted from pingdotgg/t3code@8f52da1d59d9f786251ff0bb2812e632a41fcfde,
// apps/mobile/src/connection/app-state-wakeups.ts.
// Copyright (c) 2026 T3 Tools Inc. MIT License; see THIRD_PARTY_LICENSES.md.

export const LONG_BACKGROUND_AFTER_MS = 10_000;

/**
 * Classifies a return to `active`. `backgroundedAtMs` is the time of the last real background,
 * which `inactive` never touches: iOS goes inactive without suspending for Control Center,
 * alerts and the app switcher, and those need no wakeup (null).
 */
export function wakeupOnActive(
    backgroundedAtMs: number | null,
    activeAtMs: number,
): "foreground-long" | "foreground-probe" | null {
    if (backgroundedAtMs === null) return null;
    return activeAtMs - backgroundedAtMs >= LONG_BACKGROUND_AFTER_MS
        ? "foreground-long"
        : "foreground-probe";
}
