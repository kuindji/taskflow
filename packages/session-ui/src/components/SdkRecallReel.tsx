import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { recallOptionId, type Recall } from "../store/recall";
import { EASE_OUT } from "../utils/AnimatedHeight";
import { cn } from "../utils/cn";

/** By distance from the input. Its length is how many lines show at most. */
const LINE_OPACITY = [0.85, 0.64, 0.48, 0.34];
const LINE_EM = 2;
/** Between the nearest line and the input. */
const GAP_EM = 0.4;
const ROLL_MS = 260;

/**
 * The messages older than the one in the input, stacked above it. Each step rolls the nearest one
 * down into the input. The composer's textarea keeps the focus and handles the keys.
 */
export function SdkRecallReel({
    recall,
    listboxId,
    textareaRef,
    onPick,
}: {
    recall: Recall | null;
    listboxId: string;
    /** The lines start where its text does. */
    textareaRef: RefObject<HTMLTextAreaElement | null>;
    onPick: (index: number) => void;
}) {
    const rootRef = useRef<HTMLDivElement>(null);
    /** Closing still shows the last lines. */
    const [shown, setShown] = useState(recall);
    if (recall && recall !== shown) setShown(recall);
    const open = recall !== null;
    const [textStart, setTextStart] = useState(0);

    useEffect(() => {
        if (open) return undefined;
        const timer = setTimeout(() => setShown(null), ROLL_MS);
        return () => clearTimeout(timer);
    }, [open]);

    useLayoutEffect(() => {
        const root = rootRef.current;
        const textarea = textareaRef.current;
        if (!open || !root || !textarea) return;
        const padding = parseFloat(getComputedStyle(textarea).paddingLeft) || 0;
        setTextStart(
            textarea.getBoundingClientRect().left - root.getBoundingClientRect().left + padding,
        );
    }, [open, textareaRef]);

    // The text in the input comes from the line above it, or goes back there.
    const index = recall?.index ?? -1;
    const lastIndexRef = useRef(index);
    useLayoutEffect(() => {
        const step = index - lastIndexRef.current;
        lastIndexRef.current = index;
        if (index < 0 || step === 0) return;
        if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
        textareaRef.current?.animate?.(
            [
                { transform: `translateY(${step > 0 ? "-" : ""}0.9em)`, opacity: 0 },
                { transform: "none", opacity: 1 },
            ],
            { duration: ROLL_MS, easing: "cubic-bezier(0.22,1,0.36,1)" },
        );
    }, [index, textareaRef]);

    const older = recall ? recall.messages.length - 1 - recall.index : 0;
    const height = older > 0 ? Math.min(older, LINE_OPACITY.length) * LINE_EM + GAP_EM : 0;
    return (
        <div
            ref={rootRef}
            className={cn(
                "relative overflow-clip text-xs transition-[height] duration-[260ms]",
                EASE_OUT,
            )}
            style={{ height: `${height}em` }}>
            {shown ? (
                <div id={listboxId} role="listbox" aria-label="Previous messages" inert={!open}>
                    {shown.messages.map((message, at) => {
                        // 0 is right above the input, -1 is in it.
                        const distance = at - shown.index - 1;
                        // One more on each side, to roll in and out.
                        if (distance < -1 || distance > LINE_OPACITY.length) return null;
                        return (
                            <div
                                key={message}
                                id={recallOptionId(listboxId, at)}
                                role="option"
                                aria-selected={distance === -1}
                                title={message}
                                // Keeps the focus in the textarea.
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => onPick(at)}
                                className={cn(
                                    "text-foreground absolute inset-x-0 origin-bottom-left cursor-pointer truncate pr-12 transition-[transform,opacity] duration-[260ms] hover:opacity-100! starting:opacity-0!",
                                    EASE_OUT,
                                    distance === -1 && "pointer-events-none opacity-0!",
                                )}
                                style={{
                                    bottom: `${GAP_EM}em`,
                                    height: `${LINE_EM}em`,
                                    lineHeight: `${LINE_EM}em`,
                                    marginLeft: textStart,
                                    opacity: open ? (LINE_OPACITY[distance] ?? 0) : 0,
                                    transform: `translateY(${-Math.max(distance, -1) * LINE_EM}em)`,
                                }}>
                                {message}
                            </div>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}
