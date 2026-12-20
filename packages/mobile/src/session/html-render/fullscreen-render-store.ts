import type { SdkHtmlRender } from "@taskflow/shared";
import type { SdkTransport } from "@taskflow/session-ui/core";

export interface FullscreenHtmlRenderEntry {
    sessionKey: string;
    sessionId: string;
    transport: SdkTransport;
    render: SdkHtmlRender;
}

let current: FullscreenHtmlRenderEntry | null = null;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) listener();
}

/** App-level holder for the currently expanded full-screen HTML render modal. */
export const fullscreenHtmlRender = {
    get: (): FullscreenHtmlRenderEntry | null => current,
    subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    },
    open: (entry: FullscreenHtmlRenderEntry): void => {
        current = entry;
        notify();
    },
    close: (): void => {
        if (current === null) return;
        current = null;
        notify();
    },
    closeForSession: (sessionKey: string): void => {
        if (current?.sessionKey !== sessionKey) return;
        current = null;
        notify();
    },
};
