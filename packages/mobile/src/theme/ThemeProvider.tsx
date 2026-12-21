import type { ReactElement, ReactNode } from "react";

import type { MobileTheme } from "../lib/theme-build";
import { ThemeContext } from "./useTheme";

export { FONT_CODE, FONT_CODE_BOLD, FONT_SANS } from "./fonts";

export function ThemeProvider(props: { theme: MobileTheme; children: ReactNode }): ReactElement {
    return <ThemeContext.Provider value={props.theme}>{props.children}</ThemeContext.Provider>;
}
