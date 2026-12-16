import { DEFAULT_THEME_ID } from "@taskflow/shared";
import { useMemo, useState, type ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { GateScreen } from "./dev/GateScreen";
import { ThemeProvider } from "./theme/ThemeProvider";
import { mobileThemeById } from "./theme/theme";

export default function App(): ReactElement {
    // Section 4 replaces this with the connected machine's theme.
    const [themeId, setThemeId] = useState(DEFAULT_THEME_ID);
    const theme = useMemo(() => mobileThemeById(themeId), [themeId]);
    return (
        <SafeAreaProvider>
            <ThemeProvider theme={theme}>
                {__DEV__ ? <GateScreen themeId={themeId} onThemeChange={setThemeId} /> : null}
            </ThemeProvider>
        </SafeAreaProvider>
    );
}
