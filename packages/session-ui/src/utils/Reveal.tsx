import { useEffect, useRef, useState, type ReactNode } from "react";
import { EASE_OUT } from "./AnimatedHeight";
import { cn } from "./cn";
import { REVEAL_CLOSE, REVEAL_OPEN } from "./reveal-timing";

/** `reveal-timing` as classes, for a reveal and what moves along with it. */
export function revealTiming(open: boolean): string {
    return open
        ? `duration-[420ms] ${EASE_OUT}`
        : "duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none";
}

/** Opens and closes its content by height. */
export function Reveal({
    open,
    appear = false,
    keepMounted = false,
    onClosed,
    children,
}: {
    open: boolean;
    /** Animate the first render, too. */
    appear?: boolean;
    /** Keep closed content mounted, so typed text survives. */
    keepMounted?: boolean;
    /** Closing has finished. */
    onClosed?: () => void;
    children: ReactNode;
}) {
    const [present, setPresent] = useState(open);
    if (open && !present) setPresent(true);
    const [entering, setEntering] = useState(appear);

    const onClosedRef = useRef(onClosed);
    useEffect(() => {
        onClosedRef.current = onClosed;
    }, [onClosed]);

    // A timer and not `transitionend`, which never comes without motion or in a hidden pane.
    useEffect(() => {
        if (open || !present) return undefined;
        const timer = setTimeout(() => {
            setPresent(false);
            onClosedRef.current?.();
        }, REVEAL_CLOSE.ms);
        return () => clearTimeout(timer);
    }, [open, present]);

    // A starting style applies every time a hidden pane is shown again, so it can't stay.
    useEffect(() => {
        if (!entering) return undefined;
        const timer = setTimeout(() => setEntering(false), REVEAL_OPEN.ms);
        return () => clearTimeout(timer);
    }, [entering]);

    return (
        <div
            className={cn(
                "grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows]",
                revealTiming(open),
                open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                entering && "starting:grid-rows-[0fr]",
            )}>
            {/* Clipped, not hidden: a hidden box would be the scroller of what is sticky in it. */}
            <div
                inert={!open}
                className={cn(
                    "min-h-0 overflow-clip transition-opacity ease-out motion-reduce:transition-none",
                    open ? "opacity-100 delay-[60ms] duration-300" : "opacity-0 duration-[180ms]",
                    entering && "starting:opacity-0",
                )}>
                {present || keepMounted ? children : null}
            </div>
        </div>
    );
}
