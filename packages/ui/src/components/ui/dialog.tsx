"use client";

import { useOverlayRef } from "@/lib/overlay-registry";

import * as React from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Dialog as DialogPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
    compactDialogSurface,
    compactDialogTitle,
    dialogBackdrop,
    dialogDescription,
    dialogSurface,
    dialogTitle,
} from "./overlay-styles";

const CompactContext = React.createContext(false);

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
    return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
    return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
    return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
    return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
    className,
    ref,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
    const overlayRef = useOverlayRef(ref);
    return (
        <DialogPrimitive.Overlay
            ref={overlayRef}
            data-slot="dialog-overlay"
            className={cn(dialogBackdrop, className)}
            {...props}
        />
    );
}

function DialogContent({
    className,
    children,
    showCloseButton = true,
    compact = false,
    ref,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
    showCloseButton?: boolean;
    /** For the big panels, such as Settings, which are as dense as menus. */
    compact?: boolean;
}) {
    const overlayRef = useOverlayRef(ref);
    return (
        <DialogPortal data-slot="dialog-portal">
            <DialogOverlay />
            <DialogPrimitive.Content
                ref={overlayRef}
                data-slot="dialog-content"
                className={cn(
                    compact ? compactDialogSurface : dialogSurface,
                    "fixed inset-0 m-auto h-fit",
                    className,
                )}
                {...props}>
                <CompactContext value={compact}>{children}</CompactContext>
                {showCloseButton && (
                    <DialogPrimitive.Close
                        data-slot="dialog-close"
                        className={cn(
                            "ring-offset-card focus:ring-ring text-ansi-comment hover:text-foreground absolute rounded-xs transition-colors duration-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0",
                            compact
                                ? "top-[17px] right-[15px] [&_svg:not([class*='size-'])]:size-[13px]"
                                : "top-[24px] right-[19px] [&_svg:not([class*='size-'])]:size-[14px]",
                        )}>
                        <PenIcon name="close" />
                        <span className="sr-only">Close</span>
                    </DialogPrimitive.Close>
                )}
            </DialogPrimitive.Content>
        </DialogPortal>
    );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
    return (
        <div
            data-slot="dialog-header"
            className={cn("flex flex-col gap-1 text-center sm:text-left", className)}
            {...props}
        />
    );
}

function DialogFooter({
    className,
    showCloseButton = false,
    children,
    ...props
}: React.ComponentProps<"div"> & {
    showCloseButton?: boolean;
}) {
    return (
        <div
            data-slot="dialog-footer"
            className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
            {...props}>
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close asChild>
                    <Button variant="secondary" size="sm">
                        Close
                    </Button>
                </DialogPrimitive.Close>
            )}
        </div>
    );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
    const compact = React.use(CompactContext);
    return (
        <DialogPrimitive.Title
            data-slot="dialog-title"
            className={cn(compact ? compactDialogTitle : dialogTitle, className)}
            {...props}
        />
    );
}

function DialogDescription({
    className,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
    return (
        <DialogPrimitive.Description
            data-slot="dialog-description"
            className={cn(dialogDescription, className)}
            {...props}
        />
    );
}

export {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogOverlay,
    DialogPortal,
    DialogTitle,
    DialogTrigger,
};
