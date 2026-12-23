import type { TerminalGrid } from "@taskflow/shared";
import { useCallback, useEffect, useRef, useState } from "react";

/** Longer than a frame of the keyboard's animation, which reports a size for every row it passes. */
const SIZE_SETTLE_MS = 150;

/** The first size at once, then only sizes that last. */
export function useSettledSize(): [TerminalGrid | null, (size: TerminalGrid) => void] {
    const [size, setSize] = useState<TerminalGrid | null>(null);
    const hasSize = useRef(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);
    const report = useCallback((next: TerminalGrid) => {
        clearTimeout(timer.current);
        if (hasSize.current) {
            timer.current = setTimeout(() => setSize(next), SIZE_SETTLE_MS);
            return;
        }
        hasSize.current = true;
        setSize(next);
    }, []);
    return [size, report];
}
