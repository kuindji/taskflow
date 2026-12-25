import type { ReactNode } from "react";
import { cn } from "../utils/cn";

/** Neutral, and darker than the input box below it. */
export const REQUEST_PANEL_FILL = "bg-[color-mix(in_srgb,var(--background)_42%,var(--card))]";

/** 14px to the panel's outer edge, with its outline. */
export const REQUEST_SIDES = "px-[13px]";

/**
 * 13px and 12.5px at the default chat size. They follow the chat font setting, as `text-xs` and
 * `text-sm` do: a fixed size would end up smaller than the muted text around it.
 */
const TEXT_SIZE = "text-[length:calc(var(--text-sm)*13/14)]";
export const REQUEST_SMALL_TEXT_SIZE = "text-[length:calc(var(--text-sm)*12.5/14)]";

export const REQUEST_TEXT = `text-foreground ${TEXT_SIZE} leading-[calc(20/13)]`;

/** 32px, and taller only when a very large chat font needs it. */
const CONTROL_HEIGHT = "h-[max(2rem,calc(var(--text-sm)*24/14))]";

export const REQUEST_FIELD = `${TEXT_SIZE} ${CONTROL_HEIGHT} bg-foreground/6 text-foreground placeholder:text-muted-foreground focus-visible:ring-foreground/28 w-full min-w-0 rounded-lg border-0 px-[11px] focus-visible:ring-1 focus-visible:outline-none focus-visible:ring-inset disabled:opacity-50`;

const BUTTON = `${REQUEST_SMALL_TEXT_SIZE} ${CONTROL_HEIGHT} focus-visible:ring-ring inline-flex shrink-0 items-center justify-center rounded-lg px-[13px] font-semibold transition-colors duration-200 focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed`;
export const REQUEST_MAIN_BUTTON = `${BUTTON} bg-accent text-accent-button-foreground hover:bg-[color-mix(in_srgb,var(--foreground)_10%,var(--accent))] disabled:bg-foreground/7 disabled:text-muted-foreground`;
export const REQUEST_SECOND_BUTTON = `${BUTTON} bg-foreground/8 text-foreground hover:bg-foreground/13 disabled:opacity-50`;

/** A request's last row, always in view while the panel scrolls, with what went wrong above it. */
export function RequestFormFooter({
    error,
    errorId,
    className,
    children,
}: {
    error?: string | null;
    errorId?: string;
    className?: string;
    children: ReactNode;
}) {
    return (
        <div className={cn("sticky bottom-0 py-3.5", REQUEST_SIDES, REQUEST_PANEL_FILL)}>
            {error ? (
                <p
                    id={errorId}
                    role="alert"
                    className="text-destructive mt-0 mb-2.5 text-xs break-words">
                    {error}
                </p>
            ) : null}
            <div className={cn("flex items-center justify-end gap-2", className)}>{children}</div>
        </div>
    );
}
