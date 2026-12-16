import type { ReactElement, ReactNode } from "react";

import type { MobileTheme } from "../lib/theme-build";
import { ThemeContext } from "./useTheme";

/** The bundled mono face, for code only: branches, commands, paths, code blocks. */
export const FONT_CODE = "JetBrainsMono-Regular";

export function ThemeProvider(props: { theme: MobileTheme; children: ReactNode }): ReactElement {
    return <ThemeContext.Provider value={props.theme}>{props.children}</ThemeContext.Provider>;
}
