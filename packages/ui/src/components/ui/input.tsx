import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const inputVariants = cva(
    "border-foreground/11 bg-background selection:bg-primary selection:text-primary-foreground file:text-foreground placeholder:text-ansi-comment w-full min-w-0 rounded-md border py-1 text-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-5 file:border-0 file:bg-transparent file:text-xs file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 " +
        "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] " +
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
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

function Input({
    className,
    type,
    size,
    ...props
}: Omit<React.ComponentProps<"input">, "size"> & VariantProps<typeof inputVariants>) {
    return (
        <input
            type={type}
            data-slot="input"
            className={cn(inputVariants({ size }), className)}
            {...props}
        />
    );
}

export { Input };
