import { cva } from "class-variance-authority";

/** The look of a select's field, also for other pickers that sit among selects. */
export const selectTriggerVariants = cva(
    "border-foreground/11 bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 data-[placeholder]:text-ansi-comment dark:aria-invalid:ring-destructive/40 [&_svg:not([class*='text-'])]:text-ansi-comment flex w-fit min-w-0 items-center justify-between gap-2 rounded-md border text-xs whitespace-nowrap transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-(--control-icon,13px)",
    {
        variants: {
            size: {
                default: "h-(--control-height,1.75rem) px-[9px]",
                xs: "h-6 px-2",
            },
        },
        defaultVariants: {
            size: "default",
        },
    },
);
