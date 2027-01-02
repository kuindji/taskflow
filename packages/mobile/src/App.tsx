import { parsePairingLink } from "@taskflow/mobile-core";
import { DEFAULT_THEME_ID, isLightColor } from "@taskflow/shared";
import { DarkTheme, DefaultTheme, NavigationContainer, type Theme } from "@react-navigation/native";
import { lazy, Suspense, useEffect, useMemo, useState, type ReactElement } from "react";
import { Appearance, Linking, StatusBar } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { alertSettings } from "./alerts/alert-settings-store";
import { AlertProvider } from "./alerts/AlertProvider";
import { ConnectionProvider } from "./connection/ConnectionProvider";
import { useConnection } from "./connection/useConnection";
import { homeView } from "./native/home-view-store";
import { mediaFileCache } from "./native/media-file-store";
import { navigationRef } from "./navigation/navigation-ref";
import { RootNavigator } from "./navigation/RootNavigator";
import { pendingPairLink } from "./navigation/pending-pair-link";
import { PushProvider } from "./push/PushProvider";
import { HtmlRenderFullscreenHost } from "./session/html-render/HtmlRenderFullscreenHost";
import { ChatGalleryHost } from "./session/media/ChatGallerySheet";
import { SvgRasteriserHost } from "./session/media/SvgRasteriserHost";
import { ThemeProvider } from "./theme/ThemeProvider";
import { mobileThemeById } from "./theme/theme";
import { useTheme } from "./theme/useTheme";

// Bundled only when EXPO_PUBLIC_PROBE is set at bundle time: Metro inlines the variable and the
// dead branches with their imports drop out of a normal bundle.
const Probe =
    process.env.EXPO_PUBLIC_PROBE === "1"
        ? lazy(() => import("./dev/MarkdownProbe").then((m) => ({ default: m.MarkdownProbe })))
        : process.env.EXPO_PUBLIC_PROBE === "terminal"
          ? lazy(() => import("./dev/TerminalProbe").then((m) => ({ default: m.TerminalProbe })))
          : null;

/** Routes `taskflow://pair?...` to the Pair screen, filled in; it pairs only after a tap. */
function usePairingLinks(): { onReady: () => void } {
    useEffect(() => {
        const open = (url: string | null | undefined) => {
            if (!url) return;
            const target = parsePairingLink(url, { allowLoopbackHttp: __DEV__ });
            if (!target) return;
            pendingPairLink.set(target);
            if (navigationRef.isReady()) navigationRef.navigate("Pair", target);
        };
        void Linking.getInitialURL().then(open, () => {});
        const sub = Linking.addEventListener("url", (event) => open(event.url));
        return () => sub.remove();
    }, []);
    return {
        // Also after a reset remounts the navigator: an unconfirmed link comes back.
        onReady: () => {
            const target = pendingPairLink.get();
            if (target) navigationRef.navigate("Pair", target);
        },
    };
}

/**
 * The media file cache follows the connected machine: a switch removes the previous machine's
 * files even when no chat opens. A chat also sets it before it mounts (`MediaProvider`).
 */
function useMediaMachine(): void {
    const { state } = useConnection();
    const shouldClear = state.kind === "no-machines" || state.kind === "revoked";
    const machineId = !shouldClear && "machine" in state ? state.machine.id : null;
    useEffect(() => {
        if (shouldClear) {
            mediaFileCache().setMachine(null);
        } else if (machineId !== null) {
            mediaFileCache().setMachine(machineId);
        }
    }, [machineId, shouldClear]);
}

function Navigation(): ReactElement {
    const theme = useTheme();
    const { resetKey } = useConnection();
    const links = usePairingLinks();
    const [readyKey, setReadyKey] = useState<number | null>(null);
    useMediaMachine();
    const isLight = isLightColor(theme.background);

    useEffect(() => {
        Appearance.setColorScheme(isLight ? "light" : "dark");
    }, [isLight]);

    const navTheme = useMemo<Theme>(() => {
        const base = isLight ? DefaultTheme : DarkTheme;
        return {
            ...base,
            colors: {
                ...base.colors,
                primary: theme.accent,
                background: theme.background,
                card: theme.card,
                text: theme.foreground,
                border: theme.border,
                notification: theme.destructive,
            },
        };
    }, [isLight, theme]);
    // Keyed on resetKey: a machine switch, remove or revoke starts with clean routes and sheets.
    return (
        <AlertProvider navigationRef={navigationRef}>
            <StatusBar barStyle={isLight ? "dark-content" : "light-content"} />
            <PushProvider navigationRef={navigationRef} navigationReady={readyKey === resetKey}>
                <ChatGalleryHost key={resetKey}>
                    <NavigationContainer
                        key={resetKey}
                        ref={navigationRef}
                        theme={navTheme}
                        onReady={() => {
                            links.onReady();
                            setReadyKey(resetKey);
                        }}>
                        <RootNavigator />
                    </NavigationContainer>
                </ChatGalleryHost>
            </PushProvider>
            <HtmlRenderFullscreenHost />
        </AlertProvider>
    );
}

export default function App(): ReactElement {
    useEffect(() => {
        void alertSettings.load();
        void homeView.load();
    }, []);
    return (
        <SafeAreaProvider>
            {Probe ? (
                <ThemeProvider theme={mobileThemeById(DEFAULT_THEME_ID)}>
                    <Suspense fallback={null}>
                        <Probe />
                    </Suspense>
                </ThemeProvider>
            ) : (
                <ConnectionProvider>
                    <Navigation />
                    <SvgRasteriserHost />
                </ConnectionProvider>
            )}
        </SafeAreaProvider>
    );
}
