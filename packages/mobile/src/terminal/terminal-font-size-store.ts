import { useEffect, useSyncExternalStore } from "react";

import { loadTerminalFontSize, saveTerminalFontSize } from "../native/preferences";
import { createTerminalFontSize } from "./terminal-font-size";

export const terminalFontSize = createTerminalFontSize({
    load: loadTerminalFontSize,
    save: saveTerminalFontSize,
});

/** The size to draw terminals at, or null until it is read. */
export function useTerminalFontSize(): number | null {
    useEffect(() => {
        void terminalFontSize.load();
    }, []);
    return useSyncExternalStore(terminalFontSize.subscribe, terminalFontSize.get);
}
