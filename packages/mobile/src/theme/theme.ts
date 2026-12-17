import { buildMobileTheme, type MobileTheme } from "../lib/theme-build";
import { pickThemeRecord } from "../lib/theme-pick";

/** The app's theme for a bundled theme id; unknown ids use the default theme. */
export function mobileThemeById(id: string): MobileTheme {
    return buildMobileTheme(pickThemeRecord(id, []).source);
}
