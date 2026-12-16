import { createContext, useContext } from "react";

import type { MobileTheme } from "../lib/theme-build";

export const ThemeContext = createContext<MobileTheme | null>(null);

export function useTheme(): MobileTheme {
    const theme = useContext(ThemeContext);
    if (!theme) throw new Error("useTheme() needs a ThemeProvider");
    return theme;
}
