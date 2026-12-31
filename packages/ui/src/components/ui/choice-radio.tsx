import type * as React from "react";

import { cn } from "@/lib/utils";

/** One choice of a radio group, as a bordered button. */
export function ChoiceRadio({
    className,
    title,
    children,
    ...props
}: Omit<React.ComponentProps<"input">, "type">) {
    return (
        <label
            title={title}
            className={cn(
                "border-border has-checked:border-accent has-checked:bg-muted has-focus-visible:ring-ring hover:bg-muted relative flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm has-focus-visible:ring-2",
                "has-disabled:cursor-not-allowed",
                className,
            )}>
            <input type="radio" className="sr-only" {...props} />
            {children}
        </label>
    );
}
