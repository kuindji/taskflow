import { useDismissableOverlayRef } from "@/lib/drag-area-cover";
import * as React from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { floatingMotion, floatingSurface } from "./overlay-styles";

function Popover({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
    return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
    return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
    return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

type PopoverContentProps = React.ComponentProps<typeof PopoverPrimitive.Content> &
    Pick<React.ComponentProps<typeof PopoverPrimitive.Portal>, "container">;

function PopoverContent({
    className,
    align = "start",
    sideOffset = 4,
    container,
    ref,
    ...props
}: PopoverContentProps) {
    const overlayRef = useDismissableOverlayRef(ref);
    return (
        <PopoverPrimitive.Portal container={container}>
            <PopoverPrimitive.Content
                ref={overlayRef}
                data-slot="popover-content"
                align={align}
                sideOffset={sideOffset}
                className={cn(
                    floatingSurface,
                    floatingMotion,
                    // Some are portaled into the dialog they belong to, and would take its size.
                    "in-[.dialog-size]:menu-size w-72 p-4 outline-hidden",
                    className,
                )}
                {...props}
            />
        </PopoverPrimitive.Portal>
    );
}

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
