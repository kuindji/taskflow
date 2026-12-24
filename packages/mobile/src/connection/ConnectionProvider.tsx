import { DEFAULT_THEME_ID, deriveTheme } from "@taskflow/shared";
import {
    useEffect,
    useMemo,
    useState,
    useSyncExternalStore,
    type ReactElement,
    type ReactNode,
} from "react";

import { buildMobileTheme } from "../lib/theme-build";
import { pickThemeRecord } from "../lib/theme-pick";
import { ThemeProvider } from "../theme/ThemeProvider";
import { createAppConnection } from "./app-connection";
import { ConnectionContext, type ConnectionContextValue } from "./useConnection";

/**
 * Owns the app's connection, provides `useConnection()`, and themes everything below it with
 * the connected machine's theme.
 */
export function ConnectionProvider(props: { children: ReactNode }): ReactElement {
    const [app] = useState(createAppConnection);
    const { controller } = app;
    const state = useSyncExternalStore(controller.subscribe, controller.getState);
    const machines = useSyncExternalStore(controller.subscribe, controller.getMachines);
    const readyEpoch = useSyncExternalStore(controller.subscribe, controller.getReadyEpoch);
    const media = useSyncExternalStore(controller.subscribe, controller.getMedia);
    const { platform, terminalsSupported } = useSyncExternalStore(
        controller.subscribe,
        controller.getMachineFacts,
    );
    const snapshot = useSyncExternalStore(app.subscribe, app.getSnapshot);

    useEffect(() => {
        void controller.init();
        return () => controller.dispose();
    }, [controller]);

    const themeSource = useMemo(
        () => pickThemeRecord(snapshot.themeId ?? DEFAULT_THEME_ID, snapshot.themeRecords).source,
        [snapshot.themeId, snapshot.themeRecords],
    );
    const theme = useMemo(() => buildMobileTheme(themeSource), [themeSource]);
    const themeCss = useMemo(() => deriveTheme(themeSource).css, [themeSource]);

    const value = useMemo<ConnectionContextValue>(
        () => ({
            state,
            controller,
            machines,
            backendId: snapshot.scope?.backendId ?? null,
            transport: snapshot.scope?.transport ?? null,
            refreshArchived: app.refreshArchived,
            reloadData: app.reloadData,
            setTaskWorkspaceOpen: app.setTaskWorkspaceOpen,
            setEventTap: app.setEventTap,
            chatShown: app.chatShown,
            chatLeft: app.chatLeft,
            flushDrafts: app.flushDrafts,
            resetKey: snapshot.resetKey,
            readyEpoch,
            media,
            terminalsSupported,
            platform,
            themeCss,
        }),
        [
            state,
            controller,
            machines,
            snapshot.scope,
            snapshot.resetKey,
            app,
            readyEpoch,
            media,
            terminalsSupported,
            platform,
            themeCss,
        ],
    );

    return (
        <ConnectionContext.Provider value={value}>
            <ThemeProvider theme={theme}>{props.children}</ThemeProvider>
        </ConnectionContext.Provider>
    );
}
