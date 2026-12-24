import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "./cn";

/** Fast at first, with a long settle. */
export const EASE_OUT = "ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

/**
 * Eases to its content's new height. It clips instead of hiding the overflow: a hidden box still
 * scrolls to a caret that isn't uncovered yet.
 */
export function AnimatedHeight({
    className,
    children,
}: {
    className?: string;
    children: ReactNode;
}) {
    const outerRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const outer = outerRef.current;
        const content = contentRef.current;
        if (!outer || !content || typeof ResizeObserver === "undefined") return undefined;
        const observer = new ResizeObserver(() => {
            // Not laid out (a hidden pane): showing it again must not start from nothing.
            if (content.getClientRects().length === 0) return;
            outer.style.height = `${content.offsetHeight}px`;
        });
        observer.observe(content);
        return () => observer.disconnect();
    }, []);

    return (
        <div
            ref={outerRef}
            className={cn("overflow-clip transition-[height] duration-200", EASE_OUT, className)}>
            <div ref={contentRef} className="flow-root">
                {children}
            </div>
        </div>
    );
}
