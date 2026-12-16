import { DEFAULT_THEME_ID } from "@taskflow/shared";
import { lazy, Suspense, useMemo, useState, type ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { GateScreen } from "./dev/GateScreen";
import { ThemeProvider } from "./theme/ThemeProvider";
import { mobileThemeById } from "./theme/theme";

// Bundled only when EXPO_PUBLIC_PROBE=1 at bundle time: Metro inlines the variable and the
// minifier drops the branch, so a Release build without it carries no probe code.
const MarkdownProbe =
    process.env.EXPO_PUBLIC_PROBE === "1"
        ? lazy(() => import("./dev/MarkdownProbe").then((m) => ({ default: m.MarkdownProbe })))
        : null;

export default function App(): ReactElement {
    // Section 4 replaces this with the connected machine's theme.
    const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);
    const theme = useMemo(() => mobileThemeById(themeId), [themeId]);
    return (
        <SafeAreaProvider>
            <ThemeProvider theme={theme}>
                {MarkdownProbe ? (
                    <Suspense fallback={null}>
                        <MarkdownProbe />
                    </Suspense>
                ) : __DEV__ ? (
                    <GateScreen themeId={themeId} onThemeChange={setThemeId} />
                ) : null}
            </ThemeProvider>
        </SafeAreaProvider>
    );
}
