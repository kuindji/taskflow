import { bundledThemes, DEFAULT_THEME_ID, type ThemeRecord } from "@taskflow/shared";

import { buildMobileTheme, type MobileTheme } from "../lib/theme-build";

function bundledTheme(id: string): ThemeRecord {
    const record =
        bundledThemes.find((theme) => theme.id === id) ??
        bundledThemes.find((theme) => theme.id === DEFAULT_THEME_ID);
    if (!record) throw new Error(`Taskflow has no theme ${id}`);
    return record;
}

/** The app's theme for a bundled theme id; unknown ids use the default theme. */
export function mobileThemeById(id: string): MobileTheme {
    return buildMobileTheme(bundledTheme(id).source);
}
