import { useEffect, useSyncExternalStore, type ReactElement } from "react";

import { useConnection } from "../../connection/useConnection";
import { MediaProvider } from "../media/MediaProvider";
import { fullscreenHtmlRender } from "./fullscreen-render-store";
import { HtmlRenderScreen } from "./HtmlRenderScreen";

/**
 * Hosts the expanded full-screen HTML render modal above NavigationContainer so rotating an
 * iPhone across the 700 pt split breakpoint or resizing an iPad Split View never dismisses or
 * reloads the live page.
 */
export function HtmlRenderFullscreenHost(): ReactElement | null {
    const { transport, resetKey } = useConnection();
    const entry = useSyncExternalStore(
        fullscreenHtmlRender.subscribe,
        fullscreenHtmlRender.get,
        fullscreenHtmlRender.get,
    );

    useEffect(() => {
        if (entry !== null && (transport === null || entry.transport !== transport)) {
            fullscreenHtmlRender.close();
        }
    }, [entry, transport, resetKey]);

    if (entry === null || transport === null || entry.transport !== transport) return null;

    return (
        <MediaProvider sessionId={entry.sessionId} transport={entry.transport}>
            <HtmlRenderScreen
                key={`${entry.sessionKey}:${entry.render.renderId}`}
                render={entry.render}
                onClose={fullscreenHtmlRender.close}
            />
        </MediaProvider>
    );
}
