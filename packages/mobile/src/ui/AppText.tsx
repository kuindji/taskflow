import type { ReactElement } from "react";
import { Text, type TextProps } from "react-native";

import { FONT_CODE, FONT_CODE_BOLD, FONT_SANS } from "../theme/ThemeProvider";

export type AppTextWeight = keyof typeof FONT_SANS;

export interface AppTextProps extends TextProps {
    weight?: AppTextWeight;
    mono?: boolean;
}

/**
 * React Native `Text` wrapper defaulting to the bundled Rubik static cuts.
 * Static PostScript names carry weight directly, so numeric `fontWeight` is omitted.
 */
export function AppText({
    weight = "regular",
    mono = false,
    style,
    ...rest
}: AppTextProps): ReactElement {
    const fontFamily = mono
        ? weight === "bold" || weight === "semibold"
            ? FONT_CODE_BOLD
            : FONT_CODE
        : FONT_SANS[weight];
    return <Text {...rest} style={[{ fontFamily }, style]} />;
}
